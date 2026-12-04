import React, { useEffect, useState } from "react";
import { SITE } from "./config";

const FEATURES = [
  ["Talk to it", "Speak naturally and NEO answers in voice."],
  ["Desktop app", "A dedicated NEO interface on your Windows PC."],
  ["Phone remote", "Reach NEO from your phone with call-style controls."],
];

const STEPS = [
  ["1. Buy Lifetime ($40)", "Enter your Google email and pay once via NOWPayments."],
  ["2. Download NEO", "Install the Windows desktop app and sign in with Google."],
  ["3. Instant Unlock", "Your Lifetime license activates automatically on up to 3 PCs."],
];

const LIFETIME_PERKS = [
  "All future NEO AI updates included",
  "New features delivered automatically",
  "Use it on up to 3 Windows PCs",
  "Bring your own AI API keys — zero monthly fees",
  "Instant automatic activation via NOWPayments",
];

function isDownloadPath(pathname) {
  return /^\/(?:store\/)?download\/?$/.test(pathname || "");
}

function isCheckoutPath(pathname) {
  return /^\/(?:store\/)?checkout\/?$/.test(pathname || "");
}

function Logo({ size = 40 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true">
      <path d="M512 146L830 329V695L512 877L194 695V329Z" fill="none" stroke="#a78bfa" strokeWidth="40" strokeLinejoin="round" />
      <path d="M366 450V574M439 384V640M512 329V695M585 384V640M658 450V574" stroke="#e9d5ff" strokeWidth="44" strokeLinecap="round" />
    </svg>
  );
}

function WindowsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 5.5L10.5 4.4V11.5H3V5.5ZM11.5 4.2L21 2.8V11.5H11.5V4.2ZM3 12.5H10.5V19.6L3 18.5V12.5ZM11.5 12.5H21V21.2L11.5 19.8V12.5Z" />
    </svg>
  );
}

function DownloadPage({ downloadInfo, onBack }) {
  const [os, setOs] = useState("windows");
  const [missingNotice, setMissingNotice] = useState(false);

  const downloadUrl = downloadInfo.downloadUrl || SITE.downloadUrl || "";
  const version = downloadInfo.version || SITE.version || "1.0.0";
  const fileSize = downloadInfo.fileSize || SITE.fileSize || "199 MB";

  return (
    <div className="dl-shell">
      <div className="dl-top">
        <a
          className="dl-back"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onBack();
          }}
        >
          ← Back to store
        </a>
      </div>

      <main className="dl-card">
        <div className="dl-logo-wrap">
          <div className="dl-logo">
            <Logo size={68} />
          </div>
          <span className="dl-badge dl-badge-float">
            <i aria-hidden="true" /> NEO AI
          </span>
        </div>

        <h1>
          Welcome to the
          <br />
          Experience
        </h1>
        <p className="dl-sub">
          Your personal AI companion is ready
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
            <a className="dl-cta" href={downloadUrl}>
              <WindowsIcon />
              <span>DOWNLOAD FOR WINDOWS</span>
              <span aria-hidden="true">↓</span>
            </a>
          ) : (
            <button
              type="button"
              className="dl-cta"
              onClick={() => setMissingNotice(true)}
            >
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
            Installer link not set yet. Upload <code>NEO Setup {version}.exe</code> (for example to GitHub Releases) and set{" "}
            <code>NEO_DOWNLOAD_URL</code> in Render or <code>downloadUrl</code> in <code>web/store/config.js</code>.
          </p>
        )}

        <p className="dl-meta">
          <span><i aria-hidden="true" /> {fileSize}</span>
          <span><i aria-hidden="true" /> VERSION {version}</span>
          <span><i aria-hidden="true" /> WIN 10/11 x64</span>
        </p>
      </main>
    </div>
  );
}

function CheckoutPage({ priceUsd, nowpaymentsEnabled, onBack, onOpenDownload }) {
  const params = new URLSearchParams(window.location.search);
  const initialOrderId = params.get("order_id") || "";
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [orderStatus, setOrderStatus] = useState(null);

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
    if (!email.trim() || !email.includes("@")) {
      setError("Enter the Google email address you use to sign in to NEO AI.");
      return;
    }
    if (!agreed) {
      setError("Please check the confirmation box below before continuing.");
      return;
    }
    setSubmitting(true);
    try {
      const resp = await fetch("/v1/payments/nowpayments/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase(), agreed }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.ok || !data?.invoiceUrl) {
        setError(data?.message || "Could not start NOWPayments checkout right now.");
        return;
      }
      window.location.href = data.invoiceUrl;
    } catch {
      setError("Network error starting checkout. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dl-shell">
      <div className="dl-top">
        <a
          className="dl-back"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onBack();
          }}
        >
          ← Back to store
        </a>
        <span className="dl-badge">
          <i aria-hidden="true" /> NOWPAYMENTS
        </span>
      </div>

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
                <div className="actions" style={{ marginTop: 18 }}>
                  <button type="button" className="dl-cta" onClick={onOpenDownload}>
                    <WindowsIcon />
                    <span>DOWNLOAD NEO FOR WINDOWS</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="pay-panel">
                <p>
                  Current status: <strong>{orderStatus?.rawStatus || orderStatus?.status || "waiting"}</strong>.
                  This page checks automatically every 4 seconds once blockchain confirmations finish.
                </p>
              </div>
            )}
          </div>
        ) : (
          <form className="pay-card" onSubmit={submitCheckout}>
            <div className="pay-header">
              <div>
                <p className="pay-kicker">PAYMENT METHOD</p>
                <h1>Complete your transaction</h1>
                <p className="muted">Pay once in crypto via NOWPayments. Zero recurring charges.</p>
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
                <span className="pay-tag">Instant activation</span>
                <p className="muted">
                  Your Lifetime access enables automatically on your Google account once NOWPayments confirms payment.
                </p>
                <label className="pay-label" htmlFor="checkout-email">
                  ACCESS WILL BE ACTIVATED ON (GOOGLE EMAIL)
                </label>
                <input
                  id="checkout-email"
                  type="email"
                  required
                  className="pay-input"
                  placeholder="your.email@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                {nowpaymentsEnabled === false && (
                  <p className="pay-warn">
                    NOWPayments checkout is waiting for server API keys in Render environment variables.
                  </p>
                )}
              </div>

              <div className="pay-panel">
                <p className="pay-kicker" style={{ marginBottom: 12 }}>HOW IT WORKS</p>
                <ol className="pay-steps">
                  <li>Enter the Google account email you use in NEO AI</li>
                  <li>Pay ${priceUsd} securely on NOWPayments multi-coin checkout</li>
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
                I understand NEO AI Lifetime (${priceUsd} one-time) unlocks the desktop app on up to 3 Windows PCs
                and uses my own AI API keys.
              </span>
            </label>

            {error && <p className="pay-error">{error}</p>}

            <div className="pay-footer">
              <span className="muted">
                {SITE.supportEmail ? `Need help? ${SITE.supportEmail}` : "Protected by Ed25519 signed licenses"}
              </span>
              <button type="submit" className="pay-submit" disabled={submitting}>
                {submitting ? "Starting NOWPayments..." : `Pay $${priceUsd} with NOWPayments →`}
              </button>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}

export default function Store() {
  const [planConfig, setPlanConfig] = useState({
    lifetimePriceUsd: SITE.priceUsd || 40,
    nowpaymentsEnabled: null,
    maxDevices: 3,
  });
  const [downloadInfo, setDownloadInfo] = useState({ downloadUrl: "", version: "", fileSize: "" });
  const [view, setView] = useState(() => {
    if (isDownloadPath(window.location.pathname)) return "download";
    if (isCheckoutPath(window.location.pathname)) return "checkout";
    return "store";
  });

  useEffect(() => {
    const onPop = () => {
      if (isDownloadPath(window.location.pathname)) setView("download");
      else if (isCheckoutPath(window.location.pathname)) setView("checkout");
      else setView("store");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    fetch("/v1/plans")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        const life = (d.plans || []).find((x) => x.code === "lifetime");
        setPlanConfig({
          lifetimePriceUsd: Number(d.lifetimePriceUsd) || SITE.priceUsd || 40,
          nowpaymentsEnabled: typeof d.nowpaymentsEnabled === "boolean" ? d.nowpaymentsEnabled : null,
          maxDevices: life?.max_devices || 3,
        });
      })
      .catch(() => {});
    fetch("/v1/download")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.ok && setDownloadInfo({
        downloadUrl: d.downloadUrl || "",
        version: d.version || "",
        fileSize: d.fileSize || "",
      }))
      .catch(() => {});
  }, []);

  const openDownload = (e) => {
    if (e) e.preventDefault();
    if (!isDownloadPath(window.location.pathname)) {
      window.history.pushState(null, "", "/download");
    }
    setView("download");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openCheckout = (e) => {
    if (e) e.preventDefault();
    if (!isCheckoutPath(window.location.pathname)) {
      window.history.pushState(null, "", "/checkout");
    }
    setView("checkout");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openStore = () => {
    if (window.location.pathname !== "/") {
      window.history.pushState(null, "", "/");
    }
    setView("store");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (view === "download") {
    return <DownloadPage downloadInfo={downloadInfo} onBack={openStore} />;
  }
  if (view === "checkout") {
    return (
      <CheckoutPage
        priceUsd={planConfig.lifetimePriceUsd}
        nowpaymentsEnabled={planConfig.nowpaymentsEnabled}
        onBack={openStore}
        onOpenDownload={openDownload}
      />
    );
  }

  const version = downloadInfo.version || SITE.version;
  const fileSize = downloadInfo.fileSize || SITE.fileSize;
  const meta = [version && `Version ${version}`, fileSize, "Windows 10/11"].filter(Boolean).join(" · ");

  return (
    <div className="wrap">
      <header>
        <a className="brand" href="#top"><Logo /> NEO AI</a>
        <nav>
          <a href="#features">Features</a>
          <a href="#steps">How it works</a>
          <a href="#faq">FAQ</a>
          <a href="/download" onClick={openDownload}>Download</a>
          <a className="btn solid" href="/checkout" onClick={openCheckout}>Buy Lifetime · ${planConfig.lifetimePriceUsd}</a>
        </nav>
      </header>

      <section className="hero" id="top">
        <div>
          <h1>Say it.<br /><span>NEO does it.</span></h1>
          <p className="lead">A personal voice assistant for your Windows PC, with a companion screen on your phone.</p>
          <div className="actions">
            <a className="btn solid" href="/download" onClick={openDownload}>Get NEO for Windows</a>
            <a className="btn" href="#pricing">Get Lifetime · ${planConfig.lifetimePriceUsd}</a>
          </div>
          <p className="muted">{meta}</p>
        </div>
        <div className="orb" aria-hidden="true">
          <svg viewBox="0 0 400 400"><path d="M200 10L365 105V295L200 390L35 295V105Z" fill="#111a2e" stroke="#a78bfa" strokeWidth="4" /></svg>
          <div className="bars">{[70, 120, 180, 120, 70].map((h, i) => <i key={i} style={{ height: h, animationDelay: `${i * 0.15}s` }} />)}</div>
        </div>
      </section>

      <section id="features">
        <h2>One assistant, two screens</h2>
        <div className="grid">{FEATURES.map(([t, d]) => <article className="card" key={t}><h3>{t}</h3><p>{d}</p></article>)}</div>
      </section>

      <section id="steps">
        <h2>Running in three steps</h2>
        <div className="grid">{STEPS.map(([t, d]) => <article className="step" key={t}><h3>{t}</h3><p>{d}</p></article>)}</div>
      </section>

      <section id="pricing" className="lifetime-section">
        <article className="lifetime-card">
          <div className="lifetime-top">
            <span className="lifetime-label">LIFETIME · NEO AI</span>
            <span className="lifetime-badge">BEST VALUE</span>
          </div>
          <div className="lifetime-price-row">
            <span className="lifetime-price">${planConfig.lifetimePriceUsd}</span>
            <span className="muted">one-time</span>
          </div>
          <p className="lifetime-sub">∞ No monthly fee. Yours for life.</p>
          <hr className="lifetime-div" />
          <p className="lifetime-kicker">WHAT YOU GET</p>
          <ul className="lifetime-list">
            {LIFETIME_PERKS.map((perk) => (
              <li key={perk}>{perk.replace("3 Windows PCs", `${planConfig.maxDevices} Windows PCs`)}</li>
            ))}
          </ul>
          <a className="lifetime-cta" href="/checkout" onClick={openCheckout}>
            <span>GET LIFETIME</span>
            <span className="lifetime-arrow" aria-hidden="true">→</span>
          </a>
        </article>

        <div className="lifetime-copy">
          <p className="lifetime-kicker">NEO AI · LIFETIME ACCESS</p>
          <h2>Own it for lifetime.</h2>
          <p className="lead">
            Pay ${planConfig.lifetimePriceUsd} once via NOWPayments crypto checkout and use your own AI API keys — no subscriptions, no trials, no limits from us.
          </p>
          {SITE.paymentMethods && <p className="muted">Accepted: {SITE.paymentMethods}</p>}
        </div>
      </section>

      <section id="faq">
        <h2>Questions</h2>
        {SITE.faq.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
      </section>

      <footer className="muted">NEO AI{SITE.supportEmail && ` · ${SITE.supportEmail}`}</footer>
    </div>
  );
}
