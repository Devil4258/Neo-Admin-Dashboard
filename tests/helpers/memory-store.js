"use strict";

const crypto = require("crypto");

function createMemoryStore() {
  const tokens = new Map();
  const adminUsers = new Map();
  const adminInvites = new Map();
  const plans = new Map([
    ["trial", { code: "trial", name: "Trial (7 Days)", billing_kind: "trial", duration_days: 7, max_devices: 1, offline_grace_hours: 24, features: { byok: true, cloud: false }, is_active: false }],
    ["monthly", { code: "monthly", name: "Monthly", billing_kind: "recurring", duration_days: 30, max_devices: 2, offline_grace_hours: 168, features: { byok: true, cloud: false }, is_active: false }],
    ["yearly", { code: "yearly", name: "Yearly", billing_kind: "recurring", duration_days: 365, max_devices: 3, offline_grace_hours: 168, features: { byok: true, cloud: false }, is_active: false }],
    ["lifetime", { code: "lifetime", name: "Lifetime License", billing_kind: "one_time", duration_days: null, max_devices: 3, offline_grace_hours: 336, features: { byok: true, cloud: false }, is_active: true }],
  ]);
  const customers = new Map();
  const subscriptions = new Map();
  const devices = new Map();
  const trialClaims = new Set();
  const licenseKeys = new Map();
  const paymentOrders = new Map();
  const loginHistory = [];
  const auditLogs = [];

  return {
    _seedToken(token, user) {
      tokens.set(token, user);
    },
    _seedAdmin(admin) {
      adminUsers.set(admin.id, admin);
    },
    _seedKeyRaw(row) {
      licenseKeys.set(row.id, row);
    },
    async verifyBearerToken(jwt) {
      return tokens.get(jwt) || null;
    },
    async resolveAdminForUser(authUser, { bootstrapEmail = "" } = {}) {
      if (adminUsers.has(authUser.id)) return adminUsers.get(authUser.id);
      const email = String(authUser.email || "").toLowerCase();
      if (!email || !authUser.emailVerified) return null;

      if (adminInvites.has(email)) {
        const inv = adminInvites.get(email);
        adminInvites.delete(email);
        const rec = {
          id: authUser.id,
          email,
          google_sub: authUser.googleSub,
          role: inv.role,
          is_active: true,
          mfa_required: true,
          last_login_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };
        adminUsers.set(rec.id, rec);
        return rec;
      }

      if (bootstrapEmail && email === bootstrapEmail.toLowerCase() && adminUsers.size === 0) {
        const boot = {
          id: authUser.id,
          email,
          google_sub: authUser.googleSub,
          role: "super_admin",
          is_active: true,
          mfa_required: true,
          last_login_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };
        adminUsers.set(boot.id, boot);
        return boot;
      }
      return null;
    },
    async touchAdminLogin(id) {
      const a = adminUsers.get(id);
      if (a) a.last_login_at = new Date().toISOString();
    },
    async recordLoginHistory(entry) {
      loginHistory.unshift({ id: loginHistory.length + 1, ...entry, created_at: new Date().toISOString() });
    },
    async recordAuditLog(entry) {
      auditLogs.unshift({ id: auditLogs.length + 1, ...entry, created_at: new Date().toISOString() });
    },
    async getOverview() {
      const activeSubs = [...subscriptions.values()].filter((s) => s.status === "active" || s.status === "trialing");
      const activeSubsByPlan = {};
      for (const s of activeSubs) activeSubsByPlan[s.plan_code] = (activeSubsByPlan[s.plan_code] || 0) + 1;
      return {
        totalCustomers: customers.size,
        suspendedCustomers: [...customers.values()].filter((c) => c.status !== "active").length,
        activeSubscriptions: activeSubs.length,
        activeSubsByPlan,
        activeDevices: [...devices.values()].filter((d) => d.status === "active").length,
        blockedDevices: [...devices.values()].filter((d) => d.status === "blocked").length,
        unusedKeys: [...licenseKeys.values()].filter((k) => k.status === "unused").length,
        redeemedKeys: [...licenseKeys.values()].filter((k) => k.status === "redeemed").length,
        recentLogins: loginHistory.slice(0, 8),
      };
    },
    async listTeam() {
      return { admins: [...adminUsers.values()], invites: [...adminInvites.values()] };
    },
    async inviteAdmin({ email, role, invitedByAdmin }) {
      const clean = email.toLowerCase();
      for (const a of adminUsers.values()) {
        if (a.email === clean) throw Object.assign(new Error("Admin user already exists."), { status: 409 });
      }
      const inv = { email: clean, role, invited_by: invitedByAdmin.id, created_at: new Date().toISOString() };
      adminInvites.set(clean, inv);
      return inv;
    },
    async updateAdmin(targetId, patch) {
      const target = adminUsers.get(targetId);
      if (!target) return null;
      if (
        target.role === "super_admin" &&
        target.is_active &&
        ((patch.role && patch.role !== "super_admin") || patch.is_active === false)
      ) {
        const activeSupers = [...adminUsers.values()].filter((a) => a.role === "super_admin" && a.is_active);
        if (activeSupers.length <= 1) {
          throw Object.assign(new Error("Cannot remove or demote the last active super_admin."), { status: 409 });
        }
      }
      const before = { ...target };
      const after = {
        ...target,
        ...(patch.role ? { role: patch.role } : {}),
        ...(typeof patch.is_active === "boolean" ? { is_active: patch.is_active } : {}),
      };
      adminUsers.set(targetId, after);
      return { before, after };
    },
    async listCustomers({ search = "", status = "" } = {}) {
      return [...customers.values()]
        .filter((c) => (!status || c.status === status) && (!search || c.email.includes(search.toLowerCase())))
        .map((c) => {
          const userSubs = [...subscriptions.values()].filter((s) => s.customer_id === c.id);
          const currentSubscription = userSubs.find((s) => s.status === "active" || s.status === "trialing") || userSubs[0] || null;
          const activeDeviceCount = [...devices.values()].filter((d) => d.customer_id === c.id && d.status === "active").length;
          return { ...c, currentSubscription, activeDeviceCount };
        });
    },
    async getCustomerDetail(id) {
      const c = customers.get(id);
      if (!c) return null;
      return {
        customer: c,
        subscriptions: [...subscriptions.values()].filter((s) => s.customer_id === id),
        devices: [...devices.values()].filter((d) => d.customer_id === id),
        logins: loginHistory.filter((l) => l.subject_id === id),
      };
    },
    async setCustomerStatus(id, status) {
      const before = customers.get(id);
      if (!before) return null;
      const after = { ...before, status, entitlement_version: before.entitlement_version + 1 };
      customers.set(id, after);
      return { before, after };
    },
    async grantPlan(customerId, { planCode, durationDays = null, maxDevicesOverride = null, source = "admin_grant", externalSubId = null }) {
      const customer = customers.get(customerId);
      if (!customer) throw Object.assign(new Error("Customer not found."), { status: 404 });
      const plan = plans.get(planCode);
      if (!plan) throw Object.assign(new Error("Unknown plan."), { status: 400 });
      const before = [];
      for (const s of subscriptions.values()) {
        if (s.customer_id === customerId && (s.status === "trialing" || s.status === "active")) {
          before.push({ ...s });
          s.status = "revoked";
          s.revoked_at = new Date().toISOString();
        }
      }
      const days = durationDays !== null ? Number(durationDays) : plan.duration_days;
      const sub = {
        id: crypto.randomUUID(),
        customer_id: customerId,
        plan_code: plan.code,
        plans: plan,
        status: plan.billing_kind === "trial" ? "trialing" : "active",
        source,
        external_sub_id: externalSubId || null,
        max_devices_override: maxDevicesOverride,
        starts_at: new Date().toISOString(),
        current_period_end: days ? new Date(Date.now() + days * 86_400_000).toISOString() : null,
      };
      subscriptions.set(sub.id, sub);
      customer.entitlement_version += 1;
      return { before, after: sub };
    },
    async listPlans() {
      return [...plans.values()];
    },
    async upsertPlan(code, patch) {
      const before = plans.get(code) || null;
      const after = {
        code,
        name: patch.name ?? before?.name ?? code,
        billing_kind: patch.billing_kind ?? before?.billing_kind ?? "one_time",
        duration_days: patch.duration_days !== undefined ? patch.duration_days : (before?.duration_days ?? null),
        max_devices: Number(patch.max_devices ?? before?.max_devices ?? 1),
        offline_grace_hours: Number(patch.offline_grace_hours ?? before?.offline_grace_hours ?? 168),
        features: patch.features ?? before?.features ?? { byok: true, cloud: false },
        is_active: typeof patch.is_active === "boolean" ? patch.is_active : (before?.is_active ?? true),
      };
      plans.set(code, after);
      return { before, after };
    },
    async listDevices({ status = "" } = {}) {
      return [...devices.values()]
        .filter((d) => !status || d.status === status)
        .map((d) => ({ ...d, customers: customers.get(d.customer_id) || null }));
    },
    async updateDeviceStatus(deviceId, nextStatus) {
      const before = devices.get(deviceId);
      if (!before) return null;
      const after = { ...before, status: nextStatus, revoked_at: nextStatus === "active" ? null : new Date().toISOString() };
      devices.set(deviceId, after);
      const cust = customers.get(before.customer_id);
      if (cust) cust.entitlement_version += 1;
      return { before: { ...before }, after };
    },
    async listKeys({ status = "", prefix = "" } = {}) {
      return [...licenseKeys.values()]
        .filter((k) => (!status || k.status === status) && (!prefix || k.key_prefix.includes(prefix.toUpperCase())))
        .map(({ key_hash: _drop, ...safe }) => safe);
    },
    async createLicenseKeys(rows) {
      const out = [];
      for (const r of rows) {
        const rec = { id: crypto.randomUUID(), ...r, created_at: new Date().toISOString() };
        licenseKeys.set(rec.id, rec);
        const { key_hash: _drop, ...safe } = rec;
        out.push(safe);
      }
      return out;
    },
    async revokeLicenseKey(id, { revokeLinkedSub = false } = {}) {
      const k = licenseKeys.get(id);
      if (!k) return null;
      const before = { id: k.id, key_prefix: k.key_prefix, status: k.status };
      k.status = "revoked";
      if (revokeLinkedSub && k.redeemed_by_customer_id) {
        for (const s of subscriptions.values()) {
          if (s.customer_id === k.redeemed_by_customer_id && s.source === "license_key" && s.status === "active") {
            s.status = "revoked";
          }
        }
        const cust = customers.get(k.redeemed_by_customer_id);
        if (cust) cust.entitlement_version += 1;
      }
      return { before, after: { id: k.id, key_prefix: k.key_prefix, status: k.status } };
    },
    async listLoginHistory({ subjectType = "", outcome = "" } = {}) {
      return loginHistory.filter((l) => (!subjectType || l.subject_type === subjectType) && (!outcome || l.outcome === outcome));
    },
    async listAuditLogs({ action = "" } = {}) {
      return auditLogs.filter((l) => !action || l.action === action);
    },
    async upsertCustomerFromAuth(authUser) {
      const cleanEmail = String(authUser.email || "").trim().toLowerCase();
      for (const c of customers.values()) {
        if (c.external_auth_sub === authUser.googleSub) return c;
      }
      if (cleanEmail && authUser.emailVerified) {
        for (const c of customers.values()) {
          if (c.external_auth_sub === `email:${cleanEmail}`) {
            c.external_auth_sub = authUser.googleSub;
            c.display_name = authUser.displayName || c.display_name || "";
            return c;
          }
        }
      }
      const c = {
        id: crypto.randomUUID(),
        external_auth_sub: authUser.googleSub,
        email: cleanEmail || authUser.email,
        display_name: authUser.displayName || "",
        status: "active",
        entitlement_version: 1,
        trial_used_at: null,
        created_at: new Date().toISOString(),
      };
      customers.set(c.id, c);
      return c;
    },
    async upsertCustomerByEmail(email) {
      const cleanEmail = String(email || "").trim().toLowerCase();
      const matches = [...customers.values()].filter((c) => String(c.email || "").toLowerCase() === cleanEmail);
      if (matches.length) {
        return matches.find((c) => !String(c.external_auth_sub || "").startsWith("email:")) || matches[0];
      }
      const c = {
        id: crypto.randomUUID(),
        external_auth_sub: `email:${cleanEmail}`,
        email: cleanEmail,
        display_name: "",
        status: "active",
        entitlement_version: 1,
        trial_used_at: null,
        created_at: new Date().toISOString(),
      };
      customers.set(c.id, c);
      return c;
    },
    async getActiveEntitlement(customerId) {
      const now = Date.now();
      for (const s of subscriptions.values()) {
        if (s.customer_id !== customerId) continue;
        if (s.status !== "trialing" && s.status !== "active") continue;
        if (s.current_period_end && new Date(s.current_period_end).getTime() <= now) {
          s.status = "expired";
          continue;
        }
        return { ...s, plans: plans.get(s.plan_code) };
      }
      return null;
    },
    async startTrial({ customer, deviceHash }) {
      if (customer.trial_used_at) return { ok: false, error: "trial_already_used", status: 409 };
      if (trialClaims.has(deviceHash)) return { ok: false, error: "device_trial_used", status: 409 };
      trialClaims.add(deviceHash);
      customer.trial_used_at = new Date().toISOString();
      const { after } = await this.grantPlan(customer.id, { planCode: "trial", source: "trial" });
      return { ok: true, subscription: after };
    },
    async redeemLicenseKey({ customer, keyHash }) {
      const keyRow = [...licenseKeys.values()].find((k) => k.key_hash === keyHash);
      if (!keyRow) return { ok: false, error: "invalid_key", status: 404 };
      if (keyRow.status !== "unused") return { ok: false, error: `key_${keyRow.status}`, status: 409 };
      keyRow.status = "redeemed";
      keyRow.redeemed_by_customer_id = customer.id;
      keyRow.redeemed_at = new Date().toISOString();
      const { after } = await this.grantPlan(customer.id, {
        planCode: keyRow.plan_code,
        durationDays: keyRow.duration_days,
        maxDevicesOverride: keyRow.max_devices,
        source: "license_key",
      });
      return { ok: true, subscription: after, keyPrefix: keyRow.key_prefix };
    },
    async activateDevice({ customer, subscription, deviceHash, label, platform, appVersion }) {
      const maxDevices = Math.min(3, Math.max(1, Number(subscription.max_devices_override || subscription.plans?.max_devices || 1)));
      const existing = [...devices.values()].find((d) => d.customer_id === customer.id && d.device_hash === deviceHash);
      const activeCount = () => [...devices.values()].filter((d) => d.customer_id === customer.id && d.status === "active").length;

      if (existing) {
        if (existing.status === "blocked") return { ok: false, error: "device_blocked", status: 403 };
        if (existing.status === "revoked" && activeCount() >= maxDevices) {
          return { ok: false, error: "device_limit_reached", status: 409, maxDevices };
        }
        existing.status = "active";
        existing.revoked_at = null;
        existing.last_seen_at = new Date().toISOString();
        return { ok: true, device: existing, maxDevices };
      }
      if (activeCount() >= maxDevices) {
        return { ok: false, error: "device_limit_reached", status: 409, maxDevices };
      }
      const dev = {
        id: crypto.randomUUID(),
        customer_id: customer.id,
        device_hash: deviceHash,
        label: label || "Desktop",
        platform: platform || "win32",
        app_version: appVersion || "1.0.0",
        status: "active",
        first_seen_at: new Date().toISOString(),
        last_seen_at: new Date().toISOString(),
      };
      devices.set(dev.id, dev);
      return { ok: true, device: dev, maxDevices };
    },
    async deactivateDevice({ customerId, deviceHash }) {
      const existing = [...devices.values()].find((d) => d.customer_id === customerId && d.device_hash === deviceHash && d.status === "active");
      if (!existing) return { ok: false, error: "device_not_active", status: 404 };
      existing.status = "revoked";
      existing.revoked_at = new Date().toISOString();
      return { ok: true, device: existing };
    },
    async findCustomerDevice(customerId, deviceHash) {
      return [...devices.values()].find((d) => d.customer_id === customerId && d.device_hash === deviceHash) || null;
    },
    async createPaymentOrder({ orderId, customerEmail, customerId = null, planCode = "lifetime", amountUsd, provider = "nowpayments" }) {
      const rec = {
        id: crypto.randomUUID(),
        order_id: orderId,
        customer_email: String(customerEmail || "").trim().toLowerCase(),
        customer_id: customerId,
        plan_code: planCode,
        amount_usd: Number(amountUsd),
        pay_currency: null,
        provider,
        provider_invoice_id: null,
        provider_payment_id: null,
        invoice_url: null,
        status: "pending",
        raw_status: null,
        license_granted_at: null,
        paid_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      paymentOrders.set(orderId, rec);
      return rec;
    },
    async getPaymentOrderByOrderId(orderId) {
      return paymentOrders.get(String(orderId || "").trim()) || null;
    },
    async updatePaymentOrder(orderId, patch) {
      const rec = paymentOrders.get(orderId);
      if (!rec) return null;
      const next = { ...rec, ...patch, updated_at: new Date().toISOString() };
      paymentOrders.set(orderId, next);
      return next;
    },
    async listPaymentOrders({ limit = 100 } = {}) {
      return [...paymentOrders.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
    },
    async isPaymentOrdersReady() {
      return true;
    },
    async markOrderPaidAndGrantLifetime(orderId, { payCurrency = null, providerPaymentId = null, rawStatus = "finished", source = "gateway" } = {}) {
      const order = paymentOrders.get(orderId);
      if (!order) return null;
      if (order.license_granted_at) {
        return { alreadyGranted: true, order, subscription: null, customer: null };
      }
      const customer = await this.upsertCustomerByEmail(order.customer_email);
      const { after: subscription } = await this.grantPlan(customer.id, {
        planCode: order.plan_code || "lifetime",
        source,
        externalSubId: `${order.provider || "gateway"}:${order.order_id}`,
      });
      const now = new Date().toISOString();
      const updatedOrder = await this.updatePaymentOrder(orderId, {
        customer_id: customer.id,
        status: "finished",
        raw_status: rawStatus || "finished",
        pay_currency: payCurrency || order.pay_currency,
        provider_payment_id: providerPaymentId || order.provider_payment_id,
        paid_at: order.paid_at || now,
        license_granted_at: now,
      });
      return { alreadyGranted: false, order: updatedOrder, subscription, customer };
    },
  };
}

module.exports = { createMemoryStore };
