"use strict";

const { createClient } = require("@supabase/supabase-js");
const { maskEmail } = require("../crypto-license");

function decodeJwtClaims(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Server-only Supabase data store holding SUPABASE_SERVICE_ROLE_KEY.
 * Never exposed to the browser bundle.
 */
function createSupabaseStore({ supabaseUrl, serviceRoleKey }) {
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required on the server.");
  }

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  async function verifyBearerToken(jwt) {
    const { data, error } = await db.auth.getUser(jwt);
    if (error || !data?.user) {
      if (error?.message) {
        console.warn(`[auth] verifyBearerToken rejected: ${error.message}`);
      }
      return null;
    }
    const user = data.user;
    const claims = decodeJwtClaims(jwt) || {};
    const googleIdentity = (user.identities || []).find((i) => i.provider === "google");
    const googleSub = String(
      googleIdentity?.id ||
        user.user_metadata?.provider_id ||
        user.user_metadata?.sub ||
        user.id,
    );
    return {
      id: user.id,
      email: String(user.email || "").toLowerCase(),
      emailVerified: Boolean(user.email_confirmed_at || user.user_metadata?.email_verified),
      displayName: String(user.user_metadata?.full_name || user.user_metadata?.name || ""),
      googleSub,
      aal: String(claims.aal || "aal1"),
    };
  }

  async function resolveAdminForUser(authUser, { bootstrapEmail = "" } = {}) {
    const { data: existing } = await db
      .from("admin_users")
      .select("*")
      .eq("id", authUser.id)
      .maybeSingle();
    if (existing) return existing;

    const cleanEmail = String(authUser.email || "").toLowerCase();
    if (!cleanEmail || !authUser.emailVerified) return null;

    // 1. Promote invited admin email if present in admin_invites
    const { data: invite } = await db
      .from("admin_invites")
      .select("*")
      .eq("email", cleanEmail)
      .maybeSingle();

    if (invite) {
      const { data: created, error } = await db
        .from("admin_users")
        .insert({
          id: authUser.id,
          email: cleanEmail,
          google_sub: authUser.googleSub,
          role: invite.role,
          is_active: true,
          mfa_required: true,
          created_by: invite.invited_by || null,
          last_login_at: new Date().toISOString(),
        })
        .select("*")
        .single();
      if (!error && created) {
        await db.from("admin_invites").delete().eq("email", cleanEmail);
        return created;
      }
    }

    // 2. One-time bootstrap ONLY when admin_users table is completely empty
    if (bootstrapEmail && cleanEmail === bootstrapEmail.toLowerCase()) {
      const { count } = await db
        .from("admin_users")
        .select("id", { count: "exact", head: true });
      if (count === 0) {
        const { data: boot } = await db
          .from("admin_users")
          .insert({
            id: authUser.id,
            email: cleanEmail,
            google_sub: authUser.googleSub,
            role: "super_admin",
            is_active: true,
            mfa_required: true,
            last_login_at: new Date().toISOString(),
          })
          .select("*")
          .single();
        return boot || null;
      }
    }

    return null;
  }

  async function touchAdminLogin(adminId) {
    await db
      .from("admin_users")
      .update({ last_login_at: new Date().toISOString() })
      .eq("id", adminId);
  }

  async function recordLoginHistory(entry) {
    await db.from("login_history").insert({
      subject_type: entry.subject_type,
      subject_id: entry.subject_id || null,
      email_masked: entry.email_masked || null,
      ip_prefix: entry.ip_prefix || null,
      country_code: entry.country_code || null,
      mfa_aal: entry.mfa_aal || "aal1",
      outcome: entry.outcome,
      failure_reason: entry.failure_reason || null,
    });
  }

  async function recordAuditLog(entry) {
    const { error } = await db.from("audit_logs").insert({
      actor_admin_id: entry.actor_admin_id || null,
      actor_email: entry.actor_email,
      actor_role: entry.actor_role,
      action: entry.action,
      target_type: entry.target_type,
      target_id: String(entry.target_id),
      reason: entry.reason,
      before_state: entry.before_state ?? null,
      after_state: entry.after_state ?? null,
      ip_prefix: entry.ip_prefix || null,
    });
    if (error) throw new Error(error.message);
  }

  async function getOverview() {
    const [custRes, subRes, devRes, keyRes, logRes] = await Promise.all([
      db.from("customers").select("id, status", { count: "exact" }),
      db.from("subscriptions").select("plan_code, status"),
      db.from("devices").select("status"),
      db.from("license_keys").select("status"),
      db.from("login_history").select("*").order("created_at", { ascending: false }).limit(8),
    ]);

    const customers = custRes.data || [];
    const subs = subRes.data || [];
    const devs = devRes.data || [];
    const keys = keyRes.data || [];

    const activeSubsByPlan = {};
    for (const s of subs) {
      if (s.status === "active" || s.status === "trialing") {
        activeSubsByPlan[s.plan_code] = (activeSubsByPlan[s.plan_code] || 0) + 1;
      }
    }

    return {
      totalCustomers: custRes.count ?? customers.length,
      suspendedCustomers: customers.filter((c) => c.status !== "active").length,
      activeSubscriptions: subs.filter((s) => s.status === "active" || s.status === "trialing").length,
      activeSubsByPlan,
      activeDevices: devs.filter((d) => d.status === "active").length,
      blockedDevices: devs.filter((d) => d.status === "blocked").length,
      unusedKeys: keys.filter((k) => k.status === "unused").length,
      redeemedKeys: keys.filter((k) => k.status === "redeemed").length,
      recentLogins: logRes.data || [],
    };
  }

  async function listTeam() {
    const [{ data: admins }, { data: invites }] = await Promise.all([
      db.from("admin_users").select("id, email, role, is_active, mfa_required, last_login_at, created_at").order("created_at"),
      db.from("admin_invites").select("email, role, created_at").order("created_at"),
    ]);
    return { admins: admins || [], invites: invites || [] };
  }

  async function inviteAdmin({ email, role, invitedByAdmin }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const { data: existing } = await db.from("admin_users").select("*").eq("email", cleanEmail).maybeSingle();
    if (existing) throw Object.assign(new Error("Admin user already exists."), { status: 409 });

    const { data, error } = await db
      .from("admin_invites")
      .upsert({ email: cleanEmail, role, invited_by: invitedByAdmin.id })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  async function updateAdmin(targetId, patch) {
    const { data: target } = await db.from("admin_users").select("*").eq("id", targetId).maybeSingle();
    if (!target) return null;

    if (
      target.role === "super_admin" &&
      target.is_active &&
      ((patch.role && patch.role !== "super_admin") || patch.is_active === false)
    ) {
      const { count } = await db
        .from("admin_users")
        .select("id", { count: "exact", head: true })
        .eq("role", "super_admin")
        .eq("is_active", true);
      if ((count || 0) <= 1) {
        throw Object.assign(new Error("Cannot remove or demote the last active super_admin."), { status: 409 });
      }
    }

    const { data: updated, error } = await db
      .from("admin_users")
      .update({
        ...(patch.role ? { role: patch.role } : {}),
        ...(typeof patch.is_active === "boolean" ? { is_active: patch.is_active } : {}),
      })
      .eq("id", targetId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return { before: target, after: updated };
  }

  async function listCustomers({ search = "", status = "", limit = 50 } = {}) {
    let q = db.from("customers").select("*").order("created_at", { ascending: false }).limit(limit);
    if (status) q = q.eq("status", status);
    if (search) q = q.ilike("email", `%${search}%`);
    const { data: customers } = await q;
    const list = customers || [];
    if (!list.length) return [];

    const ids = list.map((c) => c.id);
    const [{ data: subs }, { data: devs }] = await Promise.all([
      db.from("subscriptions").select("*").in("customer_id", ids).order("created_at", { ascending: false }),
      db.from("devices").select("id, customer_id, status").in("customer_id", ids),
    ]);

    return list.map((c) => {
      const userSubs = (subs || []).filter((s) => s.customer_id === c.id);
      const currentSub = userSubs.find((s) => s.status === "active" || s.status === "trialing") || userSubs[0] || null;
      const activeDeviceCount = (devs || []).filter((d) => d.customer_id === c.id && d.status === "active").length;
      return { ...c, currentSubscription: currentSub, activeDeviceCount };
    });
  }

  async function getCustomerDetail(id) {
    const { data: customer } = await db.from("customers").select("*").eq("id", id).maybeSingle();
    if (!customer) return null;
    const [{ data: subscriptions }, { data: devices }, { data: logins }] = await Promise.all([
      db.from("subscriptions").select("*").eq("customer_id", id).order("created_at", { ascending: false }),
      db.from("devices").select("*").eq("customer_id", id).order("last_seen_at", { ascending: false }),
      db.from("login_history").select("*").eq("subject_id", id).order("created_at", { ascending: false }).limit(25),
    ]);
    return { customer, subscriptions: subscriptions || [], devices: devices || [], logins: logins || [] };
  }

  async function setCustomerStatus(id, status) {
    const { data: before } = await db.from("customers").select("*").eq("id", id).maybeSingle();
    if (!before) return null;
    const { data: after, error } = await db
      .from("customers")
      .update({ status, entitlement_version: Number(before.entitlement_version || 1) + 1 })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return { before, after };
  }

  async function grantPlan(customerId, { planCode, durationDays = null, maxDevicesOverride = null, source = "admin_grant", externalSubId = null }) {
    const { data: customer } = await db.from("customers").select("*").eq("id", customerId).maybeSingle();
    if (!customer) throw Object.assign(new Error("Customer not found."), { status: 404 });
    const { data: plan } = await db.from("plans").select("*").eq("code", planCode).maybeSingle();
    if (!plan) throw Object.assign(new Error("Unknown plan."), { status: 400 });

    const { data: existingActive } = await db
      .from("subscriptions")
      .select("*")
      .eq("customer_id", customerId)
      .in("status", ["trialing", "active", "past_due"]);

    if (existingActive?.length) {
      await db
        .from("subscriptions")
        .update({ status: "revoked", revoked_at: new Date().toISOString(), revoke_reason: "replaced_by_new_plan" })
        .eq("customer_id", customerId)
        .in("status", ["trialing", "active", "past_due"]);
    }

    const days = durationDays !== null ? Number(durationDays) : plan.duration_days;
    const periodEnd =
      days && Number.isFinite(days)
        ? new Date(Date.now() + days * 86_400_000).toISOString()
        : null;

    const { data: sub, error } = await db
      .from("subscriptions")
      .insert({
        customer_id: customerId,
        plan_code: plan.code,
        status: plan.billing_kind === "trial" ? "trialing" : "active",
        source,
        external_sub_id: externalSubId || null,
        max_devices_override: maxDevicesOverride,
        starts_at: new Date().toISOString(),
        current_period_end: periodEnd,
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);

    await db
      .from("customers")
      .update({ entitlement_version: Number(customer.entitlement_version || 1) + 1 })
      .eq("id", customerId);

    return { before: existingActive || [], after: sub };
  }

  async function listPlans() {
    const { data } = await db.from("plans").select("*").order("max_devices", { ascending: true });
    return data || [];
  }

  async function upsertPlan(code, patch) {
    const { data: before } = await db.from("plans").select("*").eq("code", code).maybeSingle();
    const row = {
      code,
      name: patch.name ?? before?.name ?? code,
      billing_kind: patch.billing_kind ?? before?.billing_kind ?? "one_time",
      duration_days: patch.duration_days !== undefined ? patch.duration_days : (before?.duration_days ?? null),
      max_devices: Number(patch.max_devices ?? before?.max_devices ?? 1),
      offline_grace_hours: Number(patch.offline_grace_hours ?? before?.offline_grace_hours ?? 168),
      features: patch.features ?? before?.features ?? { byok: true, cloud: false },
      is_active: typeof patch.is_active === "boolean" ? patch.is_active : (before?.is_active ?? true),
    };
    const { data: after, error } = await db.from("plans").upsert(row).select("*").single();
    if (error) throw new Error(error.message);
    return { before, after };
  }

  async function listDevices({ status = "", search = "", limit = 100 } = {}) {
    let q = db.from("devices").select("*, customers(email, status)").order("last_seen_at", { ascending: false }).limit(limit);
    if (status) q = q.eq("status", status);
    if (search) q = q.ilike("device_hash", `%${search}%`);
    const { data } = await q;
    return data || [];
  }

  async function updateDeviceStatus(deviceId, nextStatus) {
    const { data: before } = await db.from("devices").select("*").eq("id", deviceId).maybeSingle();
    if (!before) return null;
    const { data: after, error } = await db
      .from("devices")
      .update({
        status: nextStatus,
        revoked_at: nextStatus === "active" ? null : new Date().toISOString(),
      })
      .eq("id", deviceId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);

    const { data: cust } = await db.from("customers").select("entitlement_version").eq("id", before.customer_id).maybeSingle();
    if (cust) {
      await db
        .from("customers")
        .update({ entitlement_version: Number(cust.entitlement_version || 1) + 1 })
        .eq("id", before.customer_id);
    }
    return { before, after };
  }

  async function listKeys({ status = "", prefix = "", limit = 100 } = {}) {
    let q = db
      .from("license_keys")
      .select("id, key_prefix, plan_code, duration_days, max_devices, status, redeem_by, redeemed_by_customer_id, redeemed_at, batch_label, created_by_admin_id, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (status) q = q.eq("status", status);
    if (prefix) q = q.ilike("key_prefix", `%${prefix.toUpperCase()}%`);
    const { data } = await q;
    return data || [];
  }

  async function createLicenseKeys(rows) {
    const { data, error } = await db
      .from("license_keys")
      .insert(rows)
      .select("id, key_prefix, plan_code, duration_days, max_devices, status, redeem_by, batch_label, created_at");
    if (error) throw new Error(error.message);
    return data || [];
  }

  async function revokeLicenseKey(id, { revokeLinkedSub = false } = {}) {
    const { data: before } = await db.from("license_keys").select("*").eq("id", id).maybeSingle();
    if (!before) return null;
    const { data: after, error } = await db
      .from("license_keys")
      .update({ status: "revoked" })
      .eq("id", id)
      .select("id, key_prefix, plan_code, status, redeemed_by_customer_id")
      .single();
    if (error) throw new Error(error.message);

    if (revokeLinkedSub && before.redeemed_by_customer_id) {
      await db
        .from("subscriptions")
        .update({ status: "revoked", revoked_at: new Date().toISOString(), revoke_reason: "license_key_revoked" })
        .eq("customer_id", before.redeemed_by_customer_id)
        .eq("source", "license_key")
        .in("status", ["trialing", "active"]);
      const { data: cust } = await db.from("customers").select("entitlement_version").eq("id", before.redeemed_by_customer_id).maybeSingle();
      if (cust) {
        await db
          .from("customers")
          .update({ entitlement_version: Number(cust.entitlement_version || 1) + 1 })
          .eq("id", before.redeemed_by_customer_id);
      }
    }
    return { before: { id: before.id, key_prefix: before.key_prefix, status: before.status }, after };
  }

  async function listLoginHistory({ limit = 100, subjectType = "", outcome = "" } = {}) {
    let q = db.from("login_history").select("*").order("created_at", { ascending: false }).limit(limit);
    if (subjectType) q = q.eq("subject_type", subjectType);
    if (outcome) q = q.eq("outcome", outcome);
    const { data } = await q;
    return data || [];
  }

  async function listAuditLogs({ limit = 100, action = "" } = {}) {
    let q = db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(limit);
    if (action) q = q.eq("action", action);
    const { data } = await q;
    return data || [];
  }

  // ── Desktop Activation Helpers ────────────────────────────────────────────
  async function mergePlaceholderCustomer(targetCustomer, cleanEmail) {
    if (!targetCustomer || !cleanEmail) return targetCustomer;
    const { data: placeholders } = await db
      .from("customers")
      .select("*")
      .ilike("email", cleanEmail)
      .neq("id", targetCustomer.id);
    for (const ph of placeholders || []) {
      if (!String(ph.external_auth_sub || "").startsWith("email:")) continue;
      await db.from("subscriptions").update({ customer_id: targetCustomer.id }).eq("customer_id", ph.id);
      await db.from("payment_orders").update({ customer_id: targetCustomer.id }).eq("customer_id", ph.id);
      await db.from("devices").update({ customer_id: targetCustomer.id }).eq("customer_id", ph.id);
      await db.from("customers").delete().eq("id", ph.id);
    }
    return targetCustomer;
  }

  async function upsertCustomerFromAuth(authUser) {
    const cleanEmail = String(authUser.email || "").trim().toLowerCase();
    const { data: existing } = await db
      .from("customers")
      .select("*")
      .eq("external_auth_sub", authUser.googleSub)
      .maybeSingle();
    if (existing) {
      let current = existing;
      if (cleanEmail && existing.email !== cleanEmail) {
        const { data: updated } = await db
          .from("customers")
          .update({ email: cleanEmail, display_name: authUser.displayName || existing.display_name })
          .eq("id", existing.id)
          .select("*")
          .single();
        current = updated || existing;
      }
      if (cleanEmail && authUser.emailVerified) {
        await mergePlaceholderCustomer(current, cleanEmail).catch(() => {});
      }
      return current;
    }

    // Link pre-purchase email customer (created by payment gateway before app sign-in)
    if (cleanEmail && authUser.emailVerified) {
      const { data: pending } = await db
        .from("customers")
        .select("*")
        .ilike("email", cleanEmail)
        .eq("external_auth_sub", `email:${cleanEmail}`)
        .maybeSingle();
      if (pending) {
        const { data: linked } = await db
          .from("customers")
          .update({
            external_auth_sub: authUser.googleSub,
            email: cleanEmail,
            display_name: authUser.displayName || pending.display_name || "",
          })
          .eq("id", pending.id)
          .select("*")
          .single();
        if (linked) return linked;
      }
    }

    const { data: created, error } = await db
      .from("customers")
      .insert({
        external_auth_sub: authUser.googleSub,
        email: cleanEmail || authUser.email,
        display_name: authUser.displayName || "",
        status: "active",
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return created;
  }

  async function upsertCustomerByEmail(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      throw Object.assign(new Error("Valid customer email required."), { status: 400 });
    }
    const { data: matches } = await db
      .from("customers")
      .select("*")
      .ilike("email", cleanEmail)
      .order("created_at", { ascending: true });
    if (matches?.length) {
      return matches.find((c) => !String(c.external_auth_sub || "").startsWith("email:")) || matches[0];
    }
    const { data: created, error } = await db
      .from("customers")
      .insert({
        external_auth_sub: `email:${cleanEmail}`,
        email: cleanEmail,
        display_name: "",
        status: "active",
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return created;
  }

  async function getActiveEntitlement(customerId) {
    const { data: subs } = await db
      .from("subscriptions")
      .select("*, plans(*)")
      .eq("customer_id", customerId)
      .in("status", ["trialing", "active"])
      .order("created_at", { ascending: false });
    const now = Date.now();
    for (const s of subs || []) {
      if (s.current_period_end && new Date(s.current_period_end).getTime() <= now) {
        await db.from("subscriptions").update({ status: "expired" }).eq("id", s.id);
        continue;
      }
      return s;
    }
    return null;
  }

  async function startTrial({ customer, deviceHash }) {
    if (customer.trial_used_at) {
      return { ok: false, error: "trial_already_used", status: 409 };
    }
    const { data: claimedDevice } = await db
      .from("trial_claims")
      .select("device_hash")
      .eq("device_hash", deviceHash)
      .maybeSingle();
    if (claimedDevice) {
      return { ok: false, error: "device_trial_used", status: 409 };
    }
    const { error: tcErr } = await db.from("trial_claims").insert({ device_hash: deviceHash });
    if (tcErr) return { ok: false, error: "device_trial_used", status: 409 };

    await db.from("customers").update({ trial_used_at: new Date().toISOString() }).eq("id", customer.id);
    const { after: sub } = await grantPlan(customer.id, { planCode: "trial", source: "trial" });
    return { ok: true, subscription: sub };
  }

  async function redeemLicenseKey({ customer, keyHash }) {
    const { data: keyRow } = await db.from("license_keys").select("*").eq("key_hash", keyHash).maybeSingle();
    if (!keyRow) return { ok: false, error: "invalid_key", status: 404 };
    if (keyRow.status !== "unused") return { ok: false, error: `key_${keyRow.status}`, status: 409 };
    if (keyRow.redeem_by && new Date(keyRow.redeem_by).getTime() <= Date.now()) {
      await db.from("license_keys").update({ status: "expired" }).eq("id", keyRow.id);
      return { ok: false, error: "key_expired", status: 409 };
    }

    const { data: claimed } = await db
      .from("license_keys")
      .update({
        status: "redeemed",
        redeemed_by_customer_id: customer.id,
        redeemed_at: new Date().toISOString(),
      })
      .eq("id", keyRow.id)
      .eq("status", "unused")
      .select("*")
      .maybeSingle();
    if (!claimed) return { ok: false, error: "key_already_redeemed", status: 409 };

    const { after: sub } = await grantPlan(customer.id, {
      planCode: claimed.plan_code,
      durationDays: claimed.duration_days,
      maxDevicesOverride: claimed.max_devices,
      source: "license_key",
    });
    return { ok: true, subscription: sub, keyPrefix: claimed.key_prefix };
  }

  async function activateDevice({ customer, subscription, deviceHash, label, platform, appVersion }) {
    const maxDevices = Math.min(3, Math.max(1, Number(subscription.max_devices_override || subscription.plans?.max_devices || 1)));
    const { data: existing } = await db
      .from("devices")
      .select("*")
      .eq("customer_id", customer.id)
      .eq("device_hash", deviceHash)
      .maybeSingle();

    if (existing) {
      if (existing.status === "blocked") {
        return { ok: false, error: "device_blocked", status: 403 };
      }
      if (existing.status === "revoked") {
        const { count } = await db
          .from("devices")
          .select("id", { count: "exact", head: true })
          .eq("customer_id", customer.id)
          .eq("status", "active");
        if ((count || 0) >= maxDevices) {
          return { ok: false, error: "device_limit_reached", status: 409, maxDevices };
        }
      }
      const { data: updated } = await db
        .from("devices")
        .update({
          status: "active",
          revoked_at: null,
          label: label || existing.label,
          platform: platform || existing.platform,
          app_version: appVersion || existing.app_version,
          last_seen_at: new Date().toISOString(),
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      return { ok: true, device: updated, maxDevices };
    }

    const { count } = await db
      .from("devices")
      .select("id", { count: "exact", head: true })
      .eq("customer_id", customer.id)
      .eq("status", "active");
    if ((count || 0) >= maxDevices) {
      return { ok: false, error: "device_limit_reached", status: 409, maxDevices };
    }

    const { data: inserted, error } = await db
      .from("devices")
      .insert({
        customer_id: customer.id,
        device_hash: deviceHash,
        label: label || "Desktop",
        platform: platform || "win32",
        app_version: appVersion || "1.0.0",
        status: "active",
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return { ok: true, device: inserted, maxDevices };
  }

  async function deactivateDevice({ customerId, deviceHash }) {
    const { data: dev } = await db
      .from("devices")
      .select("*")
      .eq("customer_id", customerId)
      .eq("device_hash", deviceHash)
      .maybeSingle();
    if (!dev || dev.status !== "active") {
      return { ok: false, error: "device_not_active", status: 404 };
    }
    const { data: updated } = await db
      .from("devices")
      .update({ status: "revoked", revoked_at: new Date().toISOString() })
      .eq("id", dev.id)
      .select("*")
      .single();
    return { ok: true, device: updated };
  }

  async function findCustomerDevice(customerId, deviceHash) {
    const { data } = await db
      .from("devices")
      .select("*")
      .eq("customer_id", customerId)
      .eq("device_hash", deviceHash)
      .maybeSingle();
    return data || null;
  }

  // ── Store Payment Orders (NOWPayments & Admin Override) ───────────────────
  async function createPaymentOrder({
    orderId,
    customerEmail,
    customerId = null,
    planCode = "lifetime",
    amountUsd,
    provider = "nowpayments",
  }) {
    const cleanEmail = String(customerEmail || "").trim().toLowerCase();
    const { data, error } = await db
      .from("payment_orders")
      .insert({
        order_id: orderId,
        customer_email: cleanEmail,
        customer_id: customerId,
        plan_code: planCode,
        amount_usd: Number(amountUsd),
        provider,
        status: "pending",
      })
      .select("*")
      .single();
    if (error) {
      if (/payment_orders|schema cache|does not exist/i.test(error.message || "")) {
        throw Object.assign(
          new Error("Payment orders table missing in Supabase. Run supabase/migrations/002_lifetime_only_and_nowpayments.sql."),
          { code: "payments_schema_missing", status: 503 },
        );
      }
      throw new Error(error.message);
    }
    return data;
  }

  async function getPaymentOrderByOrderId(orderId) {
    const { data } = await db
      .from("payment_orders")
      .select("*")
      .eq("order_id", String(orderId || "").trim())
      .maybeSingle();
    return data || null;
  }

  async function updatePaymentOrder(orderId, patch) {
    const { data, error } = await db
      .from("payment_orders")
      .update(patch)
      .eq("order_id", orderId)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }

  async function listPaymentOrders({ limit = 100 } = {}) {
    const { data, error } = await db
      .from("payment_orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async function isPaymentOrdersReady() {
    const { error } = await db.from("payment_orders").select("id", { head: true }).limit(1);
    return !error;
  }

  async function markOrderPaidAndGrantLifetime(orderId, { payCurrency = null, providerPaymentId = null, rawStatus = "finished", source = "gateway" } = {}) {
    const order = await getPaymentOrderByOrderId(orderId);
    if (!order) return null;
    if (order.license_granted_at) {
      return { alreadyGranted: true, order, subscription: null, customer: null };
    }

    const customer = await upsertCustomerByEmail(order.customer_email);
    const { after: subscription } = await grantPlan(customer.id, {
      planCode: order.plan_code || "lifetime",
      source,
      externalSubId: `${order.provider || "gateway"}:${order.order_id}`,
    });

    const now = new Date().toISOString();
    const updatedOrder = await updatePaymentOrder(order.order_id, {
      customer_id: customer.id,
      status: "finished",
      raw_status: rawStatus || "finished",
      pay_currency: payCurrency || order.pay_currency,
      provider_payment_id: providerPaymentId || order.provider_payment_id,
      paid_at: order.paid_at || now,
      license_granted_at: now,
    });

    return { alreadyGranted: false, order: updatedOrder || order, subscription, customer };
  }

  return {
    verifyBearerToken,
    resolveAdminForUser,
    touchAdminLogin,
    recordLoginHistory,
    recordAuditLog,
    getOverview,
    listTeam,
    inviteAdmin,
    updateAdmin,
    listCustomers,
    getCustomerDetail,
    setCustomerStatus,
    grantPlan,
    listPlans,
    upsertPlan,
    listDevices,
    updateDeviceStatus,
    listKeys,
    createLicenseKeys,
    revokeLicenseKey,
    listLoginHistory,
    listAuditLogs,
    upsertCustomerFromAuth,
    upsertCustomerByEmail,
    getActiveEntitlement,
    startTrial,
    redeemLicenseKey,
    activateDevice,
    deactivateDevice,
    findCustomerDevice,
    createPaymentOrder,
    getPaymentOrderByOrderId,
    updatePaymentOrder,
    listPaymentOrders,
    isPaymentOrdersReady,
    markOrderPaidAndGrantLifetime,
    maskEmail,
  };
}

module.exports = { createSupabaseStore, decodeJwtClaims };
