"use strict";

require("dotenv").config();

const {
  loadConfig,
  validateProductionConfig,
  createEphemeralSigningKeysIfDev,
} = require("./config");
const { createSupabaseStore } = require("./store/supabase-store");
const { createApp } = require("./app");

function start() {
  const config = loadConfig(process.env);
  if (config.isProd) {
    const missing = validateProductionConfig(config);
    if (missing.length) {
      console.error(`[admin-server] Missing required environment variables: ${missing.join(", ")}`);
      process.exit(1);
    }
  }

  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    console.error("[admin-server] Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env before starting.");
    process.exit(1);
  }

  const signingKeys = createEphemeralSigningKeysIfDev(config);
  const store = createSupabaseStore({
    supabaseUrl: config.supabaseUrl,
    serviceRoleKey: config.supabaseServiceRoleKey,
  });

  const { app } = createApp({ config, store, signingKeys });
  const host = process.env.HOST || (config.isProd ? "0.0.0.0" : "127.0.0.1");
  app.listen(config.port, host, () => {
    console.log(`[admin-server] Listening on http://${host}:${config.port} (${config.nodeEnv})`);
  });
}

if (require.main === module) {
  start();
}

module.exports = { start };
