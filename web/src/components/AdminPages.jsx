import React, { useEffect, useState } from "react";
import { apiRequest } from "../api";
import { Donut, OutcomeBar } from "./Charts";

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return String(iso);
  }
}

function StatusBadge({ status }) {
  const s = String(status || "").toLowerCase();
  const cls =
    s === "active" || s === "success" || s === "finished" || s === "unused"
      ? "badge-ok"
      : s === "suspended" || s === "paused" || s === "revoked" || s === "redeemed" || s === "pending" || s === "waiting" || s === "confirming"
        ? "badge-warn"
        : "badge-danger";
  return <span className={`badge ${cls}`}>{status}</span>;
}

function ReasonModal({ title, description, confirmLabel = "Confirm", danger = false, onCancel, onSubmit }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setErr("Enter a clear reason (at least 3 characters).");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await onSubmit(reason.trim());
    } catch (e2) {
      setErr(e2?.message || "Action failed.");
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <h3 style={{ marginTop: 0 }}>{title}</h3>
        {description && <p style={{ color: "var(--muted)", fontSize: 13.5 }}>{description}</p>}
        {err && <div className="alert">{err}</div>}
        <form onSubmit={submit}>
          <label style={{ display: "block", fontSize: 13, color: "var(--muted)", marginBottom: 6 }}>
            Audit Reason (required)
          </label>
          <input
            className="input"
            style={{ width: "100%" }}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Manual customer verification / abuse report"
            autoFocus
          />
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
              disabled={busy}
            >
              {busy ? "Saving..." : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function OverviewPage({ token }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    apiRequest("/api/admin/overview", { token })
      .then((res) => setData(res.overview))
      .catch((e) => setErr(e.message));
  }, [token]);

  if (err) return <div className="alert">{err}</div>;
  if (!data) return <p style={{ color: "var(--muted)" }}>Loading overview...</p>;

  const store = data.store || {};

  return (
    <div>
      <div className="grid-cards">
        <div className="card">
          <div className="stat-label">NEO AI Users</div>
          <div className="stat-val">{data.totalCustomers}</div>
        </div>
        <div className="card">
          <div className="stat-label">Active Lifetime</div>
          <div className="stat-val">{data.activeSubscriptions}</div>
        </div>
        <div className="card">
          <div className="stat-label">Active PCs</div>
          <div className="stat-val">{data.activeDevices}</div>
        </div>
        <div className="card">
          <div className="stat-label">Unused Keys</div>
          <div className="stat-val">{data.unusedKeys}</div>
        </div>
      </div>

      <div className="grid-cards">
        <div className="card">
          <div className="stat-label">Store Revenue</div>
          <div className="stat-val">${store.totalRevenueUsd ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Paid Store Orders</div>
          <div className="stat-val">{store.paidOrders ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Pending Checkouts</div>
          <div className="stat-val">{store.pendingOrders ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Live Store Views</div>
          <div className="stat-val">{store.pageViewsTotal ?? 0}</div>
        </div>
      </div>

      <div className="split">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Plans in use</h3>
          {Object.keys(data.activeSubsByPlan || {}).length === 0 ? (
            <p className="empty">No active plans yet. Grant a plan from Customers or issue license keys.</p>
          ) : (
            <div className="row" style={{ gap: 22 }}>
              <Donut data={Object.entries(data.activeSubsByPlan).map(([label, value]) => ({ label, value }))} />
              <ul className="legend">
                {Object.entries(data.activeSubsByPlan).map(([code, n]) => (
                  <li key={code}><i />{code}<b>{n}</b></li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Recent sign-ins</h3>
          <OutcomeBar items={data.recentLogins || []} />
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Recent Login Activity</h3>
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Email</th>
              <th>Outcome</th>
              <th>AAL</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {(data.recentLogins || []).map((l) => (
              <tr key={l.id}>
                <td>{l.subject_type}</td>
                <td className="mono">{l.email_masked || "—"}</td>
                <td><StatusBadge status={l.outcome} /></td>
                <td className="mono">{l.mfa_aal || "—"}</td>
                <td>{fmtDate(l.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function UsersPage({ token, role }) {
  const canEdit = role === "operator" || role === "super_admin";
  const [users, setUsers] = useState([]);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState(null);
  const [grantForm, setGrantForm] = useState(null);
  const [emailGrant, setEmailGrant] = useState({ email: "", max_devices: 3, reason: "" });
  const [statusPrompt, setStatusPrompt] = useState(null);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");

  const load = async () => {
    setErr("");
    try {
      const res = await apiRequest(`/api/admin/users?q=${encodeURIComponent(q)}`, { token });
      setUsers(res.users || []);
    } catch (e) {
      setErr(e.message);
    }
  };

  const openDetail = async (id) => {
    try {
      const detail = await apiRequest(`/api/admin/users/${id}`, { token });
      setSelected(detail);
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => {
    load();
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      {notice && <div className="card" style={{ borderColor: "var(--ok)" }}>{notice}</div>}
      {canEdit && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Activate Lifetime License by Google Email</h3>
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              setErr("");
              setNotice("");
              try {
                await apiRequest("/api/admin/customers/grant-by-email", {
                  token,
                  method: "POST",
                  body: {
                    email: emailGrant.email,
                    max_devices: Number(emailGrant.max_devices || 3),
                    reason: emailGrant.reason,
                  },
                });
                setNotice(`Lifetime license activated for ${emailGrant.email}.`);
                setEmailGrant({ email: "", max_devices: 3, reason: "" });
                await load();
              } catch (e2) {
                setErr(e2.message);
              }
            }}
          >
            <input
              className="input"
              type="email"
              style={{ minWidth: 240 }}
              placeholder="Customer Google email"
              value={emailGrant.email}
              onChange={(e) => setEmailGrant({ ...emailGrant, email: e.target.value })}
              required
            />
            <input
              className="input"
              type="number"
              min={1}
              max={3}
              style={{ width: 120 }}
              placeholder="PCs (1-3)"
              value={emailGrant.max_devices}
              onChange={(e) => setEmailGrant({ ...emailGrant, max_devices: e.target.value })}
            />
            <input
              className="input"
              style={{ minWidth: 220 }}
              placeholder="Audit reason (required)"
              value={emailGrant.reason}
              onChange={(e) => setEmailGrant({ ...emailGrant, reason: e.target.value })}
              required
            />
            <button type="submit" className="btn btn-primary">Activate Lifetime</button>
          </form>
        </div>
      )}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Customers</h3>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              load();
            }}
          >
            <input
              className="input"
              placeholder="Search email..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button type="submit" className="btn">Search</button>
          </form>
        </div>
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Status</th>
              <th>Plan</th>
              <th>Devices</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.email}</td>
                <td><StatusBadge status={u.status} /></td>
                <td>{u.currentSubscription ? `${u.currentSubscription.plan_code} (${u.currentSubscription.status})` : "None"}</td>
                <td>{u.activeDeviceCount ?? 0}</td>
                <td>
                  <button type="button" className="btn btn-sm" onClick={() => openDetail(u.id)}>
                    Inspect
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selected && (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div>
              <h3 style={{ margin: 0 }}>{selected.customer.email}</h3>
              <span className="mono" style={{ color: "var(--muted)" }}>ID: {selected.customer.id}</span>
            </div>
            {canEdit && (
              <div className="row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setGrantForm({ userId: selected.customer.id, plan_code: "lifetime", duration_days: "", max_devices: "", reason: "" })}
                >
                  Grant Lifetime
                </button>
                {selected.customer.status === "active" ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setStatusPrompt({ id: selected.customer.id, status: "suspended" })}
                  >
                    Suspend
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setStatusPrompt({ id: selected.customer.id, status: "active" })}
                  >
                    Restore Active
                  </button>
                )}
              </div>
            )}
          </div>

          <h4>Devices ({selected.devices.length})</h4>
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Platform</th>
                <th>Hash Prefix</th>
                <th>Status</th>
                <th>Last Seen</th>
              </tr>
            </thead>
            <tbody>
              {selected.devices.map((d) => (
                <tr key={d.id}>
                  <td>{d.label}</td>
                  <td>{d.platform}</td>
                  <td className="mono">{String(d.device_hash || "").slice(0, 14)}…</td>
                  <td><StatusBadge status={d.status} /></td>
                  <td>{fmtDate(d.last_seen_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {statusPrompt && (
        <ReasonModal
          title={`${statusPrompt.status === "active" ? "Restore" : "Suspend"} Customer`}
          danger={statusPrompt.status !== "active"}
          onCancel={() => setStatusPrompt(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/users/${statusPrompt.id}/status`, {
              token,
              method: "POST",
              body: { status: statusPrompt.status, reason },
            });
            setStatusPrompt(null);
            await load();
            await openDetail(statusPrompt.id);
          }}
        />
      )}

      {grantForm && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3 style={{ marginTop: 0 }}>Grant or Extend Plan</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest(`/api/admin/users/${grantForm.userId}/grant-plan`, {
                  token,
                  method: "POST",
                  body: {
                    plan_code: grantForm.plan_code,
                    duration_days: grantForm.duration_days || null,
                    max_devices: grantForm.max_devices || null,
                    reason: grantForm.reason,
                  },
                });
                const uid = grantForm.userId;
                setGrantForm(null);
                await load();
                await openDetail(uid);
              }}
            >
              <div style={{ display: "grid", gap: 10 }}>
                <select
                  className="select"
                  value={grantForm.plan_code}
                  onChange={(e) => setGrantForm({ ...grantForm, plan_code: e.target.value })}
                >
                  <option value="lifetime">lifetime</option>
                </select>
                <input
                  className="input"
                  type="number"
                  placeholder="Optional duration override (days)"
                  value={grantForm.duration_days}
                  onChange={(e) => setGrantForm({ ...grantForm, duration_days: e.target.value })}
                />
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={3}
                  placeholder="Optional max devices (1-3)"
                  value={grantForm.max_devices}
                  onChange={(e) => setGrantForm({ ...grantForm, max_devices: e.target.value })}
                />
                <input
                  className="input"
                  placeholder="Audit reason (required)"
                  value={grantForm.reason}
                  onChange={(e) => setGrantForm({ ...grantForm, reason: e.target.value })}
                  required
                />
              </div>
              <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                <button type="button" className="btn" onClick={() => setGrantForm(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Grant Plan</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function PlansPage({ token, role }) {
  const isSuper = role === "super_admin";
  const [plans, setPlans] = useState([]);
  const [edit, setEdit] = useState(null);
  const [err, setErr] = useState("");

  const load = () => {
    apiRequest("/api/admin/plans", { token })
      .then((res) => setPlans(res.plans || []))
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Subscription Plans</h3>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Type</th>
              <th>Days</th>
              <th>Max Devices</th>
              <th>Offline Grace (h)</th>
              <th>Status</th>
              {isSuper && <th>Edit</th>}
            </tr>
          </thead>
          <tbody>
            {plans.filter((p) => p.code === "lifetime" || p.is_active).map((p) => (
              <tr key={p.code}>
                <td className="mono">{p.code}</td>
                <td>{p.name}</td>
                <td>{p.billing_kind}</td>
                <td>{p.duration_days ?? "∞"}</td>
                <td>{p.max_devices}</td>
                <td>{p.offline_grace_hours}</td>
                <td><StatusBadge status={p.is_active ? "active" : "paused"} /></td>
                {isSuper && (
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEdit({ ...p, duration_days: p.duration_days ?? "", reason: "" })}
                    >
                      Edit
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3 style={{ marginTop: 0 }}>Edit Plan: {edit.code}</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest(`/api/admin/plans/${edit.code}`, {
                  token,
                  method: "PUT",
                  body: {
                    name: edit.name,
                    billing_kind: edit.billing_kind,
                    duration_days: edit.duration_days === "" ? null : Number(edit.duration_days),
                    max_devices: Number(edit.max_devices),
                    offline_grace_hours: Number(edit.offline_grace_hours),
                    is_active: edit.is_active,
                    reason: edit.reason,
                  },
                });
                setEdit(null);
                load();
              }}
            >
              <div style={{ display: "grid", gap: 10 }}>
                <input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                <input className="input" type="number" min={1} max={3} value={edit.max_devices} onChange={(e) => setEdit({ ...edit, max_devices: e.target.value })} placeholder="Max devices (1-3)" />
                <input className="input" type="number" value={edit.duration_days} onChange={(e) => setEdit({ ...edit, duration_days: e.target.value })} placeholder="Duration days (blank = lifetime)" />
                <input className="input" type="number" value={edit.offline_grace_hours} onChange={(e) => setEdit({ ...edit, offline_grace_hours: e.target.value })} placeholder="Offline grace hours" />
                <input className="input" value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} placeholder="Audit reason (required)" required />
              </div>
              <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                <button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Plan</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function DevicesPage({ token, role }) {
  const canEdit = role === "operator" || role === "super_admin";
  const [devices, setDevices] = useState([]);
  const [prompt, setPrompt] = useState(null);
  const [err, setErr] = useState("");

  const load = () => {
    apiRequest("/api/admin/devices", { token })
      .then((res) => setDevices(res.devices || []))
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Registered Devices</h3>
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>Label</th>
              <th>Platform</th>
              <th>Hash</th>
              <th>Status</th>
              <th>Last Seen</th>
              {canEdit && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {devices.map((d) => (
              <tr key={d.id}>
                <td>{d.customers?.email || d.customer_id}</td>
                <td>{d.label}</td>
                <td>{d.platform}</td>
                <td className="mono">{String(d.device_hash || "").slice(0, 14)}…</td>
                <td><StatusBadge status={d.status} /></td>
                <td>{fmtDate(d.last_seen_at)}</td>
                {canEdit && (
                  <td className="row">
                    {d.status === "active" && (
                      <button type="button" className="btn btn-sm" onClick={() => setPrompt({ id: d.id, verb: "revoke" })}>
                        Revoke
                      </button>
                    )}
                    {d.status !== "blocked" ? (
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => setPrompt({ id: d.id, verb: "block" })}>
                        Block
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={() => setPrompt({ id: d.id, verb: "unblock" })}>
                        Unblock
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {prompt && (
        <ReasonModal
          title={`${prompt.verb.toUpperCase()} Device`}
          danger={prompt.verb === "block"}
          onCancel={() => setPrompt(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/devices/${prompt.id}/${prompt.verb}`, {
              token,
              method: "POST",
              body: { reason },
            });
            setPrompt(null);
            load();
          }}
        />
      )}
    </div>
  );
}

export function KeysPage({ token, role }) {
  const canEdit = role === "operator" || role === "super_admin";
  const [keys, setKeys] = useState([]);
  const [issuedModal, setIssuedModal] = useState(null);
  const [revokePrompt, setRevokePrompt] = useState(null);
  const [form, setForm] = useState({ count: 1, plan_code: "lifetime", max_devices: 3, batch_label: "", reason: "" });
  const [err, setErr] = useState("");

  const load = () => {
    apiRequest("/api/admin/keys", { token })
      .then((res) => setKeys(res.keys || []))
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [token]);

  const generate = async (e) => {
    e.preventDefault();
    setErr("");
    try {
      const res = await apiRequest("/api/admin/keys/batch", {
        token,
        method: "POST",
        body: {
          count: Number(form.count),
          plan_code: form.plan_code,
          max_devices: Number(form.max_devices),
          batch_label: form.batch_label,
          reason: form.reason,
        },
      });
      setIssuedModal(res.issuedPlaintext || []);
      setForm({ ...form, reason: "" });
      load();
    } catch (e2) {
      setErr(e2.message);
    }
  };

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      {canEdit && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Generate License Keys</h3>
          <form className="row" onSubmit={generate}>
            <input className="input" type="number" min={1} max={100} style={{ width: 90 }} value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} />
            <select className="select" value={form.plan_code} onChange={(e) => setForm({ ...form, plan_code: e.target.value })}>
              <option value="lifetime">lifetime</option>
            </select>
            <input className="input" type="number" min={1} max={3} style={{ width: 120 }} value={form.max_devices} onChange={(e) => setForm({ ...form, max_devices: e.target.value })} placeholder="Devices (1-3)" />
            <input className="input" value={form.batch_label} onChange={(e) => setForm({ ...form, batch_label: e.target.value })} placeholder="Batch label" />
            <input className="input" style={{ minWidth: 200 }} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Audit reason (required)" required />
            <button type="submit" className="btn btn-primary">Generate Keys</button>
          </form>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Issued License Keys (Hashed in DB)</h3>
        <table>
          <thead>
            <tr>
              <th>Prefix</th>
              <th>Plan</th>
              <th>Max Devices</th>
              <th>Status</th>
              <th>Batch</th>
              <th>Created</th>
              {canEdit && <th>Action</th>}
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td className="mono">{k.key_prefix}…</td>
                <td>{k.plan_code}</td>
                <td>{k.max_devices}</td>
                <td><StatusBadge status={k.status} /></td>
                <td>{k.batch_label || "—"}</td>
                <td>{fmtDate(k.created_at)}</td>
                {canEdit && (
                  <td>
                    {k.status !== "revoked" && (
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => setRevokePrompt(k)}>
                        Revoke
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {issuedModal && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3 style={{ marginTop: 0 }}>Copy Your New Keys Now</h3>
            <p style={{ color: "var(--muted)", fontSize: 13.5 }}>
              Plaintext keys are displayed only once and cannot be recovered after closing this dialog.
            </p>
            <textarea
              className="input mono"
              readOnly
              rows={Math.min(12, Math.max(3, issuedModal.length))}
              style={{ width: "100%" }}
              value={issuedModal.map((k) => k.key).join("\n")}
            />
            <div className="row" style={{ marginTop: 14, justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setIssuedModal(null)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {revokePrompt && (
        <ReasonModal
          title={`Revoke Key ${revokePrompt.key_prefix}…`}
          danger
          onCancel={() => setRevokePrompt(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/keys/${revokePrompt.id}/revoke`, {
              token,
              method: "POST",
              body: { reason, revoke_subscription: true },
            });
            setRevokePrompt(null);
            load();
          }}
        />
      )}
    </div>
  );
}

export function LoginsPage({ token }) {
  const [logins, setLogins] = useState([]);
  const [err, setErr] = useState("");

  useEffect(() => {
    apiRequest("/api/admin/logins", { token })
      .then((res) => setLogins(res.logins || []))
      .catch((e) => setErr(e.message));
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Login & Activation History</h3>
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Masked Email</th>
              <th>IP Prefix</th>
              <th>AAL</th>
              <th>Outcome</th>
              <th>Reason</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {logins.map((l) => (
              <tr key={l.id}>
                <td>{l.subject_type}</td>
                <td className="mono">{l.email_masked || "—"}</td>
                <td className="mono">{l.ip_prefix || "—"}</td>
                <td className="mono">{l.mfa_aal || "—"}</td>
                <td><StatusBadge status={l.outcome} /></td>
                <td>{l.failure_reason || "—"}</td>
                <td>{fmtDate(l.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AuditPage({ token }) {
  const [logs, setLogs] = useState([]);
  const [err, setErr] = useState("");

  useEffect(() => {
    apiRequest("/api/admin/audit-logs", { token })
      .then((res) => setLogs(res.logs || []))
      .catch((e) => setErr(e.message));
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Immutable Admin Audit Log</h3>
        <table>
          <thead>
            <tr>
              <th>Admin</th>
              <th>Action</th>
              <th>Target</th>
              <th>Reason</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id}>
                <td>{l.actor_email} <span className="mono">({l.actor_role})</span></td>
                <td className="mono">{l.action}</td>
                <td className="mono">{l.target_type}:{l.target_id}</td>
                <td>{l.reason}</td>
                <td>{fmtDate(l.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TeamPage({ token }) {
  const [team, setTeam] = useState({ admins: [], invites: [] });
  const [form, setForm] = useState({ email: "", role: "operator", reason: "" });
  const [editPrompt, setEditPrompt] = useState(null);
  const [err, setErr] = useState("");

  const load = () => {
    apiRequest("/api/admin/team", { token })
      .then((res) => setTeam({ admins: res.admins || [], invites: res.invites || [] }))
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Invite Admin (Super Admin Only)</h3>
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr("");
            try {
              await apiRequest("/api/admin/team", {
                token,
                method: "POST",
                body: form,
              });
              setForm({ email: "", role: "operator", reason: "" });
              load();
            } catch (e2) {
              setErr(e2.message);
            }
          }}
        >
          <input className="input" type="email" placeholder="Admin Google email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          <select className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="readonly">readonly</option>
            <option value="operator">operator</option>
            <option value="super_admin">super_admin</option>
          </select>
          <input className="input" placeholder="Audit reason (required)" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required />
          <button type="submit" className="btn btn-primary">Invite Admin</button>
        </form>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Active Administrators</h3>
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last Login</th>
              <th>Manage</th>
            </tr>
          </thead>
          <tbody>
            {team.admins.map((a) => (
              <tr key={a.id}>
                <td>{a.email}</td>
                <td className="mono">{a.role}</td>
                <td><StatusBadge status={a.is_active ? "active" : "suspended"} /></td>
                <td>{fmtDate(a.last_login_at)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setEditPrompt({ id: a.id, is_active: !a.is_active })}
                  >
                    {a.is_active ? "Disable" : "Enable"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editPrompt && (
        <ReasonModal
          title={`${editPrompt.is_active ? "Enable" : "Disable"} Admin`}
          danger={!editPrompt.is_active}
          onCancel={() => setEditPrompt(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/team/${editPrompt.id}`, {
              token,
              method: "PATCH",
              body: { is_active: editPrompt.is_active, reason },
            });
            setEditPrompt(null);
            load();
          }}
        />
      )}
    </div>
  );
}

export function PaymentsPage({ token, role }) {
  const canEdit = role === "operator" || role === "super_admin";
  const [payments, setPayments] = useState([]);
  const [diagnostics, setDiagnostics] = useState(null);
  const [warning, setWarning] = useState("");
  const [grantOrder, setGrantOrder] = useState(null);
  const [err, setErr] = useState("");

  const load = () => {
    apiRequest("/api/admin/payments", { token })
      .then((res) => {
        setPayments(res.payments || []);
        setDiagnostics(res.diagnostics || null);
        setWarning(res.warning || "");
      })
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [token]);

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      {warning && <div className="alert">{warning}</div>}
      {diagnostics && (!diagnostics.tableReady || !diagnostics.nowpaymentsApiKeyConfigured || !diagnostics.ipnSecretConfigured) && (
        <div className="alert">
          Setup status: Table ready: {String(diagnostics.tableReady)} · API key: {String(diagnostics.nowpaymentsApiKeyConfigured)} · IPN secret: {String(diagnostics.ipnSecretConfigured)}
        </div>
      )}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>NOWPayments Orders ($40 Lifetime)</h3>
          <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer Email</th>
              <th>Amount</th>
              <th>Coin</th>
              <th>Status</th>
              <th>Granted</th>
              <th>Created</th>
              {canEdit && <th>Action</th>}
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.order_id}>
                <td className="mono">{p.order_id}</td>
                <td>{p.customer_email}</td>
                <td>${p.amount_usd}</td>
                <td className="mono">{p.pay_currency || "—"}</td>
                <td><StatusBadge status={p.raw_status || p.status} /></td>
                <td>{p.license_granted_at ? fmtDate(p.license_granted_at) : "Not yet"}</td>
                <td>{fmtDate(p.created_at)}</td>
                {canEdit && (
                  <td>
                    {!p.license_granted_at ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setGrantOrder(p.order_id)}
                      >
                        Activate Lifetime
                      </button>
                    ) : (
                      <span className="muted">Activated</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {payments.length === 0 && (
              <tr>
                <td colSpan={canEdit ? 8 : 7} className="muted">No payment orders yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {grantOrder && (
        <ReasonModal
          title={`Activate Lifetime for ${grantOrder}`}
          confirmLabel="Activate Lifetime"
          onCancel={() => setGrantOrder(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/payments/${grantOrder}/grant-lifetime`, {
              token,
              method: "POST",
              body: { reason },
            });
            setGrantOrder(null);
            load();
          }}
        />
      )}
    </div>
  );
}

export function StoreMonitorPage({ token, role }) {
  const canEdit = role === "operator" || role === "super_admin";
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [grantOrder, setGrantOrder] = useState(null);
  const [quickEmail, setQuickEmail] = useState({ email: "", reason: "Paid manually via Store support" });

  const load = () => {
    apiRequest("/api/admin/store-monitor", { token })
      .then((res) => {
        setData(res);
        setErr("");
      })
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [token]);

  const approveEmail = async (e) => {
    e.preventDefault();
    setErr("");
    setNotice("");
    try {
      const res = await apiRequest("/api/admin/customers/grant-by-email", {
        token,
        method: "POST",
        body: {
          email: quickEmail.email,
          plan_code: "lifetime",
          max_devices: 3,
          reason: quickEmail.reason || "Store admin approval",
        },
      });
      setNotice(`Lifetime activated for ${res.customer?.email || quickEmail.email} — user can now click Verify & Launch NEO AI.`);
      setQuickEmail({ email: "", reason: "Paid manually via Store support" });
      load();
    } catch (e2) {
      setErr(e2.message);
    }
  };

  if (err && !data) return <div className="alert">{err}</div>;
  if (!data) return <p style={{ color: "var(--muted)" }}>Loading Store Monitor...</p>;

  const health = data.health || {};
  const orders = data.orders || [];
  const orderSummary = data.orderSummary || {};
  const usersSummary = data.usersSummary || {};
  const traffic = data.traffic || {};
  const pageViews = Object.entries(traffic.pageViews || {}).sort((a, b) => b[1] - a[1]);
  const eventCounts = traffic.eventCounts || {};
  const recentEvents = traffic.recentEvents || [];

  return (
    <div>
      {err && <div className="alert">{err}</div>}
      {data.warning && <div className="alert">{data.warning}</div>}
      {notice && <div className="card" style={{ borderColor: "var(--ok)", color: "var(--ok)" }}>{notice}</div>}

      <div className="grid-cards">
        <div className="card">
          <div className="stat-label">Store Revenue</div>
          <div className="stat-val">${orderSummary.totalRevenueUsd ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Paid / Pending Orders</div>
          <div className="stat-val">{orderSummary.paidOrders ?? 0} / {orderSummary.pendingOrders ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Store Page Views</div>
          <div className="stat-val">{eventCounts.pageview ?? 0}</div>
        </div>
        <div className="card">
          <div className="stat-label">Downloads / Checkouts</div>
          <div className="stat-val">{eventCounts.download_click ?? 0} / {eventCounts.checkout_start ?? 0}</div>
        </div>
      </div>

      <div className="split">
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>NEO AI Store Health & Config</h3>
            <div className="row">
              <a className="btn btn-sm" href="/" target="_blank" rel="noopener noreferrer">Open Store ↗</a>
              <a className="btn btn-sm" href="/checkout" target="_blank" rel="noopener noreferrer">Checkout ↗</a>
              <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
            </div>
          </div>
          <table>
            <tbody>
              <tr>
                <td>Storefront Build</td>
                <td><StatusBadge status={health.storeBuildReady ? "active" : "offline"} /></td>
              </tr>
              <tr>
                <td>NOWPayments API Key</td>
                <td><StatusBadge status={health.nowpaymentsApiKeyConfigured ? "active" : "pending"} /></td>
              </tr>
              <tr>
                <td>NOWPayments IPN Secret</td>
                <td><StatusBadge status={health.ipnSecretConfigured ? "active" : "pending"} /></td>
              </tr>
              <tr>
                <td>Payment Orders Table</td>
                <td><StatusBadge status={health.paymentsTableReady ? "active" : "failed"} /></td>
              </tr>
              <tr>
                <td>Lifetime Price</td>
                <td className="mono">${health.lifetimePriceUsd ?? 40} USD (up to 3 PCs)</td>
              </tr>
              <tr>
                <td>Windows Installer</td>
                <td className="mono">{health.appVersion || "1.0.0"} {health.fileSize ? `· ${health.fileSize}` : ""}</td>
              </tr>
              <tr>
                <td>Activated / Total Users</td>
                <td className="mono">{usersSummary.activeSubscriptions ?? 0} / {usersSummary.totalCustomers ?? 0} ({usersSummary.activeDevices ?? 0} active PCs)</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Store Page Traffic & Funnel</h3>
          <div className="row" style={{ gap: 16, marginBottom: 14 }}>
            <span className="badge badge-ok">Views: {eventCounts.pageview ?? 0}</span>
            <span className="badge badge-ok">Downloads: {eventCounts.download_click ?? 0}</span>
            <span className="badge badge-ok">Google Logins: {eventCounts.google_signin_click ?? 0}</span>
            <span className="badge badge-warn">Checkouts: {eventCounts.checkout_start ?? 0}</span>
            <span className="badge badge-danger">Checkout Errors: {eventCounts.checkout_error ?? 0}</span>
          </div>
          {pageViews.length === 0 ? (
            <p className="empty">No storefront visits recorded since server boot (uptime {health.uptimeSeconds || 0}s). Open the live Store to verify.</p>
          ) : (
            <table>
              <thead>
                <tr><th>Store Route</th><th>Views</th></tr>
              </thead>
              <tbody>
                {pageViews.map(([route, count]) => (
                  <tr key={route}>
                    <td className="mono">{route}</td>
                    <td><strong>{count}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {canEdit && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Quick Approve NEO AI User by Google Email</h3>
          <form className="row" onSubmit={approveEmail}>
            <input
              className="input"
              type="email"
              required
              placeholder="customer@gmail.com"
              style={{ minWidth: 260 }}
              value={quickEmail.email}
              onChange={(e) => setQuickEmail({ ...quickEmail, email: e.target.value })}
            />
            <input
              className="input"
              required
              placeholder="Audit reason"
              style={{ minWidth: 240 }}
              value={quickEmail.reason}
              onChange={(e) => setQuickEmail({ ...quickEmail, reason: e.target.value })}
            />
            <button type="submit" className="btn btn-primary">Approve & Grant Lifetime</button>
          </form>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Recent Store Checkout Orders</h3>
        <table>
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer Email</th>
              <th>Amount</th>
              <th>Coin</th>
              <th>Status</th>
              <th>Created</th>
              {canEdit && <th>Action</th>}
            </tr>
          </thead>
          <tbody>
            {orders.map((p) => (
              <tr key={p.order_id}>
                <td className="mono">{p.order_id}</td>
                <td>{p.customer_email}</td>
                <td>${p.amount_usd}</td>
                <td className="mono">{p.pay_currency || "—"}</td>
                <td><StatusBadge status={p.raw_status || p.status} /></td>
                <td>{fmtDate(p.created_at)}</td>
                {canEdit && (
                  <td>
                    {!p.license_granted_at ? (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => setGrantOrder(p.order_id)}>
                        Approve Lifetime
                      </button>
                    ) : (
                      <span className="muted">Granted</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {orders.length === 0 && (
              <tr><td colSpan={canEdit ? 7 : 6} className="empty">No store checkout orders yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Live Storefront Activity Feed</h3>
        <table>
          <thead>
            <tr>
              <th>Event</th>
              <th>Page</th>
              <th>Detail</th>
              <th>User</th>
              <th>IP Prefix</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {recentEvents.map((ev) => (
              <tr key={ev.id}>
                <td><StatusBadge status={ev.type === "checkout_error" ? "failed" : ev.type === "checkout_start" ? "pending" : "active"} /> <span className="mono">{ev.type}</span></td>
                <td className="mono">{ev.path}</td>
                <td>{ev.label || "—"}</td>
                <td className="mono">{ev.email_masked || "—"}</td>
                <td className="mono">{ev.ip_prefix || "—"}</td>
                <td>{fmtDate(ev.created_at)}</td>
              </tr>
            ))}
            {recentEvents.length === 0 && (
              <tr><td colSpan={6} className="empty">No live storefront events recorded yet in this session.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {grantOrder && (
        <ReasonModal
          title={`Approve Lifetime for ${grantOrder}`}
          confirmLabel="Approve Lifetime"
          onCancel={() => setGrantOrder(null)}
          onSubmit={async (reason) => {
            await apiRequest(`/api/admin/payments/${grantOrder}/grant-lifetime`, {
              token,
              method: "POST",
              body: { reason },
            });
            setGrantOrder(null);
            load();
          }}
        />
      )}
    </div>
  );
}
