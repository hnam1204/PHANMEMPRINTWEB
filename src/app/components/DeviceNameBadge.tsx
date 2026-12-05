import { useState, type FormEvent } from "react";
import { apiRequest, errorMessage } from "../types";

export function DeviceNameBadge({
  hostName,
  suffix = "",
  prefix = "",
  onUpdated,
}: {
  hostName: string;
  suffix?: string;
  prefix?: string;
  onUpdated?: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(hostName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || saving) return;
    setSaving(true);
    setError("");
    try {
      await apiRequest("/api/me", {
        method: "PATCH",
        body: JSON.stringify({ label: cleaned }),
      });
      await onUpdated?.();
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <form className="inline-rename-form" onSubmit={(e) => void save(e)}>
        <input
          type="text"
          aria-label="Tên hiển thị của thiết bị"
          maxLength={40}
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          autoFocus
          required
        />
        <button type="submit" className="button button-small button-primary" disabled={saving}>
          {saving ? "Đang lưu…" : "Lưu"}
        </button>
        <button type="button" className="button button-small button-subtle" disabled={saving} onClick={() => { setEditing(false); setError(""); setDraft(hostName); }}>
          Hủy
        </button>
        {error && <span className="inline-rename-error" role="alert">{error}</span>}
      </form>
    );
  }

  return (
    <span className="device-label-inline">
      <span>{prefix}{hostName}{suffix}</span>
      {onUpdated && (
        <button
          type="button"
          className="inline-rename-btn"
          onClick={() => { setDraft(hostName); setError(""); setEditing(true); }}
        >
          Đổi tên
        </button>
      )}
    </span>
  );
}
