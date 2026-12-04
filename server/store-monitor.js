"use strict";

const { maskEmail } = require("./crypto-license");

const ALLOWED_EVENT_TYPES = new Set([
  "pageview",
  "download_click",
  "google_signin_click",
  "checkout_start",
  "checkout_error",
  "support_click",
]);

function sanitizePath(raw) {
  const clean = String(raw || "/").trim().slice(0, 80);
  if (!clean.startsWith("/")) return "/";
  const base = clean.split("?")[0].split("#")[0];
  return base || "/";
}

function createStoreMonitor({ maxEvents = 80 } = {}) {
  const startedAt = new Date().toISOString();
  const pageViews = {};
  const eventCounts = {
    pageview: 0,
    download_click: 0,
    google_signin_click: 0,
    checkout_start: 0,
    checkout_error: 0,
    support_click: 0,
  };
  const recentEvents = [];
  let seq = 0;

  function record({ type, path = "/", label = "", email = "", ipPrefix = "" } = {}) {
    const cleanType = ALLOWED_EVENT_TYPES.has(type) ? type : "pageview";
    const cleanPath = sanitizePath(path);
    const cleanLabel = String(label || "").trim().slice(0, 120);
    const cleanEmail = String(email || "").trim().toLowerCase();

    eventCounts[cleanType] = (eventCounts[cleanType] || 0) + 1;
    if (cleanType === "pageview") {
      pageViews[cleanPath] = (pageViews[cleanPath] || 0) + 1;
    }

    const entry = {
      id: ++seq,
      type: cleanType,
      path: cleanPath,
      label: cleanLabel,
      email_masked: cleanEmail && cleanEmail.includes("@") ? maskEmail(cleanEmail) : "",
      ip_prefix: String(ipPrefix || "").slice(0, 64),
      created_at: new Date().toISOString(),
    };
    recentEvents.unshift(entry);
    if (recentEvents.length > maxEvents) {
      recentEvents.length = maxEvents;
    }
    return entry;
  }

  function snapshot() {
    return {
      startedAt,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)),
      pageViews: { ...pageViews },
      eventCounts: { ...eventCounts },
      recentEvents: [...recentEvents],
    };
  }

  return { record, snapshot, ALLOWED_EVENT_TYPES };
}

module.exports = { createStoreMonitor, ALLOWED_EVENT_TYPES };
