import { createClient } from "@supabase/supabase-js";

let supabaseClient = null;

export async function loadPublicConfig() {
  const res = await fetch("/api/public-config", { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load server configuration.");
  return res.json();
}

export function getSupabaseClient(cfg) {
  if (supabaseClient) return supabaseClient;
  const url = cfg?.supabaseUrl || import.meta.env.VITE_SUPABASE_URL || "";
  const anonKey = cfg?.supabaseAnonKey || import.meta.env.VITE_SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) return null;
  supabaseClient = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return supabaseClient;
}

export async function apiRequest(path, { token, method = "GET", body } = {}) {
  const headers = {
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.error || "request_failed";
    throw err;
  }
  return data;
}
