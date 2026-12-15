"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { readJsonBody, readJsonOrThrow } from "@/lib/fetch-json";
import type { RemoteConfigView, RemoteServerView } from "@/lib/zmhuanf/remote-types";
import { RemoteMcpPanel } from "./RemoteMcpPanel";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailTitle,
  ConfigEmptyState,
  ConfigFooter,
  ConfigFooterStatus,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
  ConfigStatusDot,
} from "./SettingsUi";

interface Props {
  embedded: boolean;
  onClose: () => void;
}

/** 表单字段全是字符串，提交时再转换；密码留空表示沿用已存的那份 */
interface Draft {
  id: string;
  name: string;
  host: string;
  port: string;
  username: string;
  password: string;
  keyFile: string;
  osType: "linux" | "windows";
  workPath: string;
  workPaths: string[];
  hasPassword: boolean;
  isNew: boolean;
}

interface RemoteSnapshot {
  config: RemoteConfigView;
  path: string;
}

function draftOf(server: RemoteServerView): Draft {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: String(server.port),
    username: server.username,
    password: "",
    keyFile: server.keyFile,
    osType: server.osType,
    workPath: server.workPath,
    workPaths: [...server.workPaths],
    hasPassword: server.hasPassword,
    isNew: false,
  };
}

function emptyDraft(): Draft {
  return {
    id: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
    name: "",
    host: "",
    port: "22",
    username: "root",
    password: "",
    keyFile: "",
    osType: "linux",
    workPath: "",
    workPaths: [],
    hasPassword: false,
    isNew: true,
  };
}

function draftToServer(draft: Draft): Record<string, unknown> {
  return {
    id: draft.id,
    name: draft.name.trim(),
    host: draft.host.trim(),
    port: draft.port.trim() || 22,
    username: draft.username.trim(),
    ...(draft.password ? { password: draft.password } : {}),
    keyFile: draft.keyFile.trim(),
    osType: draft.osType,
    workPath: draft.workPath,
    workPaths: draft.workPaths,
  };
}

/** servers.json 本身就是数组，也接受包在 servers 字段里的对象 */
function serversOf(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray((body as { servers?: unknown[] }).servers)) {
    return (body as { servers: unknown[] }).servers;
  }
  return null;
}

/** 与已存的服务器比一遍，只有真的改过才算未保存 */
function draftChanged(draft: Draft, server: RemoteServerView | undefined): boolean {
  if (!server) return true;
  return draft.name !== server.name
    || draft.host !== server.host
    || draft.port !== String(server.port)
    || draft.username !== server.username
    || draft.keyFile !== server.keyFile
    || draft.osType !== server.osType
    || draft.workPath !== server.workPath
    || draft.workPaths.join("\n") !== server.workPaths.join("\n")
    || draft.password.length > 0;
}

export function RemoteConfig({ embedded, onClose }: Props) {
  const [snapshot, setSnapshot] = useState<RemoteSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pasted, setPasted] = useState("");
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setSnapshot(await readJsonOrThrow<RemoteSnapshot>(await fetch("/api/remote")));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 整份保存，返回服务端规范化后的清单；密码是否已设置以它为准 */
  const put = useCallback(async (servers: unknown[], selectedId: string | null) => {
    setBusy(true);
    try {
      const next = await readJsonOrThrow<RemoteSnapshot>(await fetch("/api/remote", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedId, servers }),
      }));
      setSnapshot(next);
      setError(null);
      return next;
    } catch (failure) {
      setError(errorMessage(failure));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const servers = snapshot?.config.servers ?? [];
  const selectedId = snapshot?.config.selectedId ?? null;
  const currentName = servers.find((server) => server.id === selectedId)?.name ?? "本地";

  const openDraft = (server: RemoteServerView) => {
    setDraft(draftOf(server));
    setPathOpen(false);
    setPathDraft("");
    setStatus(null);
  };

  /** 新路径写进候选并选中；反斜杠统一成正斜杠，远端命令与路径镜像都以此为准 */
  const addPath = (current: Draft) => {
    const value = pathDraft.trim().replaceAll("\\", "/");
    if (!value) return;
    setDraft({
      ...current,
      workPath: value,
      workPaths: current.workPaths.includes(value) ? current.workPaths : [...current.workPaths, value],
    });
    setPathDraft("");
    setPathOpen(false);
  };

  const selectById = async (id: string | null) => {
    if (id === selectedId) return;
    await put(servers, id);
  };

  const saveDraft = async () => {
    if (!draft) return;
    const next = await put([...servers.filter((server) => server.id !== draft.id), draftToServer(draft)], selectedId);
    if (!next) return;
    setDraft(null);
    setStatus("已保存");
  };

  const removeDraft = async () => {
    if (!draft) return;
    if (!window.confirm(`删除 ${draft.name || draft.host}？`)) return;
    await put(servers.filter((server) => server.id !== draft.id), selectedId === draft.id ? null : selectedId);
    setDraft(null);
    setStatus(null);
  };

  const testDraft = async () => {
    if (!draft) return;
    setTesting(true);
    setStatus(null);
    try {
      const response = await fetch("/api/remote/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server: draftToServer(draft) }),
      });
      const result = await readJsonBody<{ ok?: boolean; message?: string; error?: string }>(response);
      setStatus(result.ok ? `✓ ${result.message ?? ""}` : `✗ ${result.message ?? result.error ?? `HTTP ${response.status}`}`);
    } catch (failure) {
      setStatus(`✗ ${errorMessage(failure)}`);
    } finally {
      setTesting(false);
    }
  };

  /** 导入替换整份清单：servers.json 是源应用的状态，合并只会留下过期的服务器 */
  const importServers = async (raw: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      setError("不是 servers.json 格式");
      return;
    }
    const list = serversOf(parsed);
    if (!list) {
      setError("不是 servers.json 格式");
      return;
    }
    if (servers.length > 0 && !window.confirm(`导入会替换现有的 ${servers.length} 台服务器，继续？`)) return;
    if (await put(list, null)) setPasted("");
  };

  const textField = (label: string, value: string, onChange: (value: string) => void, extra?: { type?: string; placeholder?: string }) => (
    <label className="remote-field">
      <span className="remote-field-label">{label}</span>
      <input
        className="config-add-source-input"
        type={extra?.type ?? "text"}
        placeholder={extra?.placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );

  const savedDraft = draft && servers.some((server) => server.id === draft.id) ? draft : null;
  const mcpServer = servers.find((server) => server.id === savedDraft?.id) ?? null;
  const dirty = draft ? draftChanged(draft, servers.find((server) => server.id === draft.id)) : false;

  return (
    <ConfigPanelShell embedded={embedded} title="远端" onClose={onClose}>
      {mcpOpen && mcpServer ? (
        <RemoteMcpPanel serverId={mcpServer.id} serverName={mcpServer.name} onBack={() => setMcpOpen(false)} />
      ) : (<>
      <div className="remote-status">
        <span>{`当前：${currentName}`}</span>
        <ConfigButton size="small" onClick={() => void selectById(null)} disabled={busy || selectedId === null}>
          本地
        </ConfigButton>
      </div>
      <ConfigSplitView>
        <ConfigSidebar>
          <ConfigSidebarGroupLabel>服务器</ConfigSidebarGroupLabel>
          <ConfigSidebarList>
            {servers.length === 0 && <ConfigEmptyState>还没有服务器</ConfigEmptyState>}
            {servers.map((server) => (
              <ConfigSidebarItem
                key={server.id}
                active={draft?.id === server.id}
                onClick={() => openDraft(server)}
                title={`${server.username}@${server.host}:${server.port}`}
              >
                <ConfigStatusDot active={server.id === selectedId} />
                <ConfigSidebarText>{server.name}</ConfigSidebarText>
                <span className="remote-row-meta">{server.osType === "windows" ? "Windows" : "Linux"}</span>
              </ConfigSidebarItem>
            ))}
          </ConfigSidebarList>
          <ConfigListAction
            onClick={(event) => {
              event.preventDefault();
              setDraft(emptyDraft());
              setStatus(null);
            }}
          >
            添加服务器
          </ConfigListAction>
          <div className="remote-import">
            <textarea
              className="config-add-source-input is-multiline"
              rows={4}
              placeholder="粘贴 servers.json"
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
            <div className="remote-import-actions">
              <ConfigButton size="small" disabled={busy || !pasted.trim()} onClick={() => void importServers(pasted)}>
                导入
              </ConfigButton>
              <ConfigButton size="small" onClick={() => fileRef.current?.click()}>
                选择文件
              </ConfigButton>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void file.text().then(importServers);
                }}
              />
            </div>
          </div>
        </ConfigSidebar>

        <ConfigDetail>
          {draft ? (
            <>
              <ConfigDetailHeader>
                <ConfigDetailHeaderInfo>
                  <ConfigDetailTitle>{draft.name || draft.host || "新服务器"}</ConfigDetailTitle>
                </ConfigDetailHeaderInfo>
                <ConfigDetailActions>
                  <ConfigButton size="small" onClick={() => void testDraft()} disabled={testing || !draft.host || !draft.username}>
                    {testing ? "…" : "测试连接"}
                  </ConfigButton>
                  <ConfigButton size="small" onClick={() => void selectById(draft.id)} disabled={busy || draft.isNew || draft.id === selectedId}>
                    使用这台
                  </ConfigButton>
                  <ConfigButton size="small" onClick={() => setMcpOpen(true)} disabled={!savedDraft}>
                    MCP
                  </ConfigButton>
                </ConfigDetailActions>
              </ConfigDetailHeader>
              <div className="remote-form">
                {textField("名称", draft.name, (value) => setDraft({ ...draft, name: value }))}
                {textField("主机", draft.host, (value) => setDraft({ ...draft, host: value }))}
                {textField("端口", draft.port, (value) => setDraft({ ...draft, port: value }))}
                {textField("用户名", draft.username, (value) => setDraft({ ...draft, username: value }))}
                {textField("密码", draft.password, (value) => setDraft({ ...draft, password: value }), {
                  type: "password",
                  placeholder: draft.hasPassword ? "留空保持不变" : undefined,
                })}
                {textField("密钥文件", draft.keyFile, (value) => setDraft({ ...draft, keyFile: value }))}
                <label className="remote-field">
                  <span className="remote-field-label">远端系统</span>
                  <select
                    className="config-add-source-input"
                    value={draft.osType}
                    onChange={(event) => setDraft({ ...draft, osType: event.target.value === "windows" ? "windows" : "linux" })}
                  >
                    <option value="linux">Linux</option>
                    <option value="windows">Windows</option>
                  </select>
                </label>
                <div className="remote-field remote-field-wide">
                  <span className="remote-field-label">工作路径</span>
                  <div className="remote-path-row">
                    <select
                      className="config-add-source-input"
                      value={draft.workPath}
                      onChange={(event) => setDraft({ ...draft, workPath: event.target.value })}
                    >
                      <option value="">登录目录</option>
                      {draft.workPaths.map((item) => (
                        <option key={item} value={item}>{item}</option>
                      ))}
                    </select>
                    <ConfigButton size="small" onClick={() => setPathOpen(!pathOpen)}>
                      +
                    </ConfigButton>
                  </div>
                  {pathOpen ? (
                    <div className="remote-path-row">
                      <input
                        className="config-add-source-input"
                        value={pathDraft}
                        placeholder={draft.osType === "windows" ? "C:/Users/hy/project" : "/root/project"}
                        autoFocus
                        onChange={(event) => setPathDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") addPath(draft);
                          if (event.key === "Escape") setPathOpen(false);
                        }}
                      />
                      <ConfigButton size="small" onClick={() => addPath(draft)}>
                        添加
                      </ConfigButton>
                    </div>
                  ) : null}
                </div>
              </div>
            </>
          ) : (
            <ConfigEmptyState>选择或添加一台服务器</ConfigEmptyState>
          )}
        </ConfigDetail>
      </ConfigSplitView>
      <ConfigFooter
        status={(
          <ConfigFooterStatus
            summary={error ?? status ?? (dirty ? "有未保存的修改" : (snapshot?.path ?? ""))}
            tone={error ? "error" : status?.startsWith("✗") ? "warning" : "default"}
          />
        )}
      >
        {draft && (
          <>
            <ConfigButton size="small" variant="danger" onClick={() => void removeDraft()} disabled={busy || !servers.some((server) => server.id === draft.id)}>
              删除
            </ConfigButton>
            <ConfigButton size="small" variant="primary" onClick={() => void saveDraft()} disabled={busy || !draft.host || !draft.username}>
              保存
            </ConfigButton>
          </>
        )}
      </ConfigFooter>
      </>)}
    </ConfigPanelShell>
  );
}
