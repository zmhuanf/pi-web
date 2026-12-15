"use client";

import { useCallback, useEffect, useState } from "react";

// 顶部栏快速切换连哪台电脑
// 有当前会话就写会话级（不影响别的会话），没有会话才改全局默认

interface Snapshot {
  config: { selectedId: string | null; servers: { id: string; name: string }[] };
  path: string;
}

interface Choice {
  hasChoice: boolean;
  serverId: string | null;
}

export function RemoteSwitcher({ sessionId }: { sessionId?: string | null }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/remote");
      if (!response.ok) return;
      setSnapshot((await response.json()) as Snapshot);
      if (!sessionId) {
        setChoice(null);
        return;
      }
      const own = await fetch(`/api/remote/session?sessionId=${encodeURIComponent(sessionId)}`);
      if (own.ok) {
        const body = (await own.json()) as Choice;
        setChoice({ hasChoice: body.hasChoice === true, serverId: body.serverId ?? null });
      }
    } catch {
      // 读不到清单时保持顶栏原样，不打扰
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
    // 设置页改过清单、或换了会话时跟上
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
      if (sessionId) {
        const own = await fetch("/api/remote/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, serverId: id || null }),
        });
        if (own.ok) setChoice({ hasChoice: true, serverId: id || null });
        return;
      }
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

  // 会话里没记录就是本地；新建会话页显示全局设定，新会话会继承它
  const value = choice?.hasChoice
    ? (choice.serverId ?? "")
    : sessionId ? "" : (snapshot?.config.selectedId ?? "");
  return (
    <label
      title={sessionId ? "本会话连哪台电脑" : "新会话默认连哪台电脑"}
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
        style={{ color: value ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }}
      >
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M8 21h8" />
        <path d="M12 17v4" />
      </svg>
      <select
        value={value}
        disabled={busy}
        onChange={(event) => void change(event.target.value)}
        style={{
          appearance: "none", WebkitAppearance: "none",
          background: "transparent", border: 0, padding: 0, margin: 0, outline: "none",
          cursor: "pointer", color: value ? "var(--text)" : "var(--text-muted)",
          fontSize: 11, maxWidth: 140,
        }}
      >
        <option value="">本地</option>
        {servers.map((server) => (
          <option key={server.id} value={server.id}>{server.name}</option>
        ))}
      </select>
      <svg
        width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        style={{ color: "var(--text-dim)", flexShrink: 0 }}
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </label>
  );
}
