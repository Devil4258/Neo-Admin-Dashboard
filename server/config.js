"use strict";

const crypto = require("crypto");

function parseBool(val, fallback) {
  if (val === undefined || val === null || val === "") return fallback;
  const s = String(val).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
}

function parseOrigins(raw, fallbackOrigin) {
  const list = String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (fallbackOrigin && !list.includes(fallbackOrigin)) {
    list.unshift(fallbackOrigin);
  }
  return list.filter((o) => o !== "*");
}

function normalizePem(raw) {
  if (!raw) return "";
  return String(raw).replace(/\\n/g, "\n").trim();
}

/**
 * Load server configuration strictly from environment variables.
 * Secret fields are never returned by getPublicClientConfig() and must never be logged.
 */
function loadConfig(env = process.env) {
  const port = Math.max(1, Math.min(65535, Number(env.PORT) || 4100));
  const nodeEnv = String(env.NODE_ENV || "development").trim();
  const appOrigin = String(env.APP_ORIGIN || `http://localhost:5173`).trim().replace(/\/+$/, "");
  const allowedOrigins = parseOrigins(env.ADMIN_ALLOWED_ORIGINS, appOrigin);

  const supabaseUrl = String(env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const supabaseAnonKey = String(env.SUPABASE_ANON_KEY || "").trim();
  const supabaseServiceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  const googleClientId = String(env.GOOGLE_CLIENT_ID || "").trim();
  const googleClientSecret = String(env.GOOGLE_CLIENT_SECRET || "").trim();

  const bootstrapSuperAdminEmail = String(env.BOOTSTRAP_SUPER_ADMIN_EMAIL || "")
    .trim()
    .toLowerCase();
  const adminSessionTtlMinutes = Math.max(
    5,
    Math.min(1440, Number(env.ADMIN_SESSION_TTL_MINUTES) || 60),
  );
  const adminMfaRequired = parseBool(env.ADMIN_MFA_REQUIRED, true);

  // Ephemeral dev fallback ONLY when not configured in non-production, so dev tests don't crash.
  const isProd = nodeEnv === "production";
  const licenseKeyPepper =
    String(env.LICENSE_KEY_PEPPER || "").trim() ||
    (isProd ? "" : "dev-license-key-pepper-change-me");
  const deviceHashPepper =
    String(env.DEVICE_HASH_PEPPER || "").trim() ||
    (isProd ? "" : "dev-device-hash-pepper-change-me");

  const licenseSigningKid = String(env.LICENSE_SIGNING_KID || "neo-lic-v1").trim();
  const licenseSigningPrivateKey = normalizePem(env.LICENSE_SIGNING_PRIVATE_KEY);
  const licenseSigningPublicKey = normalizePem(env.LICENSE_SIGNING_PUBLIC_KEY);
  const neoDownloadUrl = String(env.NEO_DOWNLOAD_URL || "").trim();
  const neoAppVersion = String(env.NEO_APP_VERSION || "").trim();
  const neoFileSize = String(env.NEO_FILE_SIZE || "").trim();
  const nowpaymentsApiKey = String(env.NOWPAYMENTS_API_KEY || "").trim();
  const nowpaymentsIpnSecret = String(env.NOWPAYMENTS_IPN_SECRET || env.NOWPAYMENTS_IPN_SEC || "").trim();
  const nowpaymentsApiBase = String(env.NOWPAYMENTS_API_BASE || "https://api.nowpayments.io/v1")
    .trim()
    .replace(/\/+$/, "");
  const rawPrice = Number(env.LIFETIME_PRICE_USD);
  const lifetimePriceUsd = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice * 100) / 100 : 40;

  return Object.freeze({
    port,
    nodeEnv,
    isProd,
    appOrigin,
    allowedOrigins,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    googleClientId,
    googleClientSecret,
    bootstrapSuperAdminEmail,
    adminSessionTtlMinutes,
    adminMfaRequired,
    licenseKeyPepper,
    deviceHashPepper,
    licenseSigningKid,
    licenseSigningPrivateKey,
    licenseSigningPublicKey,
    neoDownloadUrl,
    neoAppVersion,
    neoFileSize,
    nowpaymentsApiKey,
    nowpaymentsIpnSecret,
    nowpaymentsApiBase,
    lifetimePriceUsd,
  });
}

/**
 * Public-safe subset exposed to the browser SPA.
 * Never includes SUPABASE_SERVICE_ROLE_KEY, GOOGLE_CLIENT_SECRET, peppers, or signing private keys.
 */
function getPublicClientConfig(cfg) {
  return {
    appName: "NEO Admin",
    supabaseUrl: cfg.supabaseUrl,
    supabaseAnonKey: cfg.supabaseAnonKey,
    mfaRequired: Boolean(cfg.adminMfaRequired),
    configured: Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey),
  };
}

function validateProductionConfig(cfg) {
  const missing = [];
  if (!cfg.supabaseUrl) missing.push("SUPABASE_URL");
  if (!cfg.supabaseAnonKey) missing.push("SUPABASE_ANON_KEY");
  if (!cfg.supabaseServiceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!cfg.licenseKeyPepper) missing.push("LICENSE_KEY_PEPPER");
  if (!cfg.deviceHashPepper) missing.push("DEVICE_HASH_PEPPER");
  if (!cfg.licenseSigningPrivateKey) missing.push("LICENSE_SIGNING_PRIVATE_KEY");
  return missing;
}

function createEphemeralSigningKeysIfDev(cfg) {
  if (cfg.licenseSigningPrivateKey) {
    return {
      kid: cfg.licenseSigningKid,
      privateKeyPem: cfg.licenseSigningPrivateKey,
      publicKeyPem: cfg.licenseSigningPublicKey,
    };
  }
  if (cfg.isProd) {
    throw new Error("LICENSE_SIGNING_PRIVATE_KEY is required in production.");
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { kid: cfg.licenseSigningKid, privateKeyPem: privateKey, publicKeyPem: publicKey };
}

module.exports = {
  loadConfig,
  getPublicClientConfig,
  validateProductionConfig,
  createEphemeralSigningKeysIfDev,
};
