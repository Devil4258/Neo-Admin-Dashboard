import React, { useEffect, useState } from "react";
import { getSupabaseClient, loadPublicConfig } from "../src/api";
import { SITE } from "./config";
import neoLogo from "./assets/neo-logo.png";
import neoLogoMark from "./assets/neo-logo-mark.png";

const NAV_ITEMS = [
  { id: "home", label: "Home", path: "/" },
  { id: "about", label: "About", path: "/about" },
  { id: "pricing", label: "Pricing", path: "/pricing" },
  { id: "download", label: "Download", path: "/download" },
  { id: "blog", label: "Blog", path: "/blog" },
  { id: "guide", label: "Guide", path: "/guide" },
  { id: "contact", label: "Contact", path: "/contact" },
];

function trackStoreEvent(type, extra = {}) {
  try {
    const payload = JSON.stringify({
      type,
      path: extra.path || window.location.pathname || "/",
      label: extra.label || "",
      email: extra.email || "",
    });
    if (navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      if (navigator.sendBeacon("/v1/store/event", blob)) return;
    }
    fetch("/v1/store/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch { /* ignore telemetry errors */ }
}

const LIFETIME_PERKS = [
  "All future NEO AI updates included",
  "New features, delivered automatically",
  "Use it on up to 3 Windows PCs",
  "Voice desktop companion + phone remote screen",
  "Your own AI API keys — zero limits from us",
];

const BLOG_POSTS = [
  {
    tag: "ARCHITECTURE",
    readTime: "4 min read",
    title: "Why voice-first desktops replace 14 open browser tabs",
    excerpt:
      "Typing into stacked chat windows slows every workflow down. Talking directly to a local desktop companion lets you stay in flow while NEO acts.",
    points: [
      "Always-available desktop companion with instant voice interaction.",
      "Phone remote screen lets you check and trigger actions away from your desk.",
      "Direct API key control keeps your usage private and uncapped.",
    ],
  },
  {
    tag: "OWNERSHIP",
    readTime: "3 min read",
    title: "Own your AI software instead of renting another $20/mo wrapper",
    excerpt:
      "Subscriptions add up fast. NEO AI gives you the entire Windows desktop platform for a single $40 Lifetime license on up to 3 PCs.",
    points: [
      "Pay once ($40) via NOWPayments crypto or admin-issued activation key.",
      "Bring your preferred Gemini, OpenAI, or OpenRouter API keys directly.",
      "Move seats anytime using one-click PC deactivation.",
    ],
  },
  {
    tag: "REMOTE WORKFLOW",
    readTime: "5 min read",
    title: "Desktop + Phone Remote: one assistant across two screens",
    excerpt:
      "Start a coding or voice session at your workstation and stay connected from your phone without exposing unsafe endpoints.",
    points: [
      "Encrypted desktop-to-phone companion screen controls.",
      "Built for fast daily automation on Windows 10 & Windows 11.",
      "Direct human updates & announcements in Telegram @Mr_Devil_1999.",
    ],
  },
];

const GUIDE_SECTIONS = [
  { id: "quick-start", label: "Quick Start" },
  { id: "requirements", label: "System Requirements" },
  { id: "installation", label: "Installation" },
  { id: "activation", label: "Account & Activation" },
  { id: "commands", label: "Your First Commands" },
  { id: "troubleshooting", label: "Troubleshooting" },
  { id: "get-help", label: "Get Help" },
];

function pageFromPath(pathname) {
  const clean = (pathname || "/").replace(/^\/store(?=\/|$)/, "") || "/";
  if (/^\/about\/?$/.test(clean)) return "about";
  if (/^\/pricing\/?$/.test(clean)) return "pricing";
  if (/^\/download\/?$/.test(clean)) return "download";
  if (/^\/blog\/?$/.test(clean)) return "blog";
  if (/^\/guide\/?$/.test(clean)) return "guide";
  if (/^\/contact\/?$/.test(clean)) return "contact";
  if (/^\/checkout\/?$/.test(clean)) return "checkout";
  return "home";
}

function NeoBrandLogo({ size = 28, clean = false }) {
  return (
    <img
      src={clean ? neoLogoMark : neoLogo}
      alt="NEO AI"
      width={size}
      height={size}
      className={clean ? "neo-logo-img clean" : "neo-logo-img"}
    />
  );
}

function WindowsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 5.5L10.5 4.4V11.5H3V5.5ZM11.5 4.2L21 2.8V11.5H11.5V4.2ZM3 12.5H10.5V19.6L3 18.5V12.5ZM11.5 12.5H21V21.2L11.5 19.8V12.5Z" />
    </svg>
  );
}

function TelegramIcon({ size = 15 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.9 4.6c.3-1.2-.5-1.7-1.4-1.4L2.9 10c-1.2.5-1.2 1.2-.2 1.5l4.5 1.4 10.4-6.5c.5-.3.9-.1.6.2l-8.4 7.6-.3 4.6c.5 0 .7-.2 1-.5l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l2.7-14.2Z" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8Z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C18 1.2 15.2 0 12 0A12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-4.9 6.8-4.9Z" />
    </svg>
  );
}

function Navbar({ currentPage, session, entitlement, authBusy, onGoogleLogin, onSignOut, onNavigate }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const email = session?.user?.email || "";
  const initial = (email[0] || "N").toUpperCase();

  return (
    <header className="nav-wrap">
      <div className="nav-pill">
        <a
          className="nav-brand"
          href="/"
          onClick={(e) => onNavigate("/", e)}
        >
          <NeoBrandLogo size={26} />
          <span>{SITE.brandName}</span>
        </a>

        <nav className="nav-links" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.id}
              href={item.path}
              className={currentPage === item.id ? "active" : ""}
              onClick={(e) => onNavigate(item.path, e)}
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="nav-actions">
          <a
            className="nav-tg"
            href={SITE.telegramUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={`Telegram ${SITE.telegramHandle}`}
          >
            <TelegramIcon size={15} />
            <span>{SITE.telegramHandle}</span>
          </a>

          {email ? (
            <div className="nav-user-wrap">
              <button
                type="button"
                className="nav-avatar-btn"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                title={email}
              >
                <span className="nav-avatar">{initial}</span>
                <span className="nav-caret">▾</span>
              </button>
              {menuOpen && (
                <div className="nav-user-menu">
                  <div className="nav-user-email">{email}</div>
                  <div className="nav-user-plan">
                    {entitlement?.entitled ? "✓ Lifetime Active (3 PCs)" : "No active license yet"}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      setMenuOpen(false);
                      onNavigate(entitlement?.entitled ? "/download" : "/checkout", e);
                    }}
                  >
                    {entitlement?.entitled ? "Download NEO" : "Buy Lifetime ($40)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onSignOut();
                    }}
                  >
                    Sign out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="nav-login-btn"
              disabled={authBusy}
              onClick={() => onGoogleLogin(window.location.pathname || "/")}
            >
              <GoogleIcon />
              <span>{authBusy ? "Connecting..." : "Sign in"}</span>
            </button>
          )}

          <a
            className="nav-cta"
            href="/checkout"
            onClick={(e) => onNavigate("/checkout", e)}
          >
            Get Started →
          </a>
        </div>
      </div>
    </header>
  );
}

function LifetimePricingSection({ priceUsd, maxDevices, onNavigate }) {
  return (
    <section id="pricing" className="lifetime-section">
      <article className="lifetime-card">
        <div className="lifetime-top">
          <span className="lifetime-label">LIFETIME · NEO AI</span>
          <span className="lifetime-badge">BEST VALUE</span>
        </div>
        <div className="lifetime-price-row">
          <span className="lifetime-price">${priceUsd}</span>
          <span className="muted">one-time</span>
        </div>
        <p className="lifetime-sub">∞ No monthly fee. Yours for life.</p>
        <hr className="lifetime-div" />
        <p className="lifetime-kicker">WHAT YOU GET</p>
        <ul className="lifetime-list">
          {LIFETIME_PERKS.map((perk) => (
            <li key={perk}>{perk.replace("3 Windows PCs", `${maxDevices} Windows PCs`)}</li>
          ))}
        </ul>

        <div className="lifetime-support-box">
          <p className="lifetime-kicker">SUPPORT & COMMUNITY</p>
          <ul>
            <li>
              <a href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
                Official Telegram channel & updates ({SITE.telegramHandle})
              </a>
            </li>
            <li>Direct Telegram support from the NEO AI team</li>
            <li>
              <a href="/guide" onClick={(e) => onNavigate("/guide", e)}>
                Step-by-step setup & activation guide
              </a>
            </li>
          </ul>
        </div>

        <a
          className="lifetime-cta"
          href="/checkout"
          onClick={(e) => onNavigate("/checkout", e)}
        >
          <span>GET LIFETIME</span>
          <span className="lifetime-arrow" aria-hidden="true">→</span>
        </a>
      </article>

      <div className="lifetime-copy">
        <p className="lifetime-eyebrow">— NEO AI · LIFETIME ACCESS</p>
        <h2 className="display-fade">Own it for<br />lifetime.</h2>
        <p className="section-lead">
          Pay ${priceUsd} once via NOWPayments crypto checkout and bring your own AI API keys — zero monthly subscriptions, zero free-trial limits.
        </p>
        <p className="muted" style={{ marginTop: 14 }}>
          {SITE.paymentMethods} · Need manual help?{" "}
          <a className="inline-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
            {SITE.telegramHandle}
          </a>
        </p>
      </div>
    </section>
  );
}

function AboutBlock({ onNavigate }) {
  return (
    <section className="page-block">
      <div className="hero-center">
        <span className="kicker-pill">✦ ABOUT NEO AI</span>
        <h1 className="display-hero">
          We don&apos;t build<br />assistants.<br />
          <span className="fade-span">We build experiences.</span>
        </h1>
        <p className="hero-sub">
          NEO AI is a Sci-Fi AI Desktop Experience, built for those who grew up dreaming of an AI of their own and refused to settle for boring software.
        </p>
      </div>

      <div className="story-block">
        <span className="kicker-pill">✦ OUR STORY</span>
        <p className="story-lead">
          NEO AI started with one obsession:{" "}
          <strong>why does the future we saw in movies still not exist on our screens?</strong>
        </p>
        <p className="story-body">
          Every AI tool out there looks the same — plain chatbots, dull dashboards, zero soul. We wanted something different. Something that makes your PC feel like a sci-fi lab the moment it boots up.
        </p>
        <h2 className="story-end">So we built it.</h2>
        <div className="story-actions">
          <a className="btn-light" href="/checkout" onClick={(e) => onNavigate("/checkout", e)}>
            Get Lifetime · ${SITE.priceUsd} →
          </a>
          <a className="btn-ghost" href="/download" onClick={(e) => onNavigate("/download", e)}>
            Download for Windows
          </a>
        </div>
      </div>
    </section>
  );
}

function DownloadView({ downloadInfo }) {
  const [os, setOs] = useState("windows");
  const [missingNotice, setMissingNotice] = useState(false);

  const downloadUrl = downloadInfo.downloadUrl || SITE.downloadUrl || "";
  const version = downloadInfo.version || SITE.version || "1.0.0";
  const fileSize = downloadInfo.fileSize || SITE.fileSize || "199 MB";

  return (
    <main className="dl-card">
      <div className="dl-logo-wrap">
        <div className="dl-logo">
          <NeoBrandLogo size={76} />
        </div>
        <span className="dl-badge dl-badge-float">
          <i aria-hidden="true" /> NEO AI
        </span>
      </div>

      <h1 className="dl-title">
        Welcome to the
        <br />
        Experience
      </h1>
      <p className="dl-sub">
        Your sci-fi companion is ready
        <br />
        for activation.
      </p>

      <div className="dl-tabs" role="tablist" aria-label="Operating system">
        <button
          type="button"
          role="tab"
          aria-selected={os === "windows"}
          className={os === "windows" ? "active" : ""}
          onClick={() => setOs("windows")}
        >
          WINDOWS
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={os === "macos"}
          className={os === "macos" ? "active" : ""}
          onClick={() => setOs("macos")}
        >
          MACOS <span className="soon">SOON</span>
        </button>
      </div>

      {os === "windows" ? (
        downloadUrl ? (
          <a
            className="dl-cta"
            href={downloadUrl}
            onClick={() => trackStoreEvent("download_click", { path: "/download", label: `Windows v${version}` })}
          >
            <WindowsIcon />
            <span>DOWNLOAD FOR WINDOWS</span>
            <span aria-hidden="true">↓</span>
          </a>
        ) : (
          <button type="button" className="dl-cta" onClick={() => setMissingNotice(true)}>
            <WindowsIcon />
            <span>DOWNLOAD FOR WINDOWS</span>
            <span aria-hidden="true">↓</span>
          </button>
        )
      ) : (
        <div className="dl-cta off">MACOS BUILD COMING SOON</div>
      )}

      {missingNotice && !downloadUrl && (
        <p className="dl-note">
          Installer URL is not set yet. Upload <code>NEO.Setup.{version}.exe</code> and configure{" "}
          <code>NEO_DOWNLOAD_URL</code>.
        </p>
      )}

      <p className="dl-meta">
        <span><i aria-hidden="true" /> {fileSize}</span>
        <span><i aria-hidden="true" /> VERSION {version}</span>
        <span><i aria-hidden="true" /> WIN 10/11 x64</span>
      </p>
    </main>
  );
}

function BlogView() {
  return (
    <section className="page-block">
      <div className="hero-center">
        <span className="kicker-pill">▤ BLOG</span>
        <h1 className="display-hero">
          Field notes from <span className="fade-span">the</span>
          <br />
          <span className="fade-span">future of desktops.</span>
        </h1>
        <p className="hero-sub">
          Honest guides and comparisons on AI companions, talking to your PC, and sci-fi desktops. Written by the team building NEO AI.
        </p>
      </div>

      <div className="cards-grid">
        {BLOG_POSTS.map((post) => (
          <article key={post.title} className="glass-card">
            <div className="card-meta-row">
              <span className="card-tag">{post.tag}</span>
              <span className="muted">{post.readTime}</span>
            </div>
            <h3>{post.title}</h3>
            <p className="muted">{post.excerpt}</p>
            <ul className="card-bullets">
              {post.points.map((pt) => (
                <li key={pt}>{pt}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

function GuideView({ onNavigate }) {
  return (
    <section className="page-block">
      <div className="hero-center">
        <span className="kicker-pill">📖 USER GUIDE</span>
        <h1 className="display-hero">
          Up and running
          <br />
          <span className="fade-span">in five minutes.</span>
        </h1>
        <p className="hero-sub">
          From download to your first voice command — everything you need to bring your desktop to life, explained step by step.
        </p>
      </div>

      <div className="guide-layout">
        <aside className="guide-nav" aria-label="Guide sections">
          <p className="guide-nav-title">ON THIS PAGE</p>
          {GUIDE_SECTIONS.map((sec, idx) => (
            <a key={sec.id} href={`#${sec.id}`} className={idx === 0 ? "active" : ""}>
              {sec.label}
            </a>
          ))}
        </aside>

        <div className="guide-content">
          <section id="quick-start" className="guide-section">
            <span className="kicker-pill">✦ QUICK START</span>
            <h2>Four steps to NEO AI.</h2>
            <p className="muted">No technical knowledge required. If you can install a game, you can install NEO AI.</p>

            <div className="steps-grid">
              <article className="glass-card">
                <div className="step-head">
                  <span className="step-ico">↓</span>
                  <span className="step-num">STEP 1</span>
                </div>
                <h3>Download the installer</h3>
                <p className="muted">
                  Grab the latest NEO AI setup for Windows from the official download page.
                </p>
                <a className="card-link gold" href="/download" onClick={(e) => onNavigate("/download", e)}>
                  Go to Downloads →
                </a>
              </article>

              <article className="glass-card">
                <div className="step-head">
                  <span className="step-ico">✦</span>
                  <span className="step-num">STEP 2</span>
                </div>
                <h3>Run the setup</h3>
                <p className="muted">
                  Double-click <code>NEO.Setup.{SITE.version}.exe</code> and follow the on-screen steps. Takes about two minutes.
                </p>
              </article>

              <article id="activation" className="glass-card">
                <div className="step-head">
                  <span className="step-ico">🔑</span>
                  <span className="step-num">STEP 3</span>
                </div>
                <h3>Sign in & Activate Lifetime</h3>
                <p className="muted">
                  Sign in with your Google account in NEO, then pay ${SITE.priceUsd} via NOWPayments or redeem a key from our team.
                </p>
                <a className="card-link gold" href="/checkout" onClick={(e) => onNavigate("/checkout", e)}>
                  Buy Lifetime ($40) →
                </a>
              </article>

              <article id="commands" className="glass-card">
                <div className="step-head">
                  <span className="step-ico">🎙</span>
                  <span className="step-num">STEP 4</span>
                </div>
                <h3>Start talking to NEO</h3>
                <p className="muted">
                  Add your AI API key inside Settings, connect your phone remote if desired, and speak your first command.
                </p>
              </article>
            </div>
          </section>

          <section id="requirements" className="guide-card-row">
            <article className="glass-card">
              <h3>System Requirements</h3>
              <p className="muted">Windows 10 or Windows 11 (64-bit), working microphone, 4 GB RAM minimum, and internet access for voice/API calls.</p>
            </article>
            <article id="installation" className="glass-card">
              <h3>Windows SmartScreen Notice</h3>
              <p className="muted">If Windows Defender SmartScreen appears on first launch, click <strong>More info → Run anyway</strong> to run the installer.</p>
            </article>
          </section>

          <section id="troubleshooting" className="guide-card-row">
            <article className="glass-card">
              <h3>Troubleshooting & Device Moves</h3>
              <p className="muted">Need to switch PCs? Use <strong>Deactivate this PC</strong> in NEO Settings or the Activation screen to free one of your 3 Lifetime PC slots.</p>
            </article>
            <article id="get-help" className="glass-card">
              <h3>Get Help</h3>
              <p className="muted">Need help installing or activating? Contact us directly on Telegram anytime.</p>
              <a className="card-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
                Message {SITE.telegramHandle} ↗
              </a>
            </article>
          </section>
        </div>
      </div>
    </section>
  );
}

function ContactView() {
  return (
    <section className="page-block">
      <div className="hero-center">
        <span className="kicker-pill">🎧 CONTACT</span>
        <h1 className="display-hero">
          Talk to a human.
          <br />
          <span className="fade-span">Not a ticket system.</span>
        </h1>
        <p className="hero-sub">
          Support is part of the product. Whichever channel you pick, you&apos;ll be talking directly to the people who build NEO AI.
        </p>
      </div>

      <div className="cards-grid">
        <article className="glass-card contact-card">
          <span className="contact-ico blue">
            <TelegramIcon size={18} />
          </span>
          <h3>Telegram Channel</h3>
          <p className="muted">
            Sales questions, setup help, updates, and direct chat — real human support on Telegram.
          </p>
          <a className="contact-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
            {SITE.telegramHandle} ↗
          </a>
          <span className="contact-foot">DIRECT TELEGRAM: T.ME/MR_DEVIL_1999</span>
        </article>

        <article className="glass-card contact-card">
          <span className="contact-ico green">✓</span>
          <h3>Payment Confirmation</h3>
          <p className="muted">
            Paid via NOWPayments ($40) or requesting a manual key? Send your order ID / screenshot and Google account email.
          </p>
          <a className="contact-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
            Send your screenshot on Telegram ↗
          </a>
          <span className="contact-foot">INSTANT NOWPAYMENTS IPN OR MANUAL ADMIN ACTIVATION</span>
        </article>

        <article className="glass-card contact-card">
          <span className="contact-ico gold">🎧</span>
          <h3>Existing Customers</h3>
          <p className="muted">
            Already own NEO AI? Reach out with your Google email for activation help, PC slot resets, or updates.
          </p>
          <a className="contact-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
            Get support on Telegram ↗
          </a>
          <span className="contact-foot">HELP WITH YOUR ACCESS AND ACCOUNT</span>
        </article>
      </div>
    </section>
  );
}

function CheckoutView({
  priceUsd,
  nowpaymentsEnabled,
  paymentsReady,
  session,
  entitlement,
  authBusy,
  onGoogleLogin,
  onSignOut,
  onRefreshToken,
  onNavigate,
}) {
  const params = new URLSearchParams(window.location.search);
  const initialOrderId = params.get("order_id") || "";
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [orderStatus, setOrderStatus] = useState(null);
  const signedInEmail = session?.user?.email || "";

  useEffect(() => {
    if (!initialOrderId) return undefined;
    let active = true;
    const poll = () => {
      fetch(`/v1/payments/status/${encodeURIComponent(initialOrderId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (active && d?.ok) setOrderStatus(d);
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [initialOrderId]);

  const submitCheckout = async (e) => {
    e.preventDefault();
    setError("");
    if (!session?.access_token) {
      setError("Sign in with your Google account first.");
      return;
    }
    if (!agreed) {
      setError("Please check the confirmation box below before continuing.");
      return;
    }
    setSubmitting(true);
    try {
      const attempt = async (accessToken) =>
        fetch("/v1/payments/nowpayments/create", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ agreed }),
        });

      let token = session.access_token;
      let resp = await attempt(token);
      if (resp.status === 401 && onRefreshToken) {
        const refreshed = await onRefreshToken();
        if (refreshed) {
          token = refreshed;
          resp = await attempt(token);
        }
      }
      if (resp.status === 401) {
        await onSignOut?.();
        setError("Your Google session expired or was signed out elsewhere. Please click Continue with Google above to sign in again.");
        return;
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.ok || !data?.invoiceUrl) {
        const msg = data?.message || "Could not start NOWPayments checkout right now.";
        trackStoreEvent("checkout_error", { path: "/checkout", label: msg, email: signedInEmail });
        setError(msg);
        return;
      }
      trackStoreEvent("checkout_start", { path: "/checkout", label: data.orderId || "Checkout redirect", email: signedInEmail });
      window.location.href = data.invoiceUrl;
    } catch {
      trackStoreEvent("checkout_error", { path: "/checkout", label: "Network error", email: signedInEmail });
      setError("Network error starting checkout. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="pay-shell">
      {initialOrderId ? (
        <div className="pay-card">
          <div className="pay-header">
            <div>
              <p className="pay-kicker">ORDER STATUS</p>
              <h1>{orderStatus?.granted ? "Lifetime Activated" : "Confirming Crypto Payment"}</h1>
              <p className="muted">Order ID: <code>{initialOrderId}</code></p>
            </div>
            <div className="pay-plan-pill">
              <span>SELECTED PLAN</span>
              <strong>NEO AI Lifetime · ${orderStatus?.amountUsd || priceUsd}</strong>
            </div>
          </div>

          {orderStatus?.granted ? (
            <div className="pay-success-box">
              <h3>Your Lifetime License is Active!</h3>
              <p>
                Open NEO AI on your Windows PC, sign in with Google, and click{" "}
                <strong>Activate Existing Plan on This Device</strong>.
              </p>
              <div style={{ marginTop: 18 }}>
                <button
                  type="button"
                  className="dl-cta"
                  onClick={(e) => onNavigate("/download", e)}
                >
                  <WindowsIcon />
                  <span>DOWNLOAD NEO FOR WINDOWS</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="pay-panel">
              <p>
                Current status: <strong>{orderStatus?.rawStatus || orderStatus?.status || "waiting"}</strong>.
                This page refreshes automatically every 4 seconds once confirmations complete.
              </p>
            </div>
          )}
        </div>
      ) : entitlement?.entitled ? (
        <div className="pay-card">
          <div className="pay-header">
            <div>
              <p className="pay-kicker">LICENSE ACTIVE</p>
              <h1>You already own NEO AI Lifetime</h1>
              <p className="muted">Signed in as <strong>{signedInEmail}</strong> (up to {entitlement.maxDevices || 3} Windows PCs).</p>
            </div>
            <div className="pay-plan-pill">
              <span>STATUS</span>
              <strong>✓ LIFETIME ACTIVE</strong>
            </div>
          </div>
          <div className="pay-success-box">
            <h3>Ready to use NEO AI on Windows</h3>
            <p>
              Download NEO below, sign in with <strong>{signedInEmail}</strong>, and click{" "}
              <strong>Activate Existing Plan on This Device</strong>.
            </p>
            <div style={{ marginTop: 18 }}>
              <button type="button" className="dl-cta" onClick={(e) => onNavigate("/download", e)}>
                <WindowsIcon />
                <span>DOWNLOAD NEO FOR WINDOWS</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <form className="pay-card" onSubmit={submitCheckout}>
          <div className="pay-header">
            <div>
              <p className="pay-kicker">PAYMENT METHOD</p>
              <h1>Complete your secure transaction</h1>
              <p className="muted">Pay ${priceUsd} once in crypto via NOWPayments. Zero recurring fees.</p>
            </div>
            <div className="pay-plan-pill">
              <span>SELECTED PLAN</span>
              <strong>NEO AI Lifetime — One-time payment · ${priceUsd}</strong>
            </div>
          </div>

          <div className="pay-method-bar">
            <div className="pay-method active">
              <strong>NOWPayments Crypto</strong>
              <span>USDT · BTC · ETH · BNB · SOL · 200+ coins</span>
            </div>
          </div>

          <div className="pay-grid">
            <div className="pay-panel">
              {signedInEmail ? (
                <>
                  <span className="pay-tag">Instant activation</span>
                  <p className="muted">
                    Your access is enabled automatically on this verified Google account as soon as NOWPayments confirms payment.
                  </p>
                  <p className="pay-label">ACCESS WILL BE ACTIVATED ON</p>
                  <div className="pay-verified-email">
                    <strong>{signedInEmail}</strong>
                    <button type="button" className="pay-switch-btn" onClick={onSignOut}>
                      Switch account
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="pay-tag warn">Step 1 · Google Sign-In</span>
                  <p className="muted" style={{ marginBottom: 14 }}>
                    Sign in with Google first so your Lifetime license activates directly on the exact Gmail you use inside NEO AI.
                  </p>
                  <button
                    type="button"
                    className="pay-google-btn"
                    disabled={authBusy}
                    onClick={() => onGoogleLogin("/checkout")}
                  >
                    <GoogleIcon />
                    <span>{authBusy ? "Redirecting to Google..." : "Continue with Google"}</span>
                  </button>
                </>
              )}

              {paymentsReady === false && (
                <p className="pay-warn">
                  Database migration pending: run <code>002_lifetime_only_and_nowpayments.sql</code> in Supabase SQL Editor.
                </p>
              )}
              {nowpaymentsEnabled === false && (
                <p className="pay-warn">
                  NOWPayments API keys are not set on Render yet. Message{" "}
                  <a href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">{SITE.telegramHandle}</a> for manual activation.
                </p>
              )}
            </div>

            <div className="pay-panel">
              <p className="pay-kicker" style={{ marginBottom: 12 }}>HOW IT WORKS</p>
              <ol className="pay-steps">
                <li>Sign in with your Google account</li>
                <li>Pay ${priceUsd} securely via NOWPayments crypto checkout</li>
                <li>Your Lifetime license activates automatically on confirmation</li>
                <li>Open NEO on Windows and sign in — that&apos;s it</li>
              </ol>
            </div>
          </div>

          <label className="pay-agree">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
            />
            <span>
              I understand NEO AI Lifetime (${priceUsd} one-time) unlocks the Windows desktop app on up to 3 PCs and uses my own AI API keys.
            </span>
          </label>

          {error && <p className="pay-error">{error}</p>}

          <div className="pay-footer">
            <span className="muted">
              Need help?{" "}
              <a className="inline-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
                Telegram {SITE.telegramHandle}
              </a>
            </span>
            <button type="submit" className="pay-submit" disabled={submitting || !signedInEmail}>
              {!signedInEmail
                ? "Sign in with Google to pay →"
                : submitting
                  ? "Starting NOWPayments..."
                  : `Pay $${priceUsd} with NOWPayments →`}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}

export default function Store() {
  const [planConfig, setPlanConfig] = useState({
    lifetimePriceUsd: SITE.priceUsd || 40,
    nowpaymentsEnabled: null,
    paymentsReady: true,
    maxDevices: 3,
  });
  const [downloadInfo, setDownloadInfo] = useState({ downloadUrl: "", version: "", fileSize: "" });
  const [page, setPage] = useState(() => pageFromPath(window.location.pathname));
  const [supabase, setSupabase] = useState(null);
  const [session, setSession] = useState(null);
  const [entitlement, setEntitlement] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    const onPop = () => setPage(pageFromPath(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    let link = document.querySelector("link[rel~='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = neoLogo;
  }, []);

  useEffect(() => {
    let sub;
    (async () => {
      try {
        const pub = await loadPublicConfig();
        if (!pub?.configured) return;
        const client = getSupabaseClient(pub);
        setSupabase(client);
        const { data } = await client.auth.getSession();
        setSession(data.session || null);
        const listener = client.auth.onAuthStateChange((_ev, nextSession) => {
          setSession(nextSession || null);
        });
        sub = listener.data?.subscription;
      } catch {
        /* ignore auth init error on store */
      }
    })();
    return () => sub?.unsubscribe?.();
  }, []);

  const refreshStoreToken = async () => {
    if (!supabase) return "";
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session?.access_token) {
        setSession(data.session);
        return data.session.access_token;
      }
    } catch {
      /* ignore refresh failure */
    }
    return "";
  };

  useEffect(() => {
    if (!session?.access_token) {
      setEntitlement(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        let r = await fetch("/v1/account/entitlement", {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (r.status === 401 && supabase) {
          const fresh = await refreshStoreToken();
          if (fresh) {
            r = await fetch("/v1/account/entitlement", {
              headers: { Authorization: `Bearer ${fresh}` },
            });
          } else if (!cancelled) {
            await supabase.auth.signOut({ scope: "local" }).catch(() => {});
            setSession(null);
            setEntitlement(null);
            return;
          }
        }
        const d = r.ok ? await r.json().catch(() => null) : null;
        if (!cancelled && d?.ok) setEntitlement(d);
      } catch {
        /* ignore entitlement fetch error */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session?.access_token, supabase]);

  useEffect(() => {
    fetch("/v1/plans")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        const life = (d.plans || []).find((x) => x.code === "lifetime");
        setPlanConfig({
          lifetimePriceUsd: Number(d.lifetimePriceUsd) || SITE.priceUsd || 40,
          nowpaymentsEnabled: typeof d.nowpaymentsEnabled === "boolean" ? d.nowpaymentsEnabled : null,
          paymentsReady: typeof d.paymentsReady === "boolean" ? d.paymentsReady : true,
          maxDevices: life?.max_devices || 3,
        });
      })
      .catch(() => {});
    fetch("/v1/download")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        setDownloadInfo({
          downloadUrl: d.downloadUrl || "",
          version: d.version || "",
          fileSize: d.fileSize || "",
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    trackStoreEvent("pageview", {
      path: window.location.pathname || "/",
      label: `Store · ${page}`,
      email: session?.user?.email || "",
    });
  }, [page]);

  const handleGoogleLogin = async (returnPath = "/checkout") => {
    if (!supabase) return;
    setAuthBusy(true);
    trackStoreEvent("google_signin_click", { path: returnPath, label: "Google Sign-In" });
    try {
      try {
        localStorage.setItem("neo-oauth-return", returnPath);
      } catch { /* ignore */ }
      await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await supabase?.auth.signOut({ scope: "local" }).catch(() => {});
    setSession(null);
    setEntitlement(null);
  };

  const navigate = (path, e) => {
    if (e) e.preventDefault();
    if (window.location.pathname !== path) {
      window.history.pushState(null, "", path);
    }
    setPage(pageFromPath(path));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const version = downloadInfo.version || SITE.version;
  const fileSize = downloadInfo.fileSize || SITE.fileSize;

  return (
    <div className="cosmos-shell">
      <Navbar
        currentPage={page}
        session={session}
        entitlement={entitlement}
        authBusy={authBusy}
        onGoogleLogin={handleGoogleLogin}
        onSignOut={handleSignOut}
        onNavigate={navigate}
      />

      <div className="wrap">
        {page === "home" && (
          <>
            <section className="hero-split">
              <div className="hero-left">
                <span className="kicker-pill">✦ NEO AI · WINDOWS DESKTOP</span>
                <h1 className="display-hero left">
                  Say it.
                  <br />
                  <span className="fade-span">NEO does it.</span>
                </h1>
                <p className="hero-sub left">
                  Your sci-fi AI desktop companion for Windows with live voice, automation, and a phone remote screen.
                </p>
                <div className="story-actions left">
                  <a className="btn-light" href="/download" onClick={(e) => navigate("/download", e)}>
                    Get NEO for Windows
                  </a>
                  <a className="btn-ghost" href="/checkout" onClick={(e) => navigate("/checkout", e)}>
                    Get Lifetime · ${planConfig.lifetimePriceUsd} →
                  </a>
                </div>
                <p className="muted" style={{ marginTop: 14 }}>
                  Version {version} · {fileSize} · Windows 10/11 ·{" "}
                  <a className="inline-link" href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
                    Telegram {SITE.telegramHandle}
                  </a>
                </p>
              </div>
              <div className="hero-logo-stage">
                <div className="orb" aria-hidden="true">
                  <svg viewBox="0 0 400 400">
                    <path d="M200 10L365 105V295L200 390L35 295V105Z" fill="#0d1324" stroke="#a78bfa" strokeWidth="4" />
                  </svg>
                  <div className="bars">
                    {[70, 120, 180, 120, 70].map((h, i) => (
                      <i key={i} style={{ height: h, animationDelay: `${i * 0.15}s` }} />
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <LifetimePricingSection
              priceUsd={planConfig.lifetimePriceUsd}
              maxDevices={planConfig.maxDevices}
              onNavigate={navigate}
            />

            <section id="faq" className="faq-block">
              <h2>Questions</h2>
              {SITE.faq.map(([q, a]) => (
                <details key={q}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </section>
          </>
        )}

        {page === "about" && <AboutBlock onNavigate={navigate} />}
        {page === "pricing" && (
          <LifetimePricingSection
            priceUsd={planConfig.lifetimePriceUsd}
            maxDevices={planConfig.maxDevices}
            onNavigate={navigate}
          />
        )}
        {page === "download" && <DownloadView downloadInfo={downloadInfo} />}
        {page === "blog" && <BlogView />}
        {page === "guide" && <GuideView onNavigate={navigate} />}
        {page === "contact" && <ContactView />}
        {page === "checkout" && (
          <CheckoutView
            priceUsd={planConfig.lifetimePriceUsd}
            nowpaymentsEnabled={planConfig.nowpaymentsEnabled}
            paymentsReady={planConfig.paymentsReady}
            session={session}
            entitlement={entitlement}
            authBusy={authBusy}
            onGoogleLogin={handleGoogleLogin}
            onSignOut={handleSignOut}
            onRefreshToken={refreshStoreToken}
            onNavigate={navigate}
          />
        )}

        <footer className="store-footer">
          <span>© NEO AI · Windows Desktop Companion</span>
          <div className="footer-links">
            <a href="/about" onClick={(e) => navigate("/about", e)}>About</a>
            <a href="/pricing" onClick={(e) => navigate("/pricing", e)}>Pricing</a>
            <a href="/download" onClick={(e) => navigate("/download", e)}>Download</a>
            <a href="/guide" onClick={(e) => navigate("/guide", e)}>Guide</a>
            <a href="/contact" onClick={(e) => navigate("/contact", e)}>Contact</a>
            <a href={SITE.telegramUrl} target="_blank" rel="noopener noreferrer">
              Telegram {SITE.telegramHandle} ↗
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
}
