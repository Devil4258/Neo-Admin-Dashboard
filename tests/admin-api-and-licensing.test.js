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

async function startTestServer(extraEnv = {}, limiterOverrides = {}) {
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
    ...extraEnv,
  });
  const store = createMemoryStore();
  const { app } = createApp({
    config,
    store,
    signingKeys: { kid: "test-v1", privateKeyPem: kp.privateKey, publicKeyPem: kp.publicKey },
    staticDir: null,
    rateLimitOverrides: limiterOverrides,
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

test("License key generation, redemption, 1-3 device limit, trial-once guard, revocation, and rate limit", async () => {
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

    // 1. Customer 1 starts trial on dev1
    const t1 = await srv.call("/v1/trial/start", {
      method: "POST",
      token: "tok-cust1",
      body: { device_digest: dev1 },
    });
    assert.equal(t1.status, 201);

    // Second Google user on same dev1 cannot farm another trial
    const t2 = await srv.call("/v1/trial/start", {
      method: "POST",
      token: "tok-cust2",
      body: { device_digest: dev1 },
    });
    assert.equal(t2.status, 409);
    assert.equal(t2.json.error, "device_trial_used");

    // 2. Super admin generates 1 two-device monthly key
    const gen = await srv.call("/api/admin/keys/batch", {
      method: "POST",
      token: "tok-admin",
      body: { count: 1, plan_code: "monthly", max_devices: 2, batch_label: "launch", reason: "Initial customer batch" },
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
    assert.equal(ver.payload.plan_code, "monthly");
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
    assert.ok(typeof t2.json.message === "string" && t2.json.message.length > 0);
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
      body: { device_digest: dev3 },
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
    assert.ok(custHistory.some((l) => l.outcome === "denied" && l.failure_reason === "device_trial_used"));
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
    assert.ok(plansJson.plans.some((p) => p.code === "monthly"));

    const rootStoreHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.match(rootStoreHtml, /<title>Store<\/title>/);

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
