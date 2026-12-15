"use client";

import { useCallback, useEffect, useState } from "react";

// 顶部栏快速切换连哪台电脑：只改 selectedId，其余字段由服务端按 id 沿用

interface Snapshot {
  config: { selectedId: string | null; servers: { id: string; name: string }[] };
  path: string;
}

export function RemoteSwitcher() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/remote");
      if (response.ok) setSnapshot((await response.json()) as Snapshot);
    } catch {
      // 读不到清单时保持顶栏原样，不打扰
    }
  }, []);

  useEffect(() => {
    void load();
    // 设置页改过清单后切回标签页能跟上
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const change = async (id: string) => {
    if (!snapshot) return;
    setBusy(true);
    try {
      const response = await fetch("/api/remote", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedId: id || null, servers: snapshot.config.servers }),
      });
      if (response.ok) setSnapshot((await response.json()) as Snapshot);
    } finally {
      setBusy(false);
    }
  };

  const servers = snapshot?.config.servers ?? [];
  if (servers.length === 0) return null;

  const remote = snapshot?.config.selectedId != null;
  return (
    <label
      title="连哪台电脑"
      style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        gap: 6, height: "100%", padding: "0 10px", flexShrink: 0,
        borderRight: "1px solid var(--border)", cursor: "pointer",
        fontSize: 11, whiteSpace: "nowrap",
      }}
    >
      <svg
        width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        style={{ color: remote ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }}
      >
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M8 21h8" />
        <path d="M12 17v4" />
      </svg>
      <select
        value={snapshot?.config.selectedId ?? ""}
        disabled={busy}
        onChange={(event) => void change(event.target.value)}
        style={{
          background: "none", border: "none", cursor: "pointer",
          color: remote ? "var(--text)" : "var(--text-muted)",
          fontSize: 11, maxWidth: 140,
        }}
      >
        <option value="">本地</option>
        {servers.map((server) => (
          <option key={server.id} value={server.id}>{server.name}</option>
        ))}
      </select>
    </label>
  );
}
