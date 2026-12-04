"use strict";

const { maskEmail, maskIp } = require("../crypto-license");

const ROLE_RANK = Object.freeze({
  readonly: 1,
  operator: 2,
  super_admin: 3,
});

function extractBearerToken(req) {
  const raw = String(req.headers?.authorization || "");
  if (!raw.toLowerCase().startsWith("bearer ")) return "";
  return raw.slice(7).trim();
}

function getClientIp(req) {
  const fwd = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.ip || req.socket?.remoteAddress || "";
}

function parseReason(body) {
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 3 || reason.length > 300) {
    return null;
  }
  return reason;
}

function createAuthMiddleware({ store, config }) {
  async function attachVerifiedUser(req, res, next) {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: "unauthorized", message: "Missing Bearer token." });
    }
    try {
      const user = await store.verifyBearerToken(token);
      if (!user || !user.id || !user.email) {
        return res.status(401).json({ ok: false, error: "invalid_token", message: "Invalid or expired session token." });
      }
      req.authUser = user;
      req.clientIpPrefix = maskIp(getClientIp(req));
      return next();
    } catch {
      return res.status(401).json({ ok: false, error: "invalid_token", message: "Token verification failed." });
    }
  }

  function requireAdmin({ minRole = "readonly", requireAal2 = config.adminMfaRequired } = {}) {
    const needed = ROLE_RANK[minRole] || 99;
    return async (req, res, next) => {
      try {
        if (!req.authUser) {
          return res.status(401).json({ ok: false, error: "unauthorized" });
        }
        const admin = await store.resolveAdminForUser(req.authUser, {
          bootstrapEmail: config.bootstrapSuperAdminEmail,
        });
        if (!admin || !admin.is_active) {
          await store.recordLoginHistory({
            subject_type: "admin",
            subject_id: req.authUser.id,
            email_masked: maskEmail(req.authUser.email),
            ip_prefix: req.clientIpPrefix,
            mfa_aal: req.authUser.aal || "aal1",
            outcome: "denied",
            failure_reason: admin ? "admin_disabled" : "not_in_admin_allowlist",
          });
          return res.status(403).json({
            ok: false,
            error: "forbidden_admin",
            message: "This account is not authorized for the admin dashboard.",
          });
        }

        const currentAal = String(req.authUser.aal || "aal1");
        if (requireAal2 && admin.mfa_required !== false && currentAal !== "aal2") {
          return res.status(403).json({
            ok: false,
            error: "mfa_required",
            message: "Two-factor authentication (2FA) is required.",
            aal: currentAal,
          });
        }

        const rank = ROLE_RANK[admin.role] || 0;
        if (rank < needed) {
          return res.status(403).json({
            ok: false,
            error: "insufficient_role",
            message: `Requires ${minRole} role.`,
          });
        }

        req.adminUser = admin;
        return next();
      } catch (err) {
        return res.status(500).json({ ok: false, error: "admin_auth_error", message: "Authorization check failed." });
      }
    };
  }

  async function requireCustomer(req, res, next) {
    try {
      if (!req.authUser) {
        return res.status(401).json({
          ok: false,
          error: "unauthorized",
          message: "Please sign in with Google to continue.",
        });
      }
      if (!req.authUser.emailVerified) {
        return res.status(403).json({ ok: false, error: "email_not_verified", message: "Verified Google email required." });
      }
      const customer = await store.upsertCustomerFromAuth(req.authUser);
      if (!customer || customer.status !== "active") {
        await store.recordLoginHistory({
          subject_type: "customer",
          subject_id: customer?.id || null,
          email_masked: maskEmail(req.authUser.email),
          ip_prefix: req.clientIpPrefix,
          mfa_aal: req.authUser.aal || "aal1",
          outcome: "denied",
          failure_reason: `customer_${customer?.status || "unavailable"}`,
        });
        return res.status(403).json({
          ok: false,
          error: "account_suspended",
          message: "Your account is suspended or banned.",
        });
      }
      req.customer = customer;
      return next();
    } catch {
      return res.status(500).json({ ok: false, error: "customer_auth_error", message: "Customer lookup failed." });
    }
  }

  return {
    attachVerifiedUser,
    requireAdmin,
    requireCustomer,
    parseReason,
  };
}

module.exports = {
  ROLE_RANK,
  parseReason,
  getClientIp,
  createAuthMiddleware,
};
