"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { loadConfig } = require("../server/config");
const { createApp } = require("../server/app");
const { createRateLimiter } = require("../server/rate-limit");
const { generateEd25519KeyPair, verifyLicenseToken } = require("../server/crypto-license");
const { createMemoryStore } = require("./helpers/memory-store");

async function startTestServer(extraEnv = {}, limiterOverrides = {}, { fetchImpl } = {}) {
  const kp = generateEd25519KeyPair();
  const config = loadConfig({
    NODE_ENV: "test",
    SUPABASE_URL: "https://test-project.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    BOOTSTRAP_SUPER_ADMIN_EMAIL: "owner@example.com",
    LICENSE_KEY_PEPPER: "test-key-pepper",
    DEVICE_HASH_PEPPER: "test-device-pepper",
    ADMIN_MFA_REQUIRED: "true",
    NOWPAYMENTS_API_KEY: "test-np-key",
    NOWPAYMENTS_IPN_SECRET: "test-np-ipn-secret",
    ...extraEnv,
  });
  const store = createMemoryStore();
  const { app } = createApp({
    config,
    store,
    signingKeys: { kid: "test-v1", privateKeyPem: kp.privateKey, publicKeyPem: kp.publicKey },
    staticDir: null,
    rateLimitOverrides: limiterOverrides,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const call = async (path, { method = "GET", token = "", body } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };

  return {
    baseUrl,
    store,
    publicKeyPem: kp.publicKey,
    call,
    close: () => new Promise((r) => server.close(r)),
  };
}

test("Admin RBAC, Google allowlist, mandatory AAL2 2FA, and audit trail", async () => {
  const srv = await startTestServer();
  try {
    srv.store._seedToken("tok-stranger", {
      id: "u-stranger",
      email: "random@gmail.com",
      emailVerified: true,
      googleSub: "gsub-stranger",
      aal: "aal2",
    });
    srv.store._seedToken("tok-owner-aal1", {
      id: "u-owner",
      email: "owner@example.com",
      emailVerified: true,
      googleSub: "gsub-owner",
      aal: "aal1",
    });
    srv.store._seedToken("tok-owner-aal2", {
      id: "u-owner",
      email: "owner@example.com",
      emailVerified: true,
      googleSub: "gsub-owner",
      aal: "aal2",
    });
    srv.store._seedToken("tok-readonly", {
      id: "u-ro",
      email: "auditor@example.com",
      emailVerified: true,
      googleSub: "gsub-ro",
      aal: "aal2",
    });

    // 1. Unauthenticated blocked
    const noAuth = await srv.call("/api/admin/overview");
    assert.equal(noAuth.status, 401);

    // 2. Non-allowlisted Google user blocked + logged
    const denied = await srv.call("/api/auth/me", { token: "tok-stranger" });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error, "forbidden_admin");

    // 3. Bootstrap super_admin succeeds once when admin_users is empty; AAL1 still requires 2FA
    const meAal1 = await srv.call("/api/auth/me", { token: "tok-owner-aal1" });
    assert.equal(meAal1.status, 200);
    assert.equal(meAal1.json.requiresMfa, true);

    // Seed readonly admin after bootstrap
    srv.store._seedAdmin({
      id: "u-ro",
      email: "auditor@example.com",
      role: "readonly",
      is_active: true,
      mfa_required: true,
    });

    const overviewBlocked = await srv.call("/api/admin/overview", { token: "tok-owner-aal1" });
    assert.equal(overviewBlocked.status, 403);
    assert.equal(overviewBlocked.json.error, "mfa_required");

    // 4. AAL2 succeeds
    const overviewOk = await srv.call("/api/admin/overview", { token: "tok-owner-aal2" });
    assert.equal(overviewOk.status, 200);
    assert.equal(overviewOk.json.ok, true);

    // 5. Readonly admin cannot generate keys or invite admins
    const roWrite = await srv.call("/api/admin/keys/batch", {
      method: "POST",
      token: "tok-readonly",
      body: { count: 1, plan_code: "lifetime", max_devices: 2, reason: "test try" },
    });
    assert.equal(roWrite.status, 403);

    // 6. Mutations require an audit reason
    const noReason = await srv.call("/api/admin/team", {
      method: "POST",
      token: "tok-owner-aal2",
      body: { email: "ops@example.com", role: "operator" },
    });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.json.error, "reason_required");

    // 7. Cannot disable last active super_admin
    const selfDisable = await srv.call("/api/admin/team/u-owner", {
      method: "PATCH",
      token: "tok-owner-aal2",
      body: { is_active: false, reason: "test self lockout" },
    });
    assert.equal(selfDisable.status, 409);
  } finally {
    await srv.close();
  }
});

test("License key generation, redemption, 1-3 device limit, trial-disabled guard, revocation, and rate limit", async () => {
  const srv = await startTestServer({}, {
    redeem: createRateLimiter({ windowMs: 60_000, max: 3, keyFn: (r) => r.authUser?.id || "anon" }),
  });
  try {
    srv.store._seedToken("tok-admin", {
      id: "u-admin",
      email: "owner@example.com",
      emailVerified: true,
      googleSub: "gsub-admin",
      aal: "aal2",
    });
    srv.store._seedToken("tok-cust1", {
      id: "u-cust1",
      email: "buyer1@gmail.com",
      emailVerified: true,
      googleSub: "gsub-cust1",
      aal: "aal1",
    });
    srv.store._seedToken("tok-cust2", {
      id: "u-cust2",
      email: "buyer2@gmail.com",
      emailVerified: true,
      googleSub: "gsub-cust2",
      aal: "aal1",
    });

    const dev1 = "1".repeat(64);
    const dev2 = "2".repeat(64);
    const dev3 = "3".repeat(64);
    const dev4 = "4".repeat(64);

    // 1. Free trials are disabled
    const t1 = await srv.call("/v1/trial/start", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1 },
    });
    assert.equal(t1.status, 403);
    assert.equal(t1.json.error, "trial_disabled");

    // Disabled plans (monthly/yearly/trial) cannot be issued as new key batches
    const disabledGen = await srv.call("/api/admin/keys/batch", {
      method: "POST",
      token: "tok-admin",
      body: { count: 1, plan_code: "monthly", max_devices: 2, reason: "Should reject monthly" },
    });
    assert.equal(disabledGen.status, 400);
    assert.equal(disabledGen.json.error, "plan_disabled");

    // 2. Super admin generates 1 three-device lifetime key (with 2-device override to test limit)
    const gen = await srv.call("/api/admin/keys/batch", {
      method: "POST",
      token: "tok-admin",
      body: { count: 1, plan_code: "lifetime", max_devices: 2, batch_label: "launch", reason: "Initial customer batch" },
    });
    assert.equal(gen.status, 201);
    const issuedKey = gen.json.issuedPlaintext[0].key;
    const keyId = gen.json.keys[0].id;

    // Listing keys never returns plaintext or hash
    const listKeys = await srv.call("/api/admin/keys", { token: "tok-admin" });
    assert.equal(listKeys.status, 200);
    assert.ok(!JSON.stringify(listKeys.json).includes(issuedKey));
    assert.equal(listKeys.json.keys[0].key_hash, undefined);

    // 3. Customer 1 redeems the key
    const red = await srv.call("/v1/keys/redeem", {
      method: "POST",
      token: "tok-cust1",
      body: { key: issuedKey },
    });
    assert.equal(red.status, 200);

    // 4. Customer 1 activates dev1 & dev2 -> gets signed Ed25519 token, 3rd device rejected
    const act1 = await srv.call("/v1/devices/activate", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1, label: "Work PC", platform: "win32" },
    });
    assert.equal(act1.status, 200);
    const ver = verifyLicenseToken(act1.json.token, { "test-v1": srv.publicKeyPem });
    assert.equal(ver.valid, true);
    assert.equal(ver.payload.plan_code, "lifetime");
    assert.equal(ver.payload.max_devices, 2);

    const act2 = await srv.call("/v1/devices/activate", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev2, label: "Laptop", platform: "win32" },
    });
    assert.equal(act2.status, 200);

    const act3 = await srv.call("/v1/devices/activate", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev3, label: "Third PC", platform: "win32" },
    });
    assert.equal(act3.status, 409);
    assert.equal(act3.json.error, "device_limit_reached");

    // 5. Admin revokes key + linked subscription -> refresh immediately fails
    const rev = await srv.call(`/api/admin/keys/${keyId}/revoke`, {
      method: "POST",
      token: "tok-admin",
      body: { reason: "Chargeback received", revoke_subscription: true },
    });
    assert.equal(rev.status, 200);

    const refAfterRevoke = await srv.call("/v1/license/refresh", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1 },
    });
    assert.equal(refAfterRevoke.status, 403);

    // 6. Audit logs captured all admin actions cleanly
    const audits = await srv.call("/api/admin/audit-logs", { token: "tok-admin" });
    assert.equal(audits.status, 200);
    assert.ok(audits.json.logs.some((l) => l.action === "license_keys.generate_batch"));
    assert.ok(audits.json.logs.some((l) => l.action === "license_key.revoke"));

    // 7. Verify /v1/* error responses include plain message strings & login_history telemetry
    assert.ok(typeof t1.json.message === "string" && t1.json.message.length > 0);
    assert.ok(typeof act3.json.message === "string" && act3.json.message.length > 0);
    assert.ok(typeof refAfterRevoke.json.message === "string" && refAfterRevoke.json.message.length > 0);

    const badFmt = await srv.call("/v1/keys/redeem", {
      method: "POST",
      token: "tok-cust1",
      body: { key: "bad" },
    });
    assert.equal(badFmt.status, 400);
    assert.equal(badFmt.json.error, "invalid_key_format");
    assert.ok(typeof badFmt.json.message === "string" && badFmt.json.message.length > 0);

    const deactMissing = await srv.call("/v1/devices/deactivate", {
      method: "POST",
      token: "tok-cust2",
      body: { device_digest: dev4 },
    });
    assert.equal(deactMissing.status, 404);
    assert.ok(typeof deactMissing.json.message === "string" && deactMissing.json.message.length > 0);

    const deactOk = await srv.call("/v1/devices/deactivate", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1 },
    });
    assert.equal(deactOk.status, 200);

    const refNotActive = await srv.call("/v1/license/refresh", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1 },
    });
    assert.equal(refNotActive.status, 403);
    assert.equal(refNotActive.json.error, "device_not_active");
    assert.ok(typeof refNotActive.json.message === "string" && refNotActive.json.message.length > 0);

    const cust1Id = act1.json.device.customer_id;
    const custHistory = await srv.store.listLoginHistory({ subjectType: "customer" });
    assert.ok(custHistory.some((l) => l.outcome === "success" && l.subject_id === cust1Id));
    assert.ok(custHistory.some((l) => l.outcome === "denied" && l.failure_reason === "invalid_key_syntax"));
    assert.ok(custHistory.some((l) => l.outcome === "denied" && l.failure_reason === "device_not_active"));
    assert.ok(custHistory.some((l) => l.outcome === "denied" && l.failure_reason === "subscription_expired_or_revoked"));

    // 8. Rate limiter blocks brute-force key redemption after 3 attempts
    for (let i = 0; i < 3; i += 1) {
      await srv.call("/v1/keys/redeem", {
        method: "POST",
        token: "tok-cust2",
        body: { key: "NEO-AAAA-BBBB-CCCC-DDDD" },
      });
    }
    const rl = await srv.call("/v1/keys/redeem", {
      method: "POST",
      token: "tok-cust2",
      body: { key: "NEO-AAAA-BBBB-CCCC-DDDD" },
    });
    assert.equal(rl.status, 429);
  } finally {
    await srv.close();
  }
});

test("NOWPayments $40 Lifetime invoice creation, HMAC IPN verification, instant desktop unlock, and Admin override", async () => {
  const crypto = require("node:crypto");
  let lastNpBody = null;
  const mockFetch = async (_url, opts) => {
    lastNpBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "inv-9988", invoice_url: "https://nowpayments.io/payment/?iid=9988" }),
    };
  };

  const srv = await startTestServer({}, {}, { fetchImpl: mockFetch });
  try {
    srv.store._seedToken("tok-admin", {
      id: "u-admin",
      email: "owner@example.com",
      emailVerified: true,
      googleSub: "gsub-admin",
      aal: "aal2",
    });
    srv.store._seedToken("tok-late-buyer", {
      id: "u-late",
      email: "crypto.buyer@gmail.com",
      emailVerified: true,
      googleSub: "gsub-late-buyer",
      aal: "aal1",
    });

    // 0. Unauthenticated checkout create is blocked (Google login required)
    const noAuthPay = await srv.call("/v1/payments/nowpayments/create", {
      method: "POST",
      body: { agreed: true },
    });
    assert.equal(noAuthPay.status, 401);

    // 1. Authenticated Google buyer checks entitlement then creates $40 NOWPayments invoice
    const entBefore = await srv.call("/v1/account/entitlement", { token: "tok-late-buyer" });
    assert.equal(entBefore.status, 200);
    assert.equal(entBefore.json.entitled, false);

    const createRes = await srv.call("/v1/payments/nowpayments/create", {
      method: "POST",
      token: "tok-late-buyer",
      body: { agreed: true },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json.ok, true);
    assert.equal(createRes.json.amountUsd, 40);
    assert.equal(lastNpBody.price_amount, 40);
    assert.equal(lastNpBody.price_currency, "usd");
    assert.ok(!lastNpBody.ipn_callback_url.includes("localhost:5173"), "Must use request/public origin instead of localhost:5173");
    const { orderId } = createRes.json;

    // 2. Unsigned / forged IPN rejected
    const badIpn = await fetch(`${srv.baseUrl}/v1/payments/nowpayments/ipn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nowpayments-sig": "0".repeat(128) },
      body: JSON.stringify({ order_id: orderId, payment_status: "finished" }),
    });
    assert.equal(badIpn.status, 401);

    // Sign helper (recursively sorted keys HMAC-SHA512)
    const signIpn = (obj) => {
      const sortObj = (v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.keys(v).sort().reduce((a, k) => { a[k] = sortObj(v[k]); return a; }, {})
          : Array.isArray(v) ? v.map(sortObj) : v;
      return crypto.createHmac("sha512", "test-np-ipn-secret").update(JSON.stringify(sortObj(obj))).digest("hex");
    };

    // 3. Intermediate 'waiting' status does not grant license yet
    const waitPayload = { payment_id: "np-1", order_id: orderId, payment_status: "waiting", price_amount: 40, price_currency: "usd", pay_currency: "usdttrc20" };
    const waitIpn = await fetch(`${srv.baseUrl}/v1/payments/nowpayments/ipn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nowpayments-sig": signIpn(waitPayload) },
      body: JSON.stringify(waitPayload),
    });
    assert.equal(waitIpn.status, 200);
    const statusMid = await srv.call(`/v1/payments/status/${orderId}`);
    assert.equal(statusMid.json.granted, false);
    assert.equal(statusMid.json.status, "waiting");

    // 4. Finished IPN grants Lifetime license immediately
    const finPayload = { payment_id: "np-1", order_id: orderId, payment_status: "finished", price_amount: 40, price_currency: "usd", pay_currency: "usdttrc20" };
    const finIpn = await fetch(`${srv.baseUrl}/v1/payments/nowpayments/ipn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nowpayments-sig": signIpn(finPayload) },
      body: JSON.stringify(finPayload),
    });
    assert.equal(finIpn.status, 200);
    const statusDone = await srv.call(`/v1/payments/status/${orderId}`);
    assert.equal(statusDone.json.granted, true);
    assert.equal(statusDone.json.status, "finished");

    const entAfter = await srv.call("/v1/account/entitlement", { token: "tok-late-buyer" });
    assert.equal(entAfter.status, 200);
    assert.equal(entAfter.json.entitled, true);
    assert.equal(entAfter.json.planCode, "lifetime");

    // Duplicate purchase prevented once Lifetime is active
    const dupPay = await srv.call("/v1/payments/nowpayments/create", {
      method: "POST",
      token: "tok-late-buyer",
      body: { agreed: true },
    });
    assert.equal(dupPay.status, 409);
    assert.equal(dupPay.json.error, "already_lifetime");

    // 5. Buyer signs in with Google later and activates desktop device -> unlocks Lifetime automatically!
    const act = await srv.call("/v1/devices/activate", {
      method: "POST",
      token: "tok-late-buyer",
      body: { device_digest: "9".repeat(64), label: "Gaming PC", platform: "win32" },
    });
    assert.equal(act.status, 200);
    assert.equal(act.json.plan_code, "lifetime");
    assert.equal(act.json.max_devices, 3);

    // 6. Admin Payments list & grant-by-email work cleanly
    const listPay = await srv.call("/api/admin/payments", { token: "tok-admin" });
    assert.equal(listPay.status, 200);
    assert.equal(listPay.json.payments.length, 1);
    assert.equal(listPay.json.payments[0].customer_email, "crypto.buyer@gmail.com");

    const manualGrant = await srv.call("/api/admin/customers/grant-by-email", {
      method: "POST",
      token: "tok-admin",
      body: { email: "vip.friend@gmail.com", max_devices: 3, reason: "Direct VIP activation" },
    });
    assert.equal(manualGrant.status, 200);
    assert.equal(manualGrant.json.subscription.plan_code, "lifetime");
  } finally {
    await srv.close();
  }
});

test("Public /v1/plans and /store route serve store page separately from admin dashboard", async () => {
  const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), "neo-store-static-"));
  fs.mkdirSync(path.join(tmpStatic, "store"), { recursive: true });
  fs.writeFileSync(path.join(tmpStatic, "index.html"), "<html><title>Admin</title></html>");
  fs.writeFileSync(path.join(tmpStatic, "store", "index.html"), "<html><title>Store</title></html>");

  const kp = generateEd25519KeyPair();
  const config = loadConfig({
    NODE_ENV: "test",
    SUPABASE_URL: "https://test-project.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    LICENSE_KEY_PEPPER: "test-key-pepper",
    DEVICE_HASH_PEPPER: "test-device-pepper",
    NEO_DOWNLOAD_URL: "https://example.com/NEO-Setup-1.0.0.exe",
    NEO_APP_VERSION: "1.0.0",
    NEO_FILE_SIZE: "199 MB",
  });
  const store = createMemoryStore();
  const { app } = createApp({
    config,
    store,
    signingKeys: { kid: "test-v1", privateKeyPem: kp.privateKey, publicKeyPem: kp.publicKey },
    staticDir: tmpStatic,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const plansRes = await fetch(`${baseUrl}/v1/plans`);
    assert.equal(plansRes.status, 200);
    const plansJson = await plansRes.json();
    assert.equal(plansJson.ok, true);
    assert.equal(plansJson.lifetimePriceUsd, 40);
    assert.deepEqual(plansJson.plans.map((p) => p.code), ["lifetime"]);

    const rootStoreHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.match(rootStoreHtml, /<title>Store<\/title>/);

    const checkoutHtml = await (await fetch(`${baseUrl}/checkout`)).text();
    assert.match(checkoutHtml, /<title>Store<\/title>/);

    for (const storeRoute of ["/about", "/pricing", "/blog", "/guide", "/contact"]) {
      const routeHtml = await (await fetch(`${baseUrl}${storeRoute}`)).text();
      assert.match(routeHtml, /<title>Store<\/title>/, `Expected Store HTML at ${storeRoute}`);
    }

    const dlPageHtml = await (await fetch(`${baseUrl}/download`)).text();
    assert.match(dlPageHtml, /<title>Store<\/title>/);

    const storeHtml = await (await fetch(`${baseUrl}/store`)).text();
    assert.match(storeHtml, /<title>Store<\/title>/);

    const storeSlashHtml = await (await fetch(`${baseUrl}/store/`)).text();
    assert.match(storeSlashHtml, /<title>Store<\/title>/);

    const storeDlHtml = await (await fetch(`${baseUrl}/store/download`)).text();
    assert.match(storeDlHtml, /<title>Store<\/title>/);

    const adminHtml = await (await fetch(`${baseUrl}/admin`)).text();
    assert.match(adminHtml, /<title>Admin<\/title>/);

    const adminSubHtml = await (await fetch(`${baseUrl}/admin/overview`)).text();
    assert.match(adminSubHtml, /<title>Admin<\/title>/);

    const dlInfo = await (await fetch(`${baseUrl}/v1/download`)).json();
    assert.equal(dlInfo.ok, true);
    assert.equal(dlInfo.downloadUrl, "https://example.com/NEO-Setup-1.0.0.exe");
    assert.equal(dlInfo.version, "1.0.0");
    assert.equal(dlInfo.fileSize, "199 MB");

    const cbHtml = await (await fetch(`${baseUrl}/auth/callback`)).text();
    assert.match(cbHtml, /<title>Admin<\/title>/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpStatic, { recursive: true, force: true });
  }
});

test("Rate limiters isolate clients behind proxy and allow desktop entitlement polling", async () => {
  const srv = await startTestServer();
  try {
    srv.store._seedToken("tok-a", {
      id: "u-a",
      email: "usera@gmail.com",
      emailVerified: true,
      googleSub: "gsub-a",
      aal: "aal1",
    });
    srv.store._seedToken("tok-b", {
      id: "u-b",
      email: "userb@gmail.com",
      emailVerified: true,
      googleSub: "gsub-b",
      aal: "aal1",
    });

    // Polling /v1/account/entitlement 40 times in a burst must NEVER trigger 429
    for (let i = 0; i < 40; i++) {
      const r = await srv.call("/v1/account/entitlement", { token: "tok-a" });
      assert.equal(r.status, 200);
    }

    // Even if user A sends 95 activate calls behind a reverse proxy header, user B is NOT rate-limited
    const digestA = "a".repeat(64);
    for (let i = 0; i < 92; i++) {
      await fetch(`${srv.baseUrl}/v1/devices/activate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-a",
          "X-Forwarded-For": "198.51.100.10",
        },
        body: JSON.stringify({ device_digest: digestA }),
      });
    }

    const blockedA = await fetch(`${srv.baseUrl}/v1/devices/activate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-a",
        "X-Forwarded-For": "198.51.100.10",
      },
      body: JSON.stringify({ device_digest: digestA }),
    });
    assert.equal(blockedA.status, 429);

    const okB = await fetch(`${srv.baseUrl}/v1/devices/activate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok-b",
        "X-Forwarded-For": "203.0.113.25",
      },
      body: JSON.stringify({ device_digest: "b".repeat(64) }),
    });
    // Expect 403 no_active_subscription (NOT 429) for user B!
    assert.equal(okB.status, 403);
  } finally {
    await srv.close();
  }
});

test("Store monitor tracks storefront traffic, checkout events, and exposes health metrics to admins", async () => {
  const srv = await startTestServer();
  try {
    srv.store._seedToken("tok-admin", {
      id: "u-admin",
      email: "owner@example.com",
      emailVerified: true,
      googleSub: "gsub-admin",
      aal: "aal2",
    });

    // Public storefront event tracking
    const ev1 = await srv.call("/v1/store/event", {
      method: "POST",
      body: { type: "pageview", path: "/pricing", label: "Store · pricing" },
    });
    assert.equal(ev1.status, 200);
    assert.equal(ev1.json.ok, true);

    const ev2 = await srv.call("/v1/store/event", {
      method: "POST",
      body: { type: "download_click", path: "/download", label: "Windows v1.0.0", email: "buyer@gmail.com" },
    });
    assert.equal(ev2.status, 200);

    // Overview includes store stats
    const ov = await srv.call("/api/admin/overview", { token: "tok-admin" });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.overview.store.pageViewsTotal, 1);
    assert.equal(ov.json.overview.store.downloadClicks, 1);

    // Store monitor endpoint returns health, traffic, and masked email in recentEvents
    const mon = await srv.call("/api/admin/store-monitor", { token: "tok-admin" });
    assert.equal(mon.status, 200);
    assert.equal(mon.json.traffic.pageViews["/pricing"], 1);
    assert.equal(mon.json.traffic.eventCounts.download_click, 1);
    assert.ok(mon.json.traffic.recentEvents[0].email_masked.includes("@"));
    assert.ok(!mon.json.traffic.recentEvents[0].email_masked.includes("buyer@gmail.com"));
  } finally {
    await srv.close();
  }
});
