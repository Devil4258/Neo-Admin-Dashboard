import React, { useEffect, useState } from "react";
import { SITE } from "./config";

const PLANS = [
  { code: "monthly", name: "Monthly", devices: 2, note: "Billed monthly" },
  { code: "yearly", name: "Yearly", devices: 3, note: "Billed yearly", best: true },
  { code: "lifetime", name: "Lifetime", devices: 3, note: "Pay once" },
];

const FEATURES = [
  ["Talk to it", "Speak naturally and NEO answers in voice."],
  ["Desktop app", "A dedicated NEO interface on your Windows PC."],
  ["Phone remote", "Reach NEO from your phone with call-style controls."],
];

const STEPS = [
  ["1. Order a plan", "Choose a plan and pay."],
  ["2. Get NEO", "Receive your download link and license key."],
  ["3. Activate", "Install, redeem the key and say hello."],
];

function Logo({ size = 40 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true">
      <path d="M512 146L830 329V695L512 877L194 695V329Z" fill="none" stroke="#a78bfa" strokeWidth="40" strokeLinejoin="round" />
      <path d="M366 450V574M439 384V640M512 329V695M585 384V640M658 450V574" stroke="#e9d5ff" strokeWidth="44" strokeLinecap="round" />
    </svg>
  );
}

function orderLink(plan) {
  if (!SITE.supportEmail) return null;
  return `mailto:${SITE.supportEmail}?subject=${encodeURIComponent(`NEO AI order: ${plan}`)}`;
}

export default function Store() {
  const [live, setLive] = useState(null);

  useEffect(() => {
    fetch("/v1/plans")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.ok && setLive(d.plans))
      .catch(() => {});
  }, []);

  // If the server answers, show only active plans with their real device limits.
  const plans = live
    ? PLANS.flatMap((p) => {
        const found = live.find((x) => x.code === p.code);
        return found ? [{ ...p, devices: found.max_devices }] : [];
      })
    : PLANS;

  const meta = [SITE.version && `Version ${SITE.version}`, SITE.fileSize, "Windows 10/11"].filter(Boolean).join(" · ");

  return (
    <div className="wrap">
      <header>
        <a className="brand" href="#top"><Logo /> NEO AI</a>
        <nav>
          <a href="#features">Features</a>
          <a href="#steps">How it works</a>
          <a href="#faq">FAQ</a>
          <a className="btn solid" href="#pricing">Buy NEO</a>
        </nav>
      </header>

      <section className="hero" id="top">
        <div>
          <h1>Say it.<br /><span>NEO does it.</span></h1>
          <p className="lead">A personal voice assistant for your Windows PC, with a companion screen on your phone.</p>
          <div className="actions">
            <a className="btn solid" href="#pricing">Get NEO for Windows</a>
            <a className="btn" href="#steps">See how it works</a>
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

      <section id="pricing">
        <h2>Choose your plan</h2>
        <div className="grid">
          {plans.map((p) => {
            const href = orderLink(p.name);
            return (
              <article className={p.best ? "card best" : "card"} key={p.code}>
                <h3>{p.name}{p.best && " · Recommended"}</h3>
                <p className="price">{SITE.prices[p.code] || "Contact us"}</p>
                <p>Up to {p.devices} PCs. {p.note}.</p>
                {href ? <a className="btn solid" href={href}>Order {p.name.toLowerCase()}</a> : <span className="btn off">Ordering opens soon</span>}
              </article>
            );
          })}
        </div>
        {SITE.paymentMethods && <p className="muted">Payment methods: {SITE.paymentMethods}</p>}
      </section>

      <section id="faq">
        <h2>Questions</h2>
        {SITE.faq.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
      </section>

      <footer className="muted">NEO AI{SITE.supportEmail && ` · ${SITE.supportEmail}`}</footer>
    </div>
  );
}
