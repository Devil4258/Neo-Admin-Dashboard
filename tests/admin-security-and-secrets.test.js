"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { loadConfig, getPublicClientConfig } = require("../server/config");
const {
  generateLicenseKey,
  isValidKeySyntax,
  hashLicenseKey,
  hashDeviceDigest,
  generateEd25519KeyPair,
  signLicenseToken,
  verifyLicenseToken,
  maskIp,
  maskEmail,
} = require("../server/crypto-license");

const ROOT_DIR = path.join(__dirname, "..");

test(".env.example has variable names only and .gitignore excludes .env secrets", () => {
  const example = fs.readFileSync(path.join(ROOT_DIR, ".env.example"), "utf8");
  const lines = example
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(lines.length >= 10);
  for (const line of lines) {
    assert.match(line, /^[A-Z0-9_]+=$/, `Expected empty key-only entry, got: ${line}`);
  }

  const gitignore = fs.readFileSync(path.join(ROOT_DIR, ".gitignore"), "utf8");
  assert.match(gitignore, /^\.env$/m);
  assert.match(gitignore, /^\.env\.\*$/m);
  assert.match(gitignore, /^!\.env\.example$/m);
});

test("getPublicClientConfig and web/ sources never expose service-role or signing secrets", () => {
  const cfg = loadConfig({
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-public-key",
    SUPABASE_SERVICE_ROLE_KEY: "SUPER_SECRET_SERVICE_ROLE_KEY_12345",
    GOOGLE_CLIENT_SECRET: "GOCSPX-secret-value",
    LICENSE_KEY_PEPPER: "key-pepper-secret",
    DEVICE_HASH_PEPPER: "device-pepper-secret",
    LICENSE_SIGNING_PRIVATE_KEY: "PRIVATE-KEY-MATERIAL",
    NOWPAYMENTS_API_KEY: "NP-API-KEY-SECRET",
    NOWPAYMENTS_IPN_SECRET: "NP-IPN-SECRET",
  });

  const pub = getPublicClientConfig(cfg);
  const serialized = JSON.stringify(pub);
  assert.equal(pub.supabaseUrl, "https://example.supabase.co");
  assert.equal(pub.supabaseAnonKey, "anon-public-key");
  assert.ok(!serialized.includes("SUPER_SECRET_SERVICE_ROLE_KEY_12345"));
  assert.ok(!serialized.includes("GOCSPX-secret-value"));
  assert.ok(!serialized.includes("key-pepper-secret"));
  assert.ok(!serialized.includes("device-pepper-secret"));
  assert.ok(!serialized.includes("PRIVATE-KEY-MATERIAL"));
  assert.ok(!serialized.includes("NP-API-KEY-SECRET"));
  assert.ok(!serialized.includes("NP-IPN-SECRET"));

  // Verify frontend source never references server-only env names
  const webFiles = [
    path.join(ROOT_DIR, "web", "src", "App.jsx"),
    path.join(ROOT_DIR, "web", "src", "api.js"),
    path.join(ROOT_DIR, "web", "src", "components", "LoginAndMfa.jsx"),
    path.join(ROOT_DIR, "web", "src", "components", "AdminPages.jsx"),
    path.join(ROOT_DIR, "web", "store", "Store.jsx"),
    path.join(ROOT_DIR, "web", "store", "config.js"),
  ];
  for (const f of webFiles) {
    const src = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(src, /SUPABASE_SERVICE_ROLE_KEY|GOOGLE_CLIENT_SECRET|LICENSE_SIGNING_PRIVATE_KEY|LICENSE_KEY_PEPPER|DEVICE_HASH_PEPPER|NOWPAYMENTS_API_KEY|NOWPAYMENTS_IPN_SECRET/);
  }

  const distAssetsDir = path.join(ROOT_DIR, "web-dist", "assets");
  if (fs.existsSync(distAssetsDir)) {
    for (const file of fs.readdirSync(distAssetsDir)) {
      if (!file.endsWith(".js")) continue;
      const bundle = fs.readFileSync(path.join(distAssetsDir, file), "utf8");
      assert.doesNotMatch(
        bundle,
        /SUPABASE_SERVICE_ROLE_KEY|GOOGLE_CLIENT_SECRET|LICENSE_SIGNING_PRIVATE_KEY|LICENSE_KEY_PEPPER|DEVICE_HASH_PEPPER|NOWPAYMENTS_API_KEY|NOWPAYMENTS_IPN_SECRET/,
      );
    }
  }
});

test("Ed25519 license tokens verify validly, reject tampering/expiry, and license key checksum works", () => {
  const gen = generateLicenseKey();
  assert.match(gen.key, /^NEO-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(isValidKeySyntax(gen.key), true);
  assert.equal(isValidKeySyntax(gen.key.slice(0, -1) + (gen.key.endsWith("A") ? "B" : "A")), false);

  const hash1 = hashLicenseKey(gen.key, "pepper-1");
  const hash2 = hashLicenseKey(gen.key.toLowerCase(), "pepper-1");
  assert.equal(hash1, hash2);

  assert.equal(hashDeviceDigest("not-hex", "pep"), null);
  assert.ok(hashDeviceDigest("a".repeat(64), "pep").length === 64);

  const kp = generateEd25519KeyPair();
  const nowMs = Date.now();
  const token = signLicenseToken(
    { sub: "user-1", plan_code: "lifetime", max_devices: 3 },
    { privateKeyPem: kp.privateKey, kid: "k1", nowMs, ttlSeconds: 3600 },
  );

  const ok = verifyLicenseToken(token, { k1: kp.publicKey }, { nowMs: nowMs + 10_000 });
  assert.equal(ok.valid, true);
  assert.equal(ok.payload.plan_code, "lifetime");

  const expired = verifyLicenseToken(token, { k1: kp.publicKey }, { nowMs: nowMs + 3700_000 });
  assert.equal(expired.valid, false);
  assert.equal(expired.error, "token_expired");

  // Tamper payload character
  const parts = token.split(".");
  const tampered = `${parts[0]}.${parts[1].slice(0, -1)}X.${parts[2]}`;
  const bad = verifyLicenseToken(tampered, { k1: kp.publicKey }, { nowMs });
  assert.equal(bad.valid, false);

  assert.equal(maskIp("203.0.113.45"), "203.0.113.0/24");
  assert.equal(maskEmail("alice@example.com"), "al***@example.com");
});
