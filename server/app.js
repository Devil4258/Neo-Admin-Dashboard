"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");
const { createRateLimiter } = require("./rate-limit");
const { createAuthMiddleware } = require("./middleware/auth");
const { createAuthRouter } = require("./routes/auth");
const { createAdminRouter } = require("./routes/admin");
const { createLicenseApiRouter } = require("./routes/license-api");
const { createEphemeralSigningKeysIfDev } = require("./config");

function createApp({
  config,
  store,
  signingKeys = createEphemeralSigningKeysIfDev(config),
  staticDir = path.join(__dirname, "..", "web-dist"),
  rateLimitOverrides = {},
  fetchImpl,
} = {}) {
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");

    const origin = String(req.headers.origin || "");
    if (origin && config.allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    }
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json({ limit: "100kb" }));

  const limiters = {
    auth: rateLimitOverrides.auth || createRateLimiter({ windowMs: 60_000, max: 20 }),
    admin: rateLimitOverrides.admin || createRateLimiter({ windowMs: 60_000, max: 120 }),
    redeem:
      rateLimitOverrides.redeem ||
      createRateLimiter({
        windowMs: 15 * 60_000,
        max: 5,
        keyFn: (req) => `${req.authUser?.id || "anon"}:${req.clientIpPrefix || req.ip}`,
        errorMessage: "Too many key redemption attempts. Wait 15 minutes.",
      }),
    activate: rateLimitOverrides.activate || createRateLimiter({ windowMs: 60 * 60_000, max: 30 }),
    refresh: rateLimitOverrides.refresh || createRateLimiter({ windowMs: 60 * 60_000, max: 120 }),
  };

  const authMw = createAuthMiddleware({ store, config });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, status: "healthy" });
  });

  app.use("/api", createAuthRouter({ config, store, authMw, authLimiter: limiters.auth }));
  app.use("/api/admin", createAdminRouter({ config, store, authMw, adminLimiter: limiters.admin }));
  app.use(
    "/v1",
    createLicenseApiRouter({
      config,
      store,
      authMw,
      signingKeys,
      limiters,
      ...(fetchImpl ? { fetchImpl } : {}),
    }),
  );

  // Serve built store/checkout pages at /, /checkout, /download and Admin Dashboard at /admin and /auth/callback
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false }));
    const adminIndex = path.join(staticDir, "index.html");
    const storeIndex = path.join(staticDir, "store", "index.html");
    const storeRoutes = [
      "/",
      "/about",
      "/pricing",
      "/download",
      "/download/*",
      "/blog",
      "/guide",
      "/contact",
      "/checkout",
      "/checkout/*",
      "/store",
      "/store/*",
    ];
    app.get(storeRoutes, (_req, res, next) => {
      if (!fs.existsSync(storeIndex)) return next();
      return res.sendFile(storeIndex);
    });
    app.get(["/admin", "/admin/*", "/auth/callback"], (_req, res) => {
      return res.sendFile(adminIndex);
    });
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path.startsWith("/v1/")) return next();
      return res.sendFile(adminIndex);
    });
  }

  app.use((err, _req, res, _next) => {
    if (err?.type === "entity.parse.failed") {
      return res.status(400).json({ ok: false, error: "invalid_json" });
    }
    return res.status(500).json({ ok: false, error: "internal_server_error" });
  });

  return { app, signingKeys };
}

module.exports = { createApp };
