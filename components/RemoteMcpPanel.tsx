"use client";

import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { isRecord } from "@/lib/is-record";
import { ConfigButton, ConfigDetailActions, ConfigDetailHeader, ConfigDetailHeaderInfo, ConfigDetailTitle } from "./SettingsUi";

interface Props {
  serverId: string;
  serverName: string;
  onBack: () => void;
}

type McpServers = Record<string, Record<string, unknown>>;

/** 表单里的全部字段都是文本，每行一项；提交时再拆成数组或对象 */
interface Draft {
  /** 编辑已有条目时的键名，改名字时用来删掉旧键 */
  originalName: string | null;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
  enabled: boolean;
}

const LINES = /\r?\n/;

function splitLines(text: string): string[] {
  return text.split(LINES).map((line) => line.trim()).filter(Boolean);
}

function pairs(lines: string[], separator: "=" | ":"): [string, string][] {
  const result: [string, string][] = [];
  for (const line of lines) {
    const at = line.indexOf(separator);
    if (at <= 0) continue;
    result.push([line.slice(0, at).trim(), separator === "=" ? line.slice(at + 1) : line.slice(at + 1).trim()]);
  }
  return result;
}

function toConfig(draft: Draft): Record<string, unknown> {
  if (draft.transport === "http") {
    const headers = Object.fromEntries(pairs(splitLines(draft.headers), ":"));
    return {
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      url: draft.url.trim(),
      transport: "http",
      ...(draft.enabled ? {} : { enabled: false }),
    };
  }
  const args = splitLines(draft.args);
  const env = Object.fromEntries(pairs(splitLines(draft.env), "="));
  return {
    command: draft.command.trim(),
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    transport: "stdio",
    ...(draft.enabled ? {} : { enabled: false }),
  };
}

function toDraft(name: string, config: Record<string, unknown>): Draft {
  const http = typeof config.url === "string";
  return {
    originalName: name,
    name,
    transport: http ? "http" : "stdio",
    command: typeof config.command === "string" ? config.command : "",
    args: Array.isArray(config.args) ? config.args.filter((part) => typeof part === "string").join("\n") : "",
    env: isRecord(config.env)
      ? Object.entries(config.env).map(([key, value]) => `${key}=${String(value)}`).join("\n")
      : "",
    url: typeof config.url === "string" ? config.url : "",
    headers: isRecord(config.headers)
      ? Object.entries(config.headers).map(([key, value]) => `${key}: ${String(value)}`).join("\n")
      : "",
    enabled: config.enabled !== false,
  };
}

function summary(config: Record<string, unknown>): string {
  if (typeof config.url === "string") return config.url;
  const args = Array.isArray(config.args) ? config.args.filter((part) => typeof part === "string") : [];
  return [config.command, ...args].filter((part) => typeof part === "string").join(" ");
}

function newDraft(): Draft {
  return {
    originalName: null,
    name: "",
    transport: "stdio",
    command: "",
    args: "",
    env: "",
    url: "",
    headers: "",
    enabled: true,
  };
}

/** 一台远端服务器自己的 MCP：这些条目在目标电脑上跑，本机 mcp.json 不参与 */
export function RemoteMcpPanel({ serverId, serverName, onBack }: Props) {
  const [servers, setServers] = useState<McpServers | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await readJsonOrThrow<{ mcpServers: McpServers }>(
          await fetch(`/api/remote/mcp?id=${encodeURIComponent(serverId)}`),
        );
        if (cancelled) return;
        setServers(data.mcpServers);
        setJsonText(JSON.stringify(data.mcpServers, null, 2));
        setError(null);
      } catch (failure) {
        if (!cancelled) setError(errorMessage(failure));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  const save = useCallback(async (mcpServers: McpServers) => {
    setBusy(true);
    try {
      const data = await readJsonOrThrow<{ mcpServers: McpServers }>(await fetch("/api/remote/mcp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: serverId, mcpServers }),
      }));
      setServers(data.mcpServers);
      setJsonText(JSON.stringify(data.mcpServers, null, 2));
      setError(null);
      setStatus("已保存");
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }, [serverId]);

  const saveDraft = async () => {
    if (!draft || !servers) return;
    const name = draft.name.trim();
    if (!name) {
      setError("先填名称");
      return;
    }
    const next: McpServers = { ...servers };
    if (draft.originalName && draft.originalName !== name) delete next[draft.originalName];
    next[name] = toConfig(draft);
    if (await save(next)) setDraft(null);
  };

  const remove = async (name: string) => {
    if (!servers || !window.confirm(`删除 ${name}？`)) return;
    const next = { ...servers };
    delete next[name];
    if (await save(next)) setDraft(null);
  };

  const saveJson = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setError("JSON 格式不对");
      return;
    }
    if (!isRecord(parsed)) {
      setError("需要是一个对象，键为 MCP 名称");
      return;
    }
    // 粘贴的是整段 mcp.json（{ "mcpServers": {...} }）时取里层
    const root = isRecord(parsed.mcpServers) && Object.keys(parsed).length === 1 ? parsed.mcpServers : parsed;
    const next: McpServers = {};
    for (const [name, value] of Object.entries(root)) {
      if (isRecord(value)) next[name] = value;
    }
    if (await save(next)) setDraft(null);
  };

  const textField = (label: string, value: string, onChange: (next: string) => void, extra?: { placeholder?: string; multiline?: boolean; wide?: boolean }) => (
    <label className={`remote-field${extra?.wide ? " remote-field-wide" : ""}`}>
      <span className="remote-field-label">{label}</span>
      {extra?.multiline ? (
        <textarea
          className="config-add-source-input is-multiline"
          rows={3}
          placeholder={extra.placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          className="config-add-source-input"
          placeholder={extra?.placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );

  const names = Object.keys(servers ?? {});

  return (
    <div className="remote-mcp-panel">
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <ConfigDetailTitle>{`MCP · ${serverName}`}</ConfigDetailTitle>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <ConfigButton size="small" onClick={onBack}>返回</ConfigButton>
          <ConfigButton size="small" onClick={() => setJsonMode(!jsonMode)}>{jsonMode ? "表单" : "JSON"}</ConfigButton>
          <ConfigButton
            size="small"
            variant="primary"
            disabled={busy}
            onClick={() => void (jsonMode ? saveJson() : saveDraft())}
          >
            保存
          </ConfigButton>
        </ConfigDetailActions>
      </ConfigDetailHeader>
      <p className="mcp-config-line is-dim">这些 MCP 在目标电脑上运行，本机 mcp.json 不参与；远端需已装好对应的命令</p>
      {error && <p className="mcp-config-line is-error">{error}</p>}
      {jsonMode ? (
        <textarea
          className="config-add-source-input is-multiline remote-mcp-json"
          value={jsonText}
          spellCheck={false}
          onChange={(event) => setJsonText(event.target.value)}
        />
      ) : (
        <div className="remote-mcp-body">
          <aside className="remote-mcp-list">
            {names.length === 0 && <span className="remote-mcp-empty">还没有条目</span>}            {names.map((name) => (
              <button
                key={name}
                type="button"
                className={`remote-mcp-item${draft?.originalName === name ? " is-active" : ""}`}
                onClick={() => setDraft(toDraft(name, servers?.[name] ?? {}))}
                title={summary(servers?.[name] ?? {})}
              >
                <span className="remote-mcp-item-name">{name}</span>
                <span className="remote-mcp-item-summary">{summary(servers?.[name] ?? {})}</span>
              </button>
            ))}
            <ConfigButton size="small" onClick={() => setDraft(newDraft())}>添加</ConfigButton>
          </aside>
          <div className="remote-mcp-form">
            {draft ? (
              <>
                <div className="remote-form">
                  {textField("名称", draft.name, (name) => setDraft({ ...draft, name }))}
                  <label className="remote-field">
                    <span className="remote-field-label">类型</span>
                    <select
                      className="config-add-source-input"
                      value={draft.transport}
                      onChange={(event) => setDraft({ ...draft, transport: event.target.value === "http" ? "http" : "stdio" })}
                    >
                      <option value="stdio">stdio（命令）</option>
                      <option value="http">http（地址）</option>
                    </select>
                  </label>
                  {draft.transport === "stdio" ? (
                    <>
                      {textField("命令", draft.command, (command) => setDraft({ ...draft, command }), { placeholder: "npx" })}
                      {textField("参数（每行一个）", draft.args, (args) => setDraft({ ...draft, args }), { multiline: true, wide: true, placeholder: "-y\n@modelcontextprotocol/server-everything" })}
                      {textField("环境变量（KEY=VALUE 每行一个）", draft.env, (env) => setDraft({ ...draft, env }), { multiline: true, wide: true })}
                    </>
                  ) : (
                    <>
                      {textField("地址", draft.url, (url) => setDraft({ ...draft, url }), { placeholder: "http://127.0.0.1:3000/mcp", wide: true })}
                      {textField("请求头（KEY: VALUE 每行一个）", draft.headers, (headers) => setDraft({ ...draft, headers }), { multiline: true, wide: true })}
                    </>
                  )}
                </div>
                <label className="remote-enable">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                  />
                  <span>启用</span>
                </label>
                <div className="remote-mcp-actions">
                  {draft.originalName && (
                    <ConfigButton size="small" variant="danger" onClick={() => void remove(draft.originalName as string)} disabled={busy}>
                      删除
                    </ConfigButton>
                  )}
                  <ConfigButton size="small" variant="primary" onClick={() => void saveDraft()} disabled={busy}>
                    保存条目
                  </ConfigButton>
                </div>
              </>
            ) : (
              <span className="remote-mcp-empty">选一个条目，或点「添加」</span>
            )}
          </div>
        </div>
      )}
      {status && !error && <p className="mcp-config-line is-dim">{status}</p>}
    </div>
  );
}
