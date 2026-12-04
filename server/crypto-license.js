"use strict";

const crypto = require("crypto");

const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Excludes 0/O/1/I
const TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24h short-lived online token

function maskIp(rawIp) {
  const ip = String(rawIp || "").replace(/^::ffff:/, "").trim();
  if (!ip) return "";
  if (ip.includes(".")) {
    const parts = ip.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (ip.includes(":")) {
    const parts = ip.split(":").slice(0, 3);
    return `${parts.join(":")}::/48`;
  }
  return "";
}

function maskEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0) return "";
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***@${domain}`;
}

function normalizeLicenseKey(rawKey) {
  return String(rawKey || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^NEO/, "NEO");
}

function formatLicenseKeyFromChars(chars) {
  return `NEO-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

function computeCheckChar(body15) {
  const digest = crypto.createHash("sha256").update(body15, "utf8").digest();
  return KEY_ALPHABET[digest[0] % KEY_ALPHABET.length];
}

function generateLicenseKey() {
  const bytes = crypto.randomBytes(15);
  let body15 = "";
  for (let i = 0; i < 15; i += 1) {
    body15 += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  }
  const check = computeCheckChar(body15);
  const full16 = body15 + check;
  const formatted = formatLicenseKeyFromChars(full16);
  return {
    key: formatted,
    prefix: formatted.slice(0, 8), // 'NEO-XXXX'
  };
}

function isValidKeySyntax(rawKey) {
  const norm = normalizeLicenseKey(rawKey);
  if (!norm.startsWith("NEO") || norm.length !== 19) return false;
  const chars = norm.slice(3);
  for (const ch of chars) {
    if (!KEY_ALPHABET.includes(ch)) return false;
  }
  return computeCheckChar(chars.slice(0, 15)) === chars[15];
}

function hashLicenseKey(rawKey, pepper) {
  if (!pepper) throw new Error("LICENSE_KEY_PEPPER missing");
  const norm = normalizeLicenseKey(rawKey);
  return crypto.createHmac("sha256", pepper).update(norm, "utf8").digest("hex");
}

function hashDeviceDigest(clientDigest, pepper) {
  if (!pepper) throw new Error("DEVICE_HASH_PEPPER missing");
  const clean = String(clientDigest || "").trim().toLowerCase();
  if (!/^[a-f0-9]{32,128}$/.test(clean)) {
    return null;
  }
  return crypto.createHmac("sha256", pepper).update(clean, "utf8").digest("hex");
}

function generateEd25519KeyPair() {
  return crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signLicenseToken(claims, { privateKeyPem, kid = "neo-lic-v1", nowMs = Date.now(), ttlSeconds = TOKEN_TTL_SECONDS } = {}) {
  if (!privateKeyPem) throw new Error("Missing private signing key");
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const header = { alg: "EdDSA", typ: "neo-lic+jwt", kid };
  const payload = {
    jti: crypto.randomUUID(),
    kid,
    iat,
    exp,
    server_time: nowMs,
    ...claims,
  };
  const hEnc = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const pEnc = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${hEnc}.${pEnc}`;
  const sig = crypto.sign(null, Buffer.from(signingInput, "utf8"), privateKeyPem).toString("base64url");
  return `${signingInput}.${sig}`;
}

function verifyLicenseToken(token, publicKeysByKid, { nowMs = Date.now(), clockSkewSec = 60 } = {}) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return { valid: false, error: "malformed_token" };
    const [hEnc, pEnc, sEnc] = parts;
    const header = JSON.parse(Buffer.from(hEnc, "base64url").toString("utf8"));
    if (header?.alg !== "EdDSA" || !header?.kid) {
      return { valid: false, error: "invalid_header" };
    }
    const pubPem =
      typeof publicKeysByKid === "string"
        ? publicKeysByKid
        : publicKeysByKid?.[header.kid];
    if (!pubPem) return { valid: false, error: "unknown_kid" };

    const signingInput = Buffer.from(`${hEnc}.${pEnc}`, "utf8");
    const sigBuf = Buffer.from(sEnc, "base64url");
    if (!crypto.verify(null, signingInput, pubPem, sigBuf)) {
      return { valid: false, error: "invalid_signature" };
    }

    const payload = JSON.parse(Buffer.from(pEnc, "base64url").toString("utf8"));
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isFinite(payload.exp) || nowSec - clockSkewSec > payload.exp) {
      return { valid: false, error: "token_expired", payload };
    }
    return { valid: true, header, payload };
  } catch {
    return { valid: false, error: "verify_failed" };
  }
}

module.exports = {
  TOKEN_TTL_SECONDS,
  maskIp,
  maskEmail,
  normalizeLicenseKey,
  generateLicenseKey,
  isValidKeySyntax,
  hashLicenseKey,
  hashDeviceDigest,
  generateEd25519KeyPair,
  signLicenseToken,
  verifyLicenseToken,
};
