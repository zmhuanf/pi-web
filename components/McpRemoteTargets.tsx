"use client";

import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { readJsonOrThrow } from "@/lib/fetch-json";
import type { McpRemoteTargets as Targets, RemoteServerView } from "@/lib/zmhuanf/remote-types";
import { ConfigDetailGridRow } from "./SettingsUi";

interface Props {
  /** `scope:name`：同一个名字在全局与项目里各有一份勾选 */
  serverKey: string;
}

interface Snapshot {
  targets: Targets;
  servers: RemoteServerView[];
  activeId: string | null;
}

/** MCP 条目详情里的「远端服务器」：勾了谁，远端模式下就在谁上面连 */
export function McpRemoteTargets({ serverKey }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSnapshot(await readJsonOrThrow<Snapshot>(await fetch("/api/mcp/remote")));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (id: string, checked: boolean) => {
    const current = snapshot?.targets[serverKey] ?? [];
    const serverIds = checked ? [...current, id] : current.filter((item) => item !== id);
    setBusy(true);
    try {
      const next = await readJsonOrThrow<Snapshot>(await fetch("/api/mcp/remote", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: serverKey, serverIds }),
      }));
      setSnapshot(next);
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const servers = snapshot?.servers ?? [];
  const activeId = snapshot?.activeId ?? null;
  const checked = snapshot?.targets[serverKey] ?? [];

  return (
    <ConfigDetailGridRow label="远端服务器" tone="plain">
      {error ? (
        <span className="mcp-config-line is-error">{error}</span>
      ) : servers.length === 0 ? (
        <span className="mcp-config-line is-dim">先在设置 › 远端 添加服务器</span>
      ) : (
        <span className="mcp-remote-targets">
          {servers.map((server) => (
            <label key={server.id} className="mcp-remote-target">
              <input
                type="checkbox"
                checked={checked.includes(server.id)}
                disabled={busy}
                onChange={(event) => void toggle(server.id, event.target.checked)}
              />
              <span>{server.name}</span>
              {server.id === activeId && <span className="mcp-remote-target-current">当前</span>}
            </label>
          ))}
          {activeId === null ? (
            <span className="mcp-config-line is-dim">当前使用本地，勾选在切到远端后生效</span>
          ) : checked.includes(activeId) ? null : (
            <span className="mcp-config-line is-warning">当前远端未勾选，此条目在远端模式下不连接</span>
          )}
        </span>
      )}
    </ConfigDetailGridRow>
  );
}
