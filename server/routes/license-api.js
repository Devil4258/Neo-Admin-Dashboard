"use strict";

const express = require("express");
const {
  hashDeviceDigest,
  hashLicenseKey,
  isValidKeySyntax,
  maskEmail,
  signLicenseToken,
} = require("../crypto-license");

const FRIENDLY_ERRORS = {
  plans_unavailable: "Could not load subscription plans right now.",
  trial_start_failed: "Could not start your free trial right now.",
  trial_already_used: "Your free trial has already been used on this account.",
  device_trial_used: "A free trial has already been claimed on this PC.",
  invalid_key_format: "Enter a valid license key formatted as NEO-XXXX-XXXX-XXXX-XXXX.",
  invalid_key: "That license key was not found.",
  key_redeemed: "This license key has already been redeemed.",
  key_revoked: "This license key has been revoked.",
  key_expired: "This license key has expired.",
  key_already_redeemed: "This license key has already been redeemed.",
  redeem_failed: "Could not redeem this license key right now.",
  no_active_subscription: "No active subscription found on this account.",
  device_limit_reached: "Device limit reached for this plan. Deactivate another PC or revoke a device.",
  device_activation_failed: "Could not activate this device right now.",
  device_not_found: "This device is not registered on your license.",
  device_not_active: "This device is no longer active on your license.",
  deactivate_failed: "Could not deactivate this device right now.",
  device_blocked: "This device has been blocked by an administrator.",
  subscription_expired_or_revoked: "Your subscription has expired or was revoked.",
  refresh_failed: "Could not refresh your license right now.",
  invalid_device_digest: "device_digest must be a 32-128 char lowercase hex digest (never send raw hardware serials).",
};

/**
 * Desktop Activation & Licensing API consumed by NEO.exe in Step 2.
 * All secrets (SUPABASE_SERVICE_ROLE_KEY, peppers, Ed25519 private key) remain server-only.
 */
function createLicenseApiRouter({ config, store, authMw, signingKeys, limiters }) {
  const router = express.Router();

  function errorJson(res, status, error, extra = {}) {
    return res.status(status).json({
      ok: false,
      error,
      message: FRIENDLY_ERRORS[error] || extra.message || "License request failed.",
      ...extra,
    });
  }

  async function logCustomerHistory(req, outcome, failureReason = null) {
    if (!req?.customer) return;
    await store.recordLoginHistory({
      subject_type: "customer",
      subject_id: req.customer.id,
      email_masked: maskEmail(req.customer.email),
      ip_prefix: req.clientIpPrefix,
      mfa_aal: req.authUser?.aal || "aal1",
      outcome,
      ...(failureReason ? { failure_reason: failureReason } : {}),
    });
  }

  function parseDeviceHash(req, res) {
    const hashed = hashDeviceDigest(req.body?.device_digest, config.deviceHashPepper);
    if (!hashed) {
      errorJson(res, 400, "invalid_device_digest");
      return null;
    }
    return hashed;
  }

  function mintDesktopToken({ customer, subscription, deviceHash, deviceDigest }) {
    const plan = subscription.plans || {};
    const graceHours = Number(plan.offline_grace_hours ?? 168);
    const nowMs = Date.now();
    const graceUntil = Math.floor((nowMs + graceHours * 3600_000) / 1000);
    const expiresAtSec = subscription.current_period_end
      ? Math.floor(new Date(subscription.current_period_end).getTime() / 1000)
      : null;
    const maxDevices = Math.min(
      3,
      Math.max(1, Number(subscription.max_devices_override || plan.max_devices || 1)),
    );

    const token = signLicenseToken(
      {
        iss: config.appOrigin || "neo-license-server",
        sub: customer.id,
        device_hash: deviceHash,
        device_digest: deviceDigest,
        plan_code: subscription.plan_code,
        status: subscription.status,
        max_devices: maxDevices,
        byok: Boolean(plan.features?.byok ?? true),
        cloud: Boolean(plan.features?.cloud ?? false),
        entitlement_version: Number(customer.entitlement_version || 1),
        plan_expires_at: expiresAtSec,
        grace_until: expiresAtSec ? Math.min(graceUntil, expiresAtSec) : graceUntil,
      },
      { privateKeyPem: signingKeys.privateKeyPem, kid: signingKeys.kid, nowMs },
    );

    return {
      token,
      plan_code: subscription.plan_code,
      status: subscription.status,
      max_devices: maxDevices,
      current_period_end: subscription.current_period_end,
      grace_until: new Date(
        (expiresAtSec ? Math.min(graceUntil, expiresAtSec) : graceUntil) * 1000,
      ).toISOString(),
      server_time: nowMs,
    };
  }

  router.get("/plans", async (_req, res) => {
    try {
      const all = await store.listPlans();
      const active = all.filter((p) => p.is_active);
      res.json({ ok: true, plans: active });
    } catch {
      errorJson(res, 500, "plans_unavailable");
    }
  });

  router.get("/download", (_req, res) => {
    res.json({
      ok: true,
      downloadUrl: config.neoDownloadUrl || "",
      version: config.neoAppVersion || "",
      fileSize: config.neoFileSize || "",
    });
  });

  router.get("/license/public-keys", (_req, res) => {
    res.json({
      ok: true,
      keys: signingKeys.publicKeyPem
        ? { [signingKeys.kid]: signingKeys.publicKeyPem }
        : {},
    });
  });

  router.post(
    "/trial/start",
    limiters.activate,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const deviceHash = parseDeviceHash(req, res);
        if (!deviceHash) return;
        const result = await store.startTrial({ customer: req.customer, deviceHash });
        if (!result.ok) {
          await logCustomerHistory(req, "denied", result.error);
          return errorJson(res, result.status || 409, result.error);
        }
        await logCustomerHistory(req, "success");
        return res.status(201).json({ ok: true, subscription: result.subscription });
      } catch {
        return errorJson(res, 500, "trial_start_failed");
      }
    },
  );

  router.post(
    "/keys/redeem",
    limiters.redeem,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const rawKey = String(req.body?.key || "").trim();
        if (!isValidKeySyntax(rawKey)) {
          await logCustomerHistory(req, "denied", "invalid_key_syntax");
          return errorJson(res, 400, "invalid_key_format");
        }
        const keyHash = hashLicenseKey(rawKey, config.licenseKeyPepper);
        const result = await store.redeemLicenseKey({ customer: req.customer, keyHash });
        if (!result.ok) {
          await logCustomerHistory(req, "denied", result.error);
          return errorJson(res, result.status || 400, result.error);
        }
        await logCustomerHistory(req, "success");
        return res.json({
          ok: true,
          key_prefix: result.keyPrefix,
          subscription: result.subscription,
        });
      } catch {
        return errorJson(res, 500, "redeem_failed");
      }
    },
  );

  router.post(
    "/devices/activate",
    limiters.activate,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const deviceHash = parseDeviceHash(req, res);
        if (!deviceHash) return;
        const sub = await store.getActiveEntitlement(req.customer.id);
        if (!sub) {
          await logCustomerHistory(req, "denied", "no_active_subscription");
          return errorJson(res, 403, "no_active_subscription");
        }

        const act = await store.activateDevice({
          customer: req.customer,
          subscription: sub,
          deviceHash,
          label: String(req.body?.label || "Desktop").trim().slice(0, 48),
          platform: String(req.body?.platform || "win32").trim().slice(0, 20),
          appVersion: String(req.body?.app_version || "1.0.0").trim().slice(0, 24),
        });
        if (!act.ok) {
          await logCustomerHistory(req, "denied", act.error);
          return errorJson(res, act.status || 403, act.error, {
            max_devices: act.maxDevices,
          });
        }

        await logCustomerHistory(req, "success");

        const issued = mintDesktopToken({
          customer: req.customer,
          subscription: sub,
          deviceHash,
          deviceDigest: String(req.body?.device_digest || "").trim().toLowerCase(),
        });
        return res.json({ ok: true, device: act.device, ...issued });
      } catch {
        return errorJson(res, 500, "device_activation_failed");
      }
    },
  );

  router.post(
    "/devices/deactivate",
    limiters.activate,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const deviceHash = parseDeviceHash(req, res);
        if (!deviceHash) return;
        const resDeact = await store.deactivateDevice({
          customerId: req.customer.id,
          deviceHash,
        });
        if (!resDeact.ok) {
          await logCustomerHistory(req, "denied", resDeact.error);
          return errorJson(res, resDeact.status || 404, resDeact.error);
        }
        await logCustomerHistory(req, "success");
        return res.json({ ok: true, device: resDeact.device });
      } catch {
        return errorJson(res, 500, "deactivate_failed");
      }
    },
  );

  router.post(
    "/license/refresh",
    limiters.refresh,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const deviceHash = parseDeviceHash(req, res);
        if (!deviceHash) return;
        const device = await store.findCustomerDevice(req.customer.id, deviceHash);
        if (!device || device.status !== "active") {
          const reason = device?.status === "blocked" ? "device_blocked" : "device_not_active";
          await logCustomerHistory(req, "denied", reason);
          return errorJson(res, 403, reason);
        }
        const sub = await store.getActiveEntitlement(req.customer.id);
        if (!sub) {
          await logCustomerHistory(req, "denied", "subscription_expired_or_revoked");
          return errorJson(res, 403, "subscription_expired_or_revoked");
        }
        const issued = mintDesktopToken({
          customer: req.customer,
          subscription: sub,
          deviceHash,
          deviceDigest: String(req.body?.device_digest || "").trim().toLowerCase(),
        });
        return res.json({ ok: true, ...issued });
      } catch {
        return errorJson(res, 500, "refresh_failed");
      }
    },
  );

  return router;
}

module.exports = { createLicenseApiRouter };
