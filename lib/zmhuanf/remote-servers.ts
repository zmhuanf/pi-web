import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../is-record";
import type { RemoteConfig, RemoteOsType, RemoteServer } from "./remote-types";
import { readSessionChoice } from "./remote-sessions";

// 远端服务器清单：与 YF-deploy 的 servers.json 同构，页面里导入后落到
// ~/.pi/agent/pi-web-remote.json，pi-plugin/ssh.ts 按同一路径读取选中项

export function remoteConfigPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-remote.json");
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function asPort(value: unknown): number {
  const port = Number(asText(value) || 22);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 22;
}

function asOsType(value: unknown): RemoteOsType {
  return asText(value).toLowerCase().startsWith("win") ? "windows" : "linux";
}

/** 路径候选：去空去重，保持输入顺序 */
function asPathList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const result: string[] = [];
  for (const item of list) {
    const text = asText(item);
    if (text && !result.includes(text)) result.push(text);
  }
  return result;
}

/** 认同一台机器的兵据：id 变了也能认出是同一台 */
function addressOf(server: Pick<RemoteServer, "username" | "host" | "port">): string {
  return `${server.username}@${server.host}:${server.port}`;
}

/** 当前路径必须出现在候选里，否则下拉框选不中它 */
function withWorkPath(workPath: string, workPaths: string[]): { workPath: string; workPaths: string[] } {
  return workPath && !workPaths.includes(workPath) ? { workPath, workPaths: [workPath, ...workPaths] } : { workPath, workPaths };
}

/** 解析一台服务器的输入；缺 host 或用户名时返回 null，调用方跳过该项 */
export function normalizeServer(raw: unknown, fallbackId?: string): RemoteServer | null {
  if (!isRecord(raw)) return null;
  const host = asText(raw.host);
  const username = asText(raw.username ?? raw.user);
  if (!host || !username) return null;
  return {
    id: asText(raw.id) || fallbackId || randomUUID().replaceAll("-", "").slice(0, 12),
    name: asText(raw.name) || `${username}@${host}`,
    host,
    port: asPort(raw.port),
    username,
    password: asText(raw.password),
    keyFile: asText(raw.keyFile ?? raw.key_file),
    keyPassphrase: asText(raw.keyPassphrase ?? raw.key_passphrase),
    osType: asOsType(raw.osType ?? raw.os_type),
    ...withWorkPath(asText(raw.workPath ?? raw.work_path), asPathList(raw.workPaths ?? raw.work_paths)),
  };
}

/** 页面保存的整份清单；密码留空表示沿用同 id 已存的密码，除非显式清空 */
export function normalizeConfig(raw: unknown, existing: RemoteConfig = { selectedId: null, servers: [] }): RemoteConfig {
  const byId = new Map(existing.servers.map((server) => [server.id, server]));
  const byAddress = new Map(existing.servers.map((server) => [addressOf(server), server]));
  // servers.json 顶层就是数组，也接受包在 servers 字段里的对象
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.servers) ? raw.servers : [];
  const servers: RemoteServer[] = [];
  for (const item of list) {
    const parsed = normalizeServer(item);
    if (!parsed || servers.some((server) => server.id === parsed.id)) continue;
    const previous = byId.get(parsed.id) ?? byAddress.get(addressOf(parsed));
    const cleared = isRecord(item) && item.clearSecret === true;
    // 整份 servers.json 里没有的字段一律沿用已存的，粘贴覆盖不会丢工作路径
    const given = isRecord(item);
    const missing = (...keys: string[]) => !given || keys.every((key) => !(key in item));
    const workPath = missing("workPath", "work_path") ? (previous?.workPath ?? "") : parsed.workPath;
    const workPaths = missing("workPaths", "work_paths") ? (previous?.workPaths ?? []) : parsed.workPaths;
    servers.push({
      ...parsed,
      password: cleared || parsed.password ? parsed.password : (previous?.password ?? ""),
      keyPassphrase: cleared || parsed.keyPassphrase ? parsed.keyPassphrase : (previous?.keyPassphrase ?? ""),
      ...withWorkPath(workPath, workPaths),
    });
  }
  const selectedId = isRecord(raw) ? asText(raw.selectedId) : "";  return {
    selectedId: selectedId && servers.some((server) => server.id === selectedId) ? selectedId : null,
    servers,
  };
}

/** 读取整份清单；文件不存在或内容损坏时给出空清单，页面不因一份坏文件打不开 */
export function readRemoteConfig(agentDir?: string): RemoteConfig {
  const path = remoteConfigPath(agentDir);
  if (!existsSync(path)) return { selectedId: null, servers: [] };
  try {
    return normalizeConfig(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  } catch {
    return { selectedId: null, servers: [] };
  }
}

/** 原子写入：临时文件加 rename，写一半中断时旧文件仍可用 */
export function writeRemoteConfig(config: RemoteConfig, agentDir?: string): RemoteConfig {
  const path = remoteConfigPath(agentDir);
  const normalized = normalizeConfig(config, config);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
  chmodSync(path, 0o600);
  return normalized;
}

/** 当前会话要连的服务器：会话自己的选择优先，没有才用全局选中项 */
export function readSelectedServer(agentDir?: string, sessionId?: string): RemoteServer | null {
  const config = readRemoteConfig(agentDir);
  const own = sessionId ? readSessionChoice(sessionId, agentDir) : undefined;
  const id = own === undefined ? config.selectedId : own;
  return config.servers.find((server) => server.id === id) ?? null;
}

/** 页面保存：整份替换，返回规范化后的结果 */
export function saveRemoteConfig(raw: unknown): RemoteConfig {
  return writeRemoteConfig(normalizeConfig(raw, readRemoteConfig()));
}
