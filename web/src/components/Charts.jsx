import React from "react";

const HUES = ["var(--a)", "var(--c2)", "var(--c3)", "var(--c4)"];

export function WaveMark({ size = 30 }) {
  const h = [6, 14, 22, 12, 18, 8, 15];
  return (
    <svg className="wavemark" width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      {h.map((v, i) => (
        <rect key={i} x={2 + i * 3.6} y={14 - v / 2} width="2.2" height={v} rx="1.1" style={{ animationDelay: `${i * 0.12}s` }} />
      ))}
    </svg>
  );
}

export function Donut({ data, size = 132 }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  const r = 44;
  const C = 2 * Math.PI * r;
  let off = 0;
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Subscriptions by plan">
      <circle cx="60" cy="60" r={r} className="donut-track" />
      {total > 0 &&
        data.map((d, i) => {
          const len = (d.value / total) * C;
          const el = (
            <circle key={d.label} cx="60" cy="60" r={r} className="donut-seg" stroke={HUES[i % HUES.length]}
              strokeDasharray={`${Math.max(len - 3, 0)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 60 60)" />
          );
          off += len;
          return el;
        })}
      <text x="60" y="58" textAnchor="middle" className="donut-n">{total}</text>
      <text x="60" y="74" textAnchor="middle" className="donut-l">active</text>
    </svg>
  );
}

export function OutcomeBar({ items }) {
  const tally = { success: 0, denied: 0, error: 0 };
  items.forEach((l) => { tally[l.outcome] = (tally[l.outcome] || 0) + 1; });
  const total = items.length || 1;
  return (
    <div>
      <div className="obar" role="img" aria-label="Recent sign-in outcomes">
        <i className="ok" style={{ width: `${(tally.success / total) * 100}%` }} />
        <i className="warn" style={{ width: `${(tally.denied / total) * 100}%` }} />
        <i className="bad" style={{ width: `${(tally.error / total) * 100}%` }} />
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <span className="badge badge-ok">{tally.success} allowed</span>
        <span className="badge badge-warn">{tally.denied} denied</span>
        <span className="badge badge-danger">{tally.error} errors</span>
      </div>
    </div>
  );
}
