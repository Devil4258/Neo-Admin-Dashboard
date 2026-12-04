"use strict";

const express = require("express");
const { getPublicClientConfig } = require("../config");
const { maskEmail } = require("../crypto-license");

function createAuthRouter({ config, store, authMw, authLimiter }) {
  const router = express.Router();

  router.get("/public-config", (_req, res) => {
    res.json({ ok: true, ...getPublicClientConfig(config) });
  });

  router.get("/auth/me", authLimiter, authMw.attachVerifiedUser, async (req, res) => {
    try {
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
          authorized: false,
          error: "forbidden_admin",
          message: "Your Google account is not authorized to access this dashboard.",
        });
      }

      const currentAal = String(req.authUser.aal || "aal1");
      const requiresMfa = Boolean(config.adminMfaRequired && admin.mfa_required !== false && currentAal !== "aal2");
      if (!requiresMfa) {
        await store.touchAdminLogin(admin.id);
      }

      return res.json({
        ok: true,
        authorized: true,
        aal: currentAal,
        requiresMfa,
        admin: {
          id: admin.id,
          email: admin.email,
          role: admin.role,
          is_active: admin.is_active,
          mfa_required: admin.mfa_required,
        },
      });
    } catch {
      return res.status(500).json({ ok: false, error: "auth_me_failed" });
    }
  });

  router.post("/auth/login-event", authLimiter, authMw.attachVerifiedUser, async (req, res) => {
    try {
      const admin = await store.resolveAdminForUser(req.authUser, {
        bootstrapEmail: config.bootstrapSuperAdminEmail,
      });
      if (!admin || !admin.is_active) {
        return res.status(403).json({ ok: false, error: "forbidden_admin" });
      }
      await store.recordLoginHistory({
        subject_type: "admin",
        subject_id: admin.id,
        email_masked: maskEmail(admin.email),
        ip_prefix: req.clientIpPrefix,
        mfa_aal: req.authUser.aal || "aal1",
        outcome: "success",
      });
      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ ok: false, error: "login_event_failed" });
    }
  });

  return router;
}

module.exports = { createAuthRouter };
