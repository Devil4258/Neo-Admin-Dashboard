"use strict";

const crypto = require("crypto");
const express = require("express");
const {
  hashDeviceDigest,
  hashLicenseKey,
  isValidKeySyntax,
  maskEmail,
  maskIp,
  signLicenseToken,
} = require("../crypto-license");
const { getClientIp } = require("../middleware/auth");

const FRIENDLY_ERRORS = {
  plans_unavailable: "Could not load subscription plans right now.",
  trial_disabled: "Free trials have been discontinued. Purchase or redeem a Lifetime License.",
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
  nowpayments_not_configured: "NOWPayments checkout is not configured on the server yet.",
  nowpayments_error: "Could not create a NOWPayments checkout invoice right now.",
  payments_schema_missing: "Database table payment_orders is missing in Supabase. Run supabase/migrations/002_lifetime_only_and_nowpayments.sql in Supabase SQL Editor.",
  already_lifetime: "Your Google account already has an active Lifetime License.",
};

function resolvePublicOrigin(req, config) {
  const configured = String(config?.appOrigin || "").trim().replace(/\/+$/, "");
  if (configured && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured)) {
    return configured;
  }
  const fwdHost = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0].trim();
  const fwdProto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  if (fwdHost) return `${fwdProto}://${fwdHost}`;
  return configured || "http://localhost:4100";
}

function sortObjectKeys(val) {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(sortObjectKeys);
  return Object.keys(val)
    .sort()
    .reduce((acc, k) => {
      acc[k] = sortObjectKeys(val[k]);
      return acc;
    }, {});
}

function verifyNowPaymentsSig(payload, signatureHeader, ipnSecret) {
  if (!signatureHeader || !ipnSecret) return false;
  const sig = String(signatureHeader).trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(sig)) return false;
  const sorted = sortObjectKeys(payload || {});
  const expected = crypto
    .createHmac("sha512", ipnSecret)
    .update(JSON.stringify(sorted))
    .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex"));
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim()) && String(email).length <= 160;
}

/**
 * Desktop Activation & Licensing API consumed by NEO.exe in Step 2, plus NOWPayments checkout.
 * All secrets (SUPABASE_SERVICE_ROLE_KEY, peppers, Ed25519 private key, NOWPayments keys) remain server-only.
 */
function createLicenseApiRouter({ config, store, authMw, signingKeys, limiters, storeMonitor = null, fetchImpl = globalThis.fetch }) {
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

  function mintDesktopToken({ customer, authUser = null, subscription, deviceHash, deviceDigest }) {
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
        auth_user_id: authUser?.id ? String(authUser.id) : null,
        email: String(customer.email || authUser?.email || "").trim().toLowerCase() || null,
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
      const [all, paymentsReady] = await Promise.all([
        store.listPlans(),
        store.isPaymentOrdersReady ? store.isPaymentOrdersReady().catch(() => false) : Promise.resolve(true),
      ]);
      const active = all.filter((p) => p.is_active && p.code === "lifetime");
      res.json({
        ok: true,
        plans: active,
        lifetimePriceUsd: config.lifetimePriceUsd,
        nowpaymentsEnabled: Boolean(config.nowpaymentsApiKey),
        paymentsReady: Boolean(paymentsReady),
      });
    } catch {
      errorJson(res, 500, "plans_unavailable");
    }
  });

  router.post(
    "/store/event",
    limiters.storeEvent || limiters.entitlement || limiters.activate,
    (req, res) => {
      try {
        if (storeMonitor) {
          storeMonitor.record({
            type: req.body?.type,
            path: req.body?.path,
            label: req.body?.label,
            email: req.body?.email,
            ipPrefix: maskIp(getClientIp(req)),
          });
        }
        return res.json({ ok: true });
      } catch {
        return res.json({ ok: true });
      }
    },
  );

  router.get(
    "/account/entitlement",
    limiters.entitlement || limiters.activate,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const sub = await store.getActiveEntitlement(req.customer.id);
        return res.json({
          ok: true,
          email: req.customer.email,
          entitled: Boolean(sub),
          planCode: sub?.plan_code || null,
          maxDevices: sub ? Math.min(3, Math.max(1, Number(sub.max_devices_override || sub.plans?.max_devices || 3))) : null,
        });
      } catch {
        return res.status(500).json({ ok: false, error: "entitlement_check_failed" });
      }
    },
  );

  router.post(
    "/payments/nowpayments/create",
    limiters.activate,
    authMw.attachVerifiedUser,
    authMw.requireCustomer,
    async (req, res) => {
      try {
        const email = String(req.customer?.email || "").trim().toLowerCase();
        const agreed = Boolean(req.body?.agreed);
        if (!isValidEmail(email)) {
          return res.status(400).json({ ok: false, error: "invalid_email", message: "Your Google account email is missing or invalid." });
        }
        if (!agreed) {
          return res.status(400).json({ ok: false, error: "terms_required", message: "Please confirm the terms checkbox first." });
        }
        const existingSub = await store.getActiveEntitlement(req.customer.id);
        if (existingSub) {
          return errorJson(res, 409, "already_lifetime");
        }
        if (!config.nowpaymentsApiKey) {
          return errorJson(res, 503, "nowpayments_not_configured");
        }

        const orderId = `NEO-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
        const amountUsd = Number(config.lifetimePriceUsd || 40);
        await store.createPaymentOrder({
          orderId,
          customerEmail: email,
          customerId: req.customer.id,
          planCode: "lifetime",
          amountUsd,
          provider: "nowpayments",
        });

        const origin = resolvePublicOrigin(req, config);
        const resp = await fetchImpl(`${config.nowpaymentsApiBase}/invoice`, {
          method: "POST",
          headers: {
            "x-api-key": config.nowpaymentsApiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            price_amount: amountUsd,
            price_currency: "usd",
            order_id: orderId,
            order_description: "NEO AI Lifetime License (Up to 3 PCs)",
            ipn_callback_url: `${origin}/v1/payments/nowpayments/ipn`,
            success_url: `${origin}/checkout?order_id=${encodeURIComponent(orderId)}&status=success`,
            cancel_url: `${origin}/checkout`,
          }),
        });
        const rawText = typeof resp.text === "function" ? await resp.text() : "";
        let data = {};
        try {
          data = rawText ? JSON.parse(rawText) : (typeof resp.json === "function" ? await resp.json().catch(() => ({})) : {});
        } catch {
          data = {};
        }

        if (!resp.ok || !data?.invoice_url) {
          const npErr = String(data?.message || data?.error || (rawText && rawText.slice(0, 160)) || `NOWPayments HTTP ${resp.status}`);
          console.error(`[payments] NOWPayments invoice failed status=${resp.status} msg=${npErr}`);
          await store.updatePaymentOrder(orderId, { status: "failed", raw_status: npErr.slice(0, 120) }).catch(() => {});
          return errorJson(res, 502, "nowpayments_error", { message: `NOWPayments error: ${npErr}` });
        }

        await store.updatePaymentOrder(orderId, {
          provider_invoice_id: data.id ? String(data.id) : null,
          invoice_url: String(data.invoice_url),
        });

        storeMonitor?.record({
          type: "checkout_start",
          path: "/checkout",
          label: `Order ${orderId} ($${amountUsd})`,
          email,
          ipPrefix: req.clientIpPrefix || "",
        });

        return res.status(201).json({
          ok: true,
          orderId,
          invoiceUrl: String(data.invoice_url),
          amountUsd,
        });
      } catch (err) {
        console.error(`[payments] Create checkout error code=${err?.code || "unknown"} msg=${err?.message || ""}`);
        if (err?.code === "payments_schema_missing") {
          return errorJson(res, 503, "payments_schema_missing");
        }
        return errorJson(res, 500, "nowpayments_error", {
          message: err?.message ? `Checkout error: ${err.message}` : undefined,
        });
      }
    },
  );

  router.post("/payments/nowpayments/ipn", async (req, res) => {
    try {
      if (!config.nowpaymentsIpnSecret) {
        return res.status(503).json({ ok: false, error: "ipn_not_configured" });
      }
      const sigHeader = req.headers["x-nowpayments-sig"];
      if (!verifyNowPaymentsSig(req.body, sigHeader, config.nowpaymentsIpnSecret)) {
        return res.status(401).json({ ok: false, error: "invalid_signature" });
      }

      const orderId = String(req.body?.order_id || "").trim();
      const order = await store.getPaymentOrderByOrderId(orderId);
      if (!order) {
        return res.status(404).json({ ok: false, error: "order_not_found" });
      }

      const rawStatus = String(req.body?.payment_status || "").trim().toLowerCase();
      const payCurrency = req.body?.pay_currency ? String(req.body.pay_currency).trim().toLowerCase() : null;
      const providerPaymentId = req.body?.payment_id ? String(req.body.payment_id).trim() : null;
      const priceCurrency = String(req.body?.price_currency || "usd").trim().toLowerCase();
      const priceAmount = Number(req.body?.price_amount ?? order.amount_usd);

      if (priceCurrency !== "usd" || !Number.isFinite(priceAmount) || priceAmount + 0.01 < Number(order.amount_usd)) {
        return res.status(400).json({ ok: false, error: "amount_mismatch" });
      }

      if (rawStatus === "finished") {
        await store.markOrderPaidAndGrantLifetime(orderId, {
          payCurrency,
          providerPaymentId,
          rawStatus,
          source: "gateway",
        });
        storeMonitor?.record({
          type: "checkout_start",
          path: "/checkout",
          label: `Payment confirmed (${orderId}${payCurrency ? ` · ${payCurrency}` : ""})`,
          email: order.customer_email,
          ipPrefix: maskIp(getClientIp(req)),
        });
      } else if (rawStatus) {
        await store.updatePaymentOrder(orderId, {
          status: rawStatus,
          raw_status: rawStatus,
          ...(payCurrency ? { pay_currency: payCurrency } : {}),
          ...(providerPaymentId ? { provider_payment_id: providerPaymentId } : {}),
        });
      }

      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ ok: false, error: "ipn_failed" });
    }
  });

  router.get("/payments/status/:orderId", limiters.entitlement || limiters.activate, async (req, res) => {
    try {
      const orderId = String(req.params.orderId || "").trim();
      if (!/^NEO-[A-Za-z0-9_-]{8,48}$/.test(orderId)) {
        return res.status(400).json({ ok: false, error: "invalid_order_id" });
      }
      const order = await store.getPaymentOrderByOrderId(orderId);
      if (!order) {
        return res.status(404).json({ ok: false, error: "order_not_found" });
      }
      return res.json({
        ok: true,
        orderId: order.order_id,
        status: order.status,
        rawStatus: order.raw_status,
        payCurrency: order.pay_currency,
        amountUsd: Number(order.amount_usd),
        granted: Boolean(order.license_granted_at),
      });
    } catch {
      return res.status(500).json({ ok: false, error: "payment_status_failed" });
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
    (_req, res) => errorJson(res, 403, "trial_disabled"),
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
          authUser: req.authUser,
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
          authUser: req.authUser,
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
