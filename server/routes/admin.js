"use strict";

const fs = require("fs");
const path = require("path");
const express = require("express");
const { generateLicenseKey, hashLicenseKey } = require("../crypto-license");
const { parseReason } = require("../middleware/auth");

const ALLOWED_ROLES = new Set(["super_admin", "operator", "readonly"]);
const ALLOWED_CUSTOMER_STATUSES = new Set(["active", "suspended", "banned"]);
const MAX_KEY_BATCH = 100;

function summarizeOrders(orders = []) {
  const paid = orders.filter((o) => Boolean(o.license_granted_at) || String(o.status || "").toLowerCase() === "finished");
  const pending = orders.filter(
    (o) => !o.license_granted_at && ["pending", "waiting", "confirming", "sending", "partially_paid"].includes(String(o.status || "").toLowerCase()),
  );
  const failed = orders.filter(
    (o) => !o.license_granted_at && ["failed", "expired", "refunded"].includes(String(o.status || "").toLowerCase()),
  );
  const totalRevenueUsd = paid.reduce((sum, o) => sum + (Number(o.amount_usd) || 0), 0);
  return {
    totalOrders: orders.length,
    paidOrders: paid.length,
    pendingOrders: pending.length,
    failedOrders: failed.length,
    totalRevenueUsd: Math.round(totalRevenueUsd * 100) / 100,
  };
}

function createAdminRouter({ config, store, authMw, adminLimiter, storeMonitor = null, staticDir = null }) {
  const router = express.Router();

  router.use(adminLimiter);
  router.use(authMw.attachVerifiedUser);

  const readOnly = authMw.requireAdmin({ minRole: "readonly" });
  const operator = authMw.requireAdmin({ minRole: "operator" });
  const superAdmin = authMw.requireAdmin({ minRole: "super_admin" });

  // ── Overview ───────────────────────────────────────────────────────────────
  router.get("/overview", readOnly, async (_req, res) => {
    try {
      const overview = await store.getOverview();
      let payments = [];
      let paymentsTableReady = true;
      try {
        payments = await store.listPaymentOrders({ limit: 200 });
      } catch (err) {
        if (/payment_orders|schema cache|does not exist/i.test(err?.message || "")) {
          paymentsTableReady = false;
        }
      }
      const orderSummary = summarizeOrders(payments);
      const monitor = storeMonitor ? storeMonitor.snapshot() : { eventCounts: {}, pageViews: {}, recentEvents: [] };
      res.json({
        ok: true,
        overview: {
          ...overview,
          store: {
            ...orderSummary,
            paymentsTableReady,
            nowpaymentsEnabled: Boolean(config.nowpaymentsApiKey && config.nowpaymentsIpnSecret),
            lifetimePriceUsd: Number(config.lifetimePriceUsd || 40),
            pageViewsTotal: monitor.eventCounts?.pageview || 0,
            checkoutClicks: monitor.eventCounts?.checkout_start || 0,
            downloadClicks: monitor.eventCounts?.download_click || 0,
          },
        },
      });
    } catch {
      res.status(500).json({ ok: false, error: "overview_failed" });
    }
  });

  // ── Store Page Monitoring ──────────────────────────────────────────────────
  router.get("/store-monitor", readOnly, async (_req, res) => {
    try {
      let payments = [];
      let paymentsTableReady = true;
      let warning = "";
      try {
        payments = await store.listPaymentOrders({ limit: 150 });
      } catch (err) {
        if (/payment_orders|schema cache|does not exist/i.test(err?.message || "")) {
          paymentsTableReady = false;
          warning = "Run supabase/migrations/002_lifetime_only_and_nowpayments.sql in Supabase SQL Editor to enable payment_orders.";
        } else {
          throw err;
        }
      }
      const overview = await store.getOverview();
      const orderSummary = summarizeOrders(payments);
      const monitor = storeMonitor
        ? storeMonitor.snapshot()
        : { startedAt: new Date().toISOString(), uptimeSeconds: 0, pageViews: {}, eventCounts: {}, recentEvents: [] };
      const storeBuildReady = Boolean(
        staticDir && fs.existsSync(path.join(staticDir, "store", "index.html")),
      );

      res.json({
        ok: true,
        warning,
        health: {
          storeBuildReady,
          paymentsTableReady,
          nowpaymentsApiKeyConfigured: Boolean(config.nowpaymentsApiKey),
          ipnSecretConfigured: Boolean(config.nowpaymentsIpnSecret),
          downloadConfigured: Boolean(config.neoDownloadUrl),
          downloadUrl: config.neoDownloadUrl || "",
          appVersion: config.neoAppVersion || "1.0.0",
          fileSize: config.neoFileSize || "",
          lifetimePriceUsd: Number(config.lifetimePriceUsd || 40),
          uptimeSeconds: monitor.uptimeSeconds,
          startedAt: monitor.startedAt,
        },
        usersSummary: {
          totalCustomers: overview.totalCustomers,
          activeSubscriptions: overview.activeSubscriptions,
          activeDevices: overview.activeDevices,
          suspendedCustomers: overview.suspendedCustomers,
        },
        orderSummary,
        orders: payments.slice(0, 50),
        traffic: {
          pageViews: monitor.pageViews,
          eventCounts: monitor.eventCounts,
          recentEvents: monitor.recentEvents,
        },
      });
    } catch {
      res.status(500).json({ ok: false, error: "store_monitor_failed" });
    }
  });

  // ── Team / Admin Allowlist ─────────────────────────────────────────────────
  router.get("/team", superAdmin, async (_req, res) => {
    try {
      const team = await store.listTeam();
      res.json({ ok: true, ...team });
    } catch {
      res.status(500).json({ ok: false, error: "team_list_failed" });
    }
  });

  router.post("/team", superAdmin, async (req, res) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const role = String(req.body?.role || "readonly").trim();
      const reason = parseReason(req.body);
      if (!email || !email.includes("@")) {
        return res.status(400).json({ ok: false, error: "invalid_email" });
      }
      if (!ALLOWED_ROLES.has(role)) {
        return res.status(400).json({ ok: false, error: "invalid_role" });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const invite = await store.inviteAdmin({ email, role, invitedByAdmin: req.adminUser });
      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "admin.invite",
        target_type: "admin_invite",
        target_id: email,
        reason,
        after_state: { email, role },
        ip_prefix: req.clientIpPrefix,
      });
      res.status(201).json({ ok: true, invite });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "team_invite_failed" });
    }
  });

  router.patch("/team/:id", superAdmin, async (req, res) => {
    try {
      const reason = parseReason(req.body);
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const role = req.body?.role;
      if (role !== undefined && !ALLOWED_ROLES.has(role)) {
        return res.status(400).json({ ok: false, error: "invalid_role" });
      }
      const is_active = req.body?.is_active;
      const result = await store.updateAdmin(req.params.id, { role, is_active });
      if (!result) return res.status(404).json({ ok: false, error: "admin_not_found" });

      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "admin.update",
        target_type: "admin_user",
        target_id: req.params.id,
        reason,
        before_state: { role: result.before.role, is_active: result.before.is_active },
        after_state: { role: result.after.role, is_active: result.after.is_active },
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, admin: result.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "team_update_failed" });
    }
  });

  // ── Customers / Users ──────────────────────────────────────────────────────
  router.get("/users", readOnly, async (req, res) => {
    try {
      const users = await store.listCustomers({
        search: String(req.query.q || "").trim().slice(0, 80),
        status: String(req.query.status || "").trim(),
      });
      res.json({ ok: true, users });
    } catch {
      res.status(500).json({ ok: false, error: "users_list_failed" });
    }
  });

  router.get("/users/:id", readOnly, async (req, res) => {
    try {
      const detail = await store.getCustomerDetail(req.params.id);
      if (!detail) return res.status(404).json({ ok: false, error: "user_not_found" });
      res.json({ ok: true, ...detail });
    } catch {
      res.status(500).json({ ok: false, error: "user_detail_failed" });
    }
  });

  router.post("/users/:id/status", operator, async (req, res) => {
    try {
      const status = String(req.body?.status || "").trim();
      const reason = parseReason(req.body);
      if (!ALLOWED_CUSTOMER_STATUSES.has(status)) {
        return res.status(400).json({ ok: false, error: "invalid_status" });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const resUpdate = await store.setCustomerStatus(req.params.id, status);
      if (!resUpdate) return res.status(404).json({ ok: false, error: "user_not_found" });

      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: `customer.status.${status}`,
        target_type: "customer",
        target_id: req.params.id,
        reason,
        before_state: { status: resUpdate.before.status, entitlement_version: resUpdate.before.entitlement_version },
        after_state: { status: resUpdate.after.status, entitlement_version: resUpdate.after.entitlement_version },
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, customer: resUpdate.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "status_update_failed" });
    }
  });

  router.post("/users/:id/grant-plan", operator, async (req, res) => {
    try {
      const planCode = String(req.body?.plan_code || "").trim();
      const durationDays = req.body?.duration_days !== undefined && req.body?.duration_days !== null && req.body?.duration_days !== ""
        ? Number(req.body.duration_days)
        : null;
      const maxDevicesOverride = req.body?.max_devices !== undefined && req.body?.max_devices !== null && req.body?.max_devices !== ""
        ? Number(req.body.max_devices)
        : null;
      const reason = parseReason(req.body);
      if (!planCode) return res.status(400).json({ ok: false, error: "plan_code_required" });
      const activePlans = await store.listPlans();
      const targetPlan = activePlans.find((p) => p.code === planCode);
      if (!targetPlan) return res.status(400).json({ ok: false, error: "unknown_plan" });
      if (!targetPlan.is_active) {
        return res.status(400).json({ ok: false, error: "plan_disabled", message: `Plan '${planCode}' is disabled.` });
      }
      if (maxDevicesOverride !== null && (maxDevicesOverride < 1 || maxDevicesOverride > 3)) {
        return res.status(400).json({ ok: false, error: "invalid_max_devices" });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }

      const result = await store.grantPlan(req.params.id, {
        planCode,
        durationDays,
        maxDevicesOverride,
        source: "admin_grant",
      });

      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "customer.grant_plan",
        target_type: "customer",
        target_id: req.params.id,
        reason,
        before_state: result.before,
        after_state: result.after,
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, subscription: result.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "grant_plan_failed" });
    }
  });

  // ── Plans ──────────────────────────────────────────────────────────────────
  router.get("/plans", readOnly, async (_req, res) => {
    try {
      const plans = await store.listPlans();
      res.json({ ok: true, plans });
    } catch {
      res.status(500).json({ ok: false, error: "plans_list_failed" });
    }
  });

  router.put("/plans/:code", superAdmin, async (req, res) => {
    try {
      const code = String(req.params.code || "").trim().toLowerCase();
      const reason = parseReason(req.body);
      if (!/^[a-z0-9_-]{2,24}$/.test(code)) {
        return res.status(400).json({ ok: false, error: "invalid_plan_code" });
      }
      const maxDevices = Number(req.body?.max_devices);
      if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 3) {
        return res.status(400).json({ ok: false, error: "invalid_max_devices", message: "max_devices must be 1..3." });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }

      const resPlan = await store.upsertPlan(code, {
        name: req.body?.name,
        billing_kind: req.body?.billing_kind,
        duration_days: req.body?.duration_days === "" ? null : req.body?.duration_days,
        max_devices: maxDevices,
        offline_grace_hours: req.body?.offline_grace_hours,
        features: req.body?.features,
        is_active: req.body?.is_active,
      });

      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "plan.upsert",
        target_type: "plan",
        target_id: code,
        reason,
        before_state: resPlan.before,
        after_state: resPlan.after,
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, plan: resPlan.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "plan_save_failed" });
    }
  });

  // ── Devices ────────────────────────────────────────────────────────────────
  router.get("/devices", readOnly, async (req, res) => {
    try {
      const devices = await store.listDevices({
        status: String(req.query.status || "").trim(),
        search: String(req.query.q || "").trim().slice(0, 64),
      });
      res.json({ ok: true, devices });
    } catch {
      res.status(500).json({ ok: false, error: "devices_list_failed" });
    }
  });

  for (const [verb, nextStatus] of [
    ["revoke", "revoked"],
    ["block", "blocked"],
    ["unblock", "active"],
  ]) {
    router.post(`/devices/:id/${verb}`, operator, async (req, res) => {
      try {
        const reason = parseReason(req.body);
        if (!reason) {
          return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
        }
        const resDev = await store.updateDeviceStatus(req.params.id, nextStatus);
        if (!resDev) return res.status(404).json({ ok: false, error: "device_not_found" });

        await store.recordAuditLog({
          actor_admin_id: req.adminUser.id,
          actor_email: req.adminUser.email,
          actor_role: req.adminUser.role,
          action: `device.${verb}`,
          target_type: "device",
          target_id: req.params.id,
          reason,
          before_state: { status: resDev.before.status },
          after_state: { status: resDev.after.status },
          ip_prefix: req.clientIpPrefix,
        });
        res.json({ ok: true, device: resDev.after });
      } catch (err) {
        res.status(err.status || 500).json({ ok: false, error: err.message || "device_update_failed" });
      }
    });
  }

  // ── License Keys ───────────────────────────────────────────────────────────
  router.get("/keys", readOnly, async (req, res) => {
    try {
      const keys = await store.listKeys({
        status: String(req.query.status || "").trim(),
        prefix: String(req.query.prefix || "").trim().slice(0, 16),
      });
      res.json({ ok: true, keys });
    } catch {
      res.status(500).json({ ok: false, error: "keys_list_failed" });
    }
  });

  router.post("/keys/batch", operator, async (req, res) => {
    try {
      const count = Number(req.body?.count);
      const planCode = String(req.body?.plan_code || "").trim();
      const maxDevices = Number(req.body?.max_devices || 1);
      const durationDays = req.body?.duration_days !== undefined && req.body?.duration_days !== null && req.body?.duration_days !== ""
        ? Number(req.body.duration_days)
        : null;
      const batchLabel = String(req.body?.batch_label || "").trim().slice(0, 80);
      const reason = parseReason(req.body);

      if (!Number.isInteger(count) || count < 1 || count > MAX_KEY_BATCH) {
        return res.status(400).json({ ok: false, error: "invalid_count", message: `Count must be 1..${MAX_KEY_BATCH}.` });
      }
      if (!planCode) return res.status(400).json({ ok: false, error: "plan_code_required" });
      const allPlans = await store.listPlans();
      const targetPlan = allPlans.find((p) => p.code === planCode);
      if (!targetPlan || !targetPlan.is_active) {
        return res.status(400).json({ ok: false, error: "plan_disabled", message: `Plan '${planCode}' is disabled.` });
      }
      if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 3) {
        return res.status(400).json({ ok: false, error: "invalid_max_devices" });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }

      const issuedPlaintext = [];
      const rows = [];
      for (let i = 0; i < count; i += 1) {
        const gen = generateLicenseKey();
        const keyHash = hashLicenseKey(gen.key, config.licenseKeyPepper);
        issuedPlaintext.push({ key: gen.key, key_prefix: gen.prefix });
        rows.push({
          key_hash: keyHash,
          key_prefix: gen.prefix,
          plan_code: planCode,
          duration_days: durationDays,
          max_devices: maxDevices,
          status: "unused",
          batch_label: batchLabel || null,
          created_by_admin_id: req.adminUser.id,
        });
      }

      const stored = await store.createLicenseKeys(rows);
      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "license_keys.generate_batch",
        target_type: "license_key_batch",
        target_id: batchLabel || stored[0]?.key_prefix || "batch",
        reason,
        after_state: { count, planCode, maxDevices, durationDays, batchLabel },
        ip_prefix: req.clientIpPrefix,
      });

      // Plaintext keys are returned ONCE here and never stored/retrievable later.
      res.status(201).json({ ok: true, keys: stored, issuedPlaintext });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "key_generation_failed" });
    }
  });

  router.post("/keys/:id/revoke", operator, async (req, res) => {
    try {
      const reason = parseReason(req.body);
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const revokeLinkedSub = Boolean(req.body?.revoke_subscription);
      const resKey = await store.revokeLicenseKey(req.params.id, { revokeLinkedSub });
      if (!resKey) return res.status(404).json({ ok: false, error: "key_not_found" });

      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "license_key.revoke",
        target_type: "license_key",
        target_id: req.params.id,
        reason,
        before_state: resKey.before,
        after_state: { ...resKey.after, revokeLinkedSub },
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, key: resKey.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "key_revoke_failed" });
    }
  });

  // ── Customers / Users: Grant Lifetime directly by email ───────────────────
  router.post("/customers/grant-by-email", operator, async (req, res) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const maxDevicesOverride = req.body?.max_devices !== undefined && req.body?.max_devices !== null && req.body?.max_devices !== ""
        ? Number(req.body.max_devices)
        : null;
      const reason = parseReason(req.body);
      if (!email || !email.includes("@")) {
        return res.status(400).json({ ok: false, error: "invalid_email" });
      }
      if (maxDevicesOverride !== null && (maxDevicesOverride < 1 || maxDevicesOverride > 3)) {
        return res.status(400).json({ ok: false, error: "invalid_max_devices" });
      }
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const customer = await store.upsertCustomerByEmail(email);
      const result = await store.grantPlan(customer.id, {
        planCode: "lifetime",
        maxDevicesOverride,
        source: "admin_grant",
      });
      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "customer.grant_lifetime_by_email",
        target_type: "customer",
        target_id: customer.id,
        reason,
        before_state: result.before,
        after_state: { email, subscription: result.after },
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, customer, subscription: result.after });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "grant_email_failed" });
    }
  });

  // ── Store Payments (NOWPayments & Manual Activation) ───────────────────────
  router.get("/payments", readOnly, async (_req, res) => {
    const diagnostics = {
      nowpaymentsApiKeyConfigured: Boolean(config.nowpaymentsApiKey),
      ipnSecretConfigured: Boolean(config.nowpaymentsIpnSecret),
      lifetimePriceUsd: Number(config.lifetimePriceUsd || 40),
      tableReady: true,
    };
    try {
      const payments = await store.listPaymentOrders({ limit: 150 });
      res.json({ ok: true, payments, diagnostics });
    } catch (err) {
      if (/payment_orders|schema cache|does not exist/i.test(err?.message || "")) {
        return res.json({
          ok: true,
          payments: [],
          diagnostics: { ...diagnostics, tableReady: false },
          warning: "Run supabase/migrations/002_lifetime_only_and_nowpayments.sql in Supabase SQL Editor to enable payment_orders.",
        });
      }
      res.status(500).json({ ok: false, error: "payments_list_failed" });
    }
  });

  router.post("/payments/:orderId/grant-lifetime", operator, async (req, res) => {
    try {
      const reason = parseReason(req.body);
      if (!reason) {
        return res.status(400).json({ ok: false, error: "reason_required", message: "Provide a reason (3-300 chars)." });
      }
      const resGrant = await store.markOrderPaidAndGrantLifetime(req.params.orderId, {
        rawStatus: "admin_approved",
        source: "admin_grant",
      });
      if (!resGrant) {
        return res.status(404).json({ ok: false, error: "order_not_found" });
      }
      await store.recordAuditLog({
        actor_admin_id: req.adminUser.id,
        actor_email: req.adminUser.email,
        actor_role: req.adminUser.role,
        action: "payment.grant_lifetime",
        target_type: "payment_order",
        target_id: req.params.orderId,
        reason,
        after_state: {
          order_id: req.params.orderId,
          customer_email: resGrant.order?.customer_email,
          already_granted: Boolean(resGrant.alreadyGranted),
        },
        ip_prefix: req.clientIpPrefix,
      });
      res.json({ ok: true, ...resGrant });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message || "payment_grant_failed" });
    }
  });

  // ── Login History & Audit Log ──────────────────────────────────────────────
  router.get("/logins", readOnly, async (req, res) => {
    try {
      const logins = await store.listLoginHistory({
        subjectType: String(req.query.subject_type || "").trim(),
        outcome: String(req.query.outcome || "").trim(),
      });
      res.json({ ok: true, logins });
    } catch {
      res.status(500).json({ ok: false, error: "logins_list_failed" });
    }
  });

  router.get("/audit-logs", readOnly, async (req, res) => {
    try {
      const logs = await store.listAuditLogs({
        action: String(req.query.action || "").trim(),
      });
      res.json({ ok: true, logs });
    } catch {
      res.status(500).json({ ok: false, error: "audit_logs_failed" });
    }
  });

  return router;
}

module.exports = { createAdminRouter };
