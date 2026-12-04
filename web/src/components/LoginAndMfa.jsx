import React, { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, KeyRound, LogOut } from "lucide-react";

export function UnconfiguredScreen() {
  return (
    <div className="auth-shell">
      <div className="auth-card">
        <h2 style={{ marginTop: 0 }}>Configure Environment First</h2>
        <p style={{ color: "var(--muted)", fontSize: 14 }}>
          Configure <code>SUPABASE_URL</code>, <code>SUPABASE_ANON_KEY</code>, and your server-side
          credentials in <code>.env</code> on the server, run the SQL migration in{" "}
          <code>supabase/migrations/001_admin_schema.sql</code>, then restart the server.
        </p>
      </div>
    </div>
  );
}

export function LoginScreen({ supabase }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const handleGoogleLogin = async () => {
    setBusy(true);
    setErr("");
    try {
      try { localStorage.removeItem("neo-oauth-return"); } catch { /* ignore */ }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) setErr(error.message);
    } catch (e) {
      setErr(e?.message || "Google sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="row" style={{ marginBottom: 10 }}>
          <ShieldCheck size={22} color="#38bdf8" />
          <h2 style={{ margin: 0 }}>NEO Admin Dashboard</h2>
        </div>
        <p style={{ color: "var(--muted)", fontSize: 14, marginTop: 6 }}>
          Authorized administrators only. Sign in with your allowlisted Google account and verify
          2FA to access controls.
        </p>
        {err && <div className="alert">{err}</div>}
        <button
          type="button"
          className="btn btn-primary"
          style={{ width: "100%", justifyContent: "center", padding: "11px 16px", marginTop: 8 }}
          onClick={handleGoogleLogin}
          disabled={busy || !supabase}
        >
          {busy ? "Redirecting to Google..." : "Continue with Google"}
        </button>
      </div>
    </div>
  );
}

export function DeniedScreen({ email, message, onSignOut }) {
  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="row" style={{ marginBottom: 10 }}>
          <ShieldAlert size={22} color="#fb7185" />
          <h2 style={{ margin: 0 }}>Access Denied</h2>
        </div>
        <p style={{ color: "var(--muted)", fontSize: 14 }}>
          {message || "This Google account is not in the admin allowlist."}
        </p>
        {email && (
          <p className="mono" style={{ color: "var(--text)" }}>
            Signed in as: {email}
          </p>
        )}
        <button type="button" className="btn" onClick={onSignOut}>
          <LogOut size={15} /> Sign Out
        </button>
      </div>
    </div>
  );
}

export function MfaScreen({ supabase, onVerified, onSignOut }) {
  const [factors, setFactors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [enrollData, setEnrollData] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const loadFactors = async () => {
    setLoading(true);
    setErr("");
    try {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) throw error;
      const verified = (data?.totp || []).filter((f) => f.status === "verified");
      setFactors(verified);
      if (verified.length === 0) {
        const { data: enrolled, error: enErr } = await supabase.auth.mfa.enroll({
          factorType: "totp",
          friendlyName: "NEO Admin Authenticator",
        });
        if (enErr) throw enErr;
        setEnrollData(enrolled);
      }
    } catch (e) {
      setErr(e?.message || "Failed to load 2FA factors.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadFactors();
  }, []);

  const handleVerify = async (e) => {
    e.preventDefault();
    const factorId = factors[0]?.id || enrollData?.id;
    if (!factorId) return;
    setBusy(true);
    setErr("");
    try {
      const { data: chal, error: cErr } = await supabase.auth.mfa.challenge({ factorId });
      if (cErr) throw cErr;
      const { error: vErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: chal.id,
        code: code.trim(),
      });
      if (vErr) throw vErr;
      await onVerified();
    } catch (e2) {
      setErr(e2?.message || "Invalid 6-digit authenticator code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="row" style={{ marginBottom: 10 }}>
          <KeyRound size={22} color="#38bdf8" />
          <h2 style={{ margin: 0 }}>Two-Factor Verification</h2>
        </div>
        {err && <div className="alert">{err}</div>}
        {loading ? (
          <p style={{ color: "var(--muted)" }}>Loading 2FA status...</p>
        ) : (
          <form onSubmit={handleVerify}>
            {enrollData?.totp && (
              <div style={{ marginBottom: 16 }}>
                <p style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 4 }}>
                  First-time setup: scan this QR code in Google Authenticator, 1Password, or Authy,
                  then enter the 6-digit code below.
                </p>
                <div
                  style={{
                    background: "#fff",
                    padding: 10,
                    borderRadius: 10,
                    width: "fit-content",
                    margin: "10px 0",
                  }}
                >
                  <img
                    src={enrollData.totp.qr_code}
                    alt="Authenticator QR Code"
                    width={176}
                    height={176}
                  />
                </div>
                <div className="mono" style={{ fontSize: 12, color: "var(--muted)", wordBreak: "break-all" }}>
                  Manual secret: {enrollData.totp.secret}
                </div>
              </div>
            )}

            <label style={{ display: "block", fontSize: 13, color: "var(--muted)", marginBottom: 6 }}>
              6-Digit Authenticator Code
            </label>
            <input
              className="input mono"
              style={{ width: "100%", fontSize: 18, letterSpacing: "0.25em", textAlign: "center" }}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="000000"
              autoFocus
            />
            <div className="row" style={{ marginTop: 14, justifyContent: "space-between" }}>
              <button type="button" className="btn" onClick={onSignOut}>
                <LogOut size={15} /> Sign Out
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>
                {busy ? "Verifying..." : "Verify & Continue"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
