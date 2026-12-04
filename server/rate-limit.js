"use strict";

/**
 * In-memory sliding-window rate limiter middleware.
 * Keyed per IP + optional user/device selector to resist brute force & bursts.
 */
function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  keyFn = (req) => req.ip || req.socket?.remoteAddress || "unknown",
  now = () => Date.now(),
  errorMessage = "Too many requests. Please try again later.",
} = {}) {
  const buckets = new Map();

  const middleware = (req, res, next) => {
    const key = String(keyFn(req) || "unknown");
    const ts = now();
    const cutoff = ts - windowMs;
    const list = (buckets.get(key) || []).filter((t) => t > cutoff);

    if (list.length >= max) {
      const retryAfter = Math.max(1, Math.ceil((list[0] + windowMs - ts) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      return res.status(429).json({ ok: false, error: "rate_limited", message: errorMessage });
    }

    list.push(ts);
    buckets.set(key, list);

    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (!v.length || v[v.length - 1] <= cutoff) buckets.delete(k);
      }
    }
    return next();
  };

  middleware.reset = () => buckets.clear();
  return middleware;
}

module.exports = { createRateLimiter };
