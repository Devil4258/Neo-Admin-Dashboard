import React, { useEffect, useMemo, useState } from "react";
import {
  LayoutDashboard, Activity, Users, Layers, Laptop, Key, CreditCard, History, FileText, Shield, LogOut, Search, PanelLeft, Rows3,
} from "lucide-react";
import { apiRequest, getSupabaseClient, loadPublicConfig } from "./api";
import { DeniedScreen, LoginScreen, MfaScreen, UnconfiguredScreen } from "./components/LoginAndMfa";
import {
  OverviewPage, StoreMonitorPage, UsersPage, PlansPage, DevicesPage, KeysPage, PaymentsPage, LoginsPage, AuditPage, TeamPage,
} from "./components/AdminPages";
import { WaveMark } from "./components/Charts";

const GROUPS = [
  { label: "Monitor", items: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "store", label: "Store monitor", icon: Activity },
    { id: "logins", label: "Sign-ins", icon: History },
    { id: "audit", label: "Audit log", icon: FileText },
  ] },
  { label: "Customers", items: [
    { id: "users", label: "Customers", icon: Users },
    { id: "payments", label: "Payments", icon: CreditCard },
    { id: "devices", label: "Devices", icon: Laptop },
    { id: "keys", label: "License keys", icon: Key },
    { id: "plans", label: "Plans", icon: Layers },
  ] },
  { label: "Access", items: [{ id: "team", label: "Admin team", icon: Shield, superOnly: true }] },
];
const ALL = GROUPS.flatMap((g) => g.items);
const ACCENTS = ["cyan", "violet", "mint", "amber"];

function readPrefs() {
  try {
    return { accent: "cyan", density: "comfortable", collapsed: false, ...JSON.parse(localStorage.getItem("neo-admin-prefs") || "{}") };
  } catch {
    return { accent: "cyan", density: "comfortable", collapsed: false };
  }
}

function Palette({ items, onClose }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const list = useMemo(() => items.filter((x) => x.label.toLowerCase().includes(q.toLowerCase())), [items, q]);
  const run = (x) => { onClose(); x.run(); };
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus className="palette-in" placeholder="Jump to a page or run a command" value={q}
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") { e.preventDefault(); setI((n) => Math.min(n + 1, list.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setI((n) => Math.max(n - 1, 0)); }
            else if (e.key === "Enter" && list[i]) run(list[i]);
          }}
        />
        <ul>
          {list.length === 0 && <li className="empty">Nothing matches “{q}”.</li>}
          {list.map((x, n) => (
            <li key={x.label}><button type="button" className={n === i ? "on" : ""} onMouseEnter={() => setI(n)} onClick={() => run(x)}>{x.label}<small>{x.hint}</small></button></li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [cfg, setCfg] = useState(null);
  const [supabase, setSupabase] = useState(null);
  const [session, setSession] = useState(null);
  const [authState, setAuthState] = useState({ status: "anonymous" });
  const [tab, setTab] = useState(() => (ALL.some((n) => n.id === location.hash.slice(1)) ? location.hash.slice(1) : "overview"));
  const [prefs, setPrefs] = useState(readPrefs);
  const [palette, setPalette] = useState(false);
  const [health, setHealth] = useState("checking");

  useEffect(() => {
    const d = document.documentElement;
    d.dataset.accent = prefs.accent;
    d.dataset.density = prefs.density;
    try { localStorage.setItem("neo-admin-prefs", JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  }, [prefs]);

  useEffect(() => {
    if (authState.status !== "ready") return;
    if (location.pathname !== "/admin" || location.hash.slice(1) !== tab) {
      history.replaceState(null, "", `/admin#${tab}`);
    }
  }, [authState.status, tab]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let live = true;
    const ping = () => fetch("/healthz", { cache: "no-store" }).then((r) => live && setHealth(r.ok ? "online" : "offline")).catch(() => live && setHealth("offline"));
    ping();
    const t = setInterval(ping, 30000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const refreshAdminState = async (activeSession) => {
    if (!activeSession?.access_token) { setAuthState({ status: "anonymous" }); return; }
    try {
      const me = await apiRequest("/api/auth/me", { token: activeSession.access_token });
      if (me.requiresMfa) {
        setAuthState({ status: "mfa", admin: me.admin });
      } else {
        await apiRequest("/api/auth/login-event", { token: activeSession.access_token, method: "POST" }).catch(() => {});
        setAuthState({ status: "ready", admin: me.admin });
      }
    } catch (err) {
      if (err.status === 403 && err.code === "forbidden_admin") {
        setAuthState({ status: "denied", email: activeSession.user?.email, message: err.message });
      } else {
        setAuthState({ status: "anonymous" });
      }
    }
  };

  useEffect(() => {
    let sub;
    const consumeOAuthReturn = (activeSession) => {
      if (!activeSession?.access_token) return false;
      try {
        const ret = localStorage.getItem("neo-oauth-return");
        if (ret && ret.startsWith("/") && !ret.startsWith("/admin")) {
          localStorage.removeItem("neo-oauth-return");
          window.location.replace(ret);
          return true;
        }
      } catch { /* storage unavailable */ }
      return false;
    };
    (async () => {
      try {
        const publicCfg = await loadPublicConfig();
        setCfg(publicCfg);
        if (!publicCfg.configured) { setBooting(false); return; }
        const client = getSupabaseClient(publicCfg);
        setSupabase(client);
        const { data } = await client.auth.getSession();
        if (consumeOAuthReturn(data.session || null)) return;
        setSession(data.session || null);
        await refreshAdminState(data.session || null);
        const listener = client.auth.onAuthStateChange(async (_event, nextSession) => {
          if (consumeOAuthReturn(nextSession || null)) return;
          setSession(nextSession || null);
          await refreshAdminState(nextSession || null);
        });
        sub = listener.data?.subscription;
      } finally {
        setBooting(false);
      }
    })();
    return () => sub?.unsubscribe?.();
  }, []);

  const signOut = async () => {
    await supabase?.auth.signOut({ scope: "local" }).catch(() => {});
    setSession(null);
    setAuthState({ status: "anonymous" });
  };

  if (booting) return <div className="auth-shell"><p className="empty">Starting a secure session…</p></div>;
  if (!cfg?.configured) return <UnconfiguredScreen />;
  if (authState.status === "anonymous") return <LoginScreen supabase={supabase} />;
  if (authState.status === "denied") return <DeniedScreen email={authState.email} message={authState.message} onSignOut={signOut} />;
  if (authState.status === "mfa") {
    return (
      <MfaScreen
        supabase={supabase}
        onSignOut={signOut}
        onVerified={async () => {
          const { data } = await supabase.auth.refreshSession();
          const next = data.session || (await supabase.auth.getSession()).data.session;
          setSession(next);
          await refreshAdminState(next);
        }}
      />
    );
  }

  const admin = authState.admin;
  const token = session?.access_token;
  const visible = (g) => g.items.filter((n) => !n.superOnly || admin.role === "super_admin");
  const commands = [
    ...ALL.filter((n) => !n.superOnly || admin.role === "super_admin").map((n) => ({ label: `Go to ${n.label}`, hint: "Page", run: () => setTab(n.id) })),
    { label: "Switch to compact rows", hint: "View", run: () => setPrefs((p) => ({ ...p, density: "compact" })) },
    { label: "Switch to roomy rows", hint: "View", run: () => setPrefs((p) => ({ ...p, density: "comfortable" })) },
    ...ACCENTS.map((a) => ({ label: `Accent: ${a}`, hint: "Theme", run: () => setPrefs((p) => ({ ...p, accent: a })) })),
    { label: "Sign out", hint: "Session", run: signOut },
  ];
  const current = ALL.find((i) => i.id === tab);

  return (
    <div className={`app-shell ${prefs.collapsed ? "collapsed" : ""}`}>
      <aside className="sidebar">
        <div className="brand">
          <WaveMark />
          <div className="brand-t"><h1>NEO Console</h1><span>{admin.email}</span></div>
        </div>
        <nav aria-label="Main">
          {GROUPS.map((g) => visible(g).length > 0 && (
            <div className="nav-group" key={g.label}>
              <p>{g.label}</p>
              {visible(g).map((item) => {
                const Icon = item.icon;
                return (
                  <button key={item.id} type="button" title={item.label} aria-current={tab === item.id ? "page" : undefined}
                    className={`nav-btn ${tab === item.id ? "active" : ""}`} onClick={() => setTab(item.id)}>
                    <Icon size={17} /><span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <button type="button" className="nav-btn" onClick={() => setPrefs((p) => ({ ...p, collapsed: !p.collapsed }))} title="Collapse menu"><PanelLeft size={17} /><span>Collapse menu</span></button>
          <button type="button" className="nav-btn" onClick={signOut} title="Sign out"><LogOut size={17} /><span>Sign out</span></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div>
            <h2>{current?.label || "Overview"}</h2>
            <span className="role">{admin.role.replace("_", " ")}</span>
          </div>
          <div className="row">
            <button type="button" className="btn search-btn" onClick={() => setPalette(true)}><Search size={15} />Search or run a command<kbd>Ctrl K</kbd></button>
            <button type="button" className="btn btn-icon" title="Toggle row density" onClick={() => setPrefs((p) => ({ ...p, density: p.density === "compact" ? "comfortable" : "compact" }))}><Rows3 size={16} /></button>
            <div className="swatches" role="group" aria-label="Accent colour">
              {ACCENTS.map((a) => <button key={a} type="button" aria-label={a} aria-pressed={prefs.accent === a} className={`sw sw-${a}`} onClick={() => setPrefs((p) => ({ ...p, accent: a }))} />)}
            </div>
            <span className={`pill pill-${health}`}>API {health}</span>
            <span className="badge badge-ok">2FA verified</span>
          </div>
        </header>

        {tab === "overview" && <OverviewPage token={token} />}
        {tab === "store" && <StoreMonitorPage token={token} role={admin.role} />}
        {tab === "users" && <UsersPage token={token} role={admin.role} />}
        {tab === "payments" && <PaymentsPage token={token} role={admin.role} />}
        {tab === "plans" && <PlansPage token={token} role={admin.role} />}
        {tab === "devices" && <DevicesPage token={token} role={admin.role} />}
        {tab === "keys" && <KeysPage token={token} role={admin.role} />}
        {tab === "logins" && <LoginsPage token={token} />}
        {tab === "audit" && <AuditPage token={token} />}
        {tab === "team" && admin.role === "super_admin" && <TeamPage token={token} />}
      </main>
      {palette && <Palette items={commands} onClose={() => setPalette(false)} />}
    </div>
  );
}
