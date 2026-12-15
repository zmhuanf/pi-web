import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../is-record";
import { readSelectedServer } from "./remote-servers";
import type { McpRemoteTargets, RemoteServer } from "./remote-types";
import { ensureRemoteTunnel } from "./remote-tunnel";

// Settings › MCP 里每个条目勾选的远端服务器：只有勾选了当前服务器，远端模式下才连它。
// 勾选结果单独存一份，不写进 mcp.json（那是 pi 的文件，加私有字段会污染）
// 勾了远端后，条目里 127.0.0.1 / localhost 的 URL 改走 SSH 隧道，打到远端那台

export type { McpRemoteTargets };

export function mcpRemoteTargetsPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-mcp-remote.json");
}

/** 条目的键：同一个名字在全局与项目里可以各有一份 */
export function mcpRemoteKey(scope: string, name: string): string {
  return `${scope}:${name}`;
}

export function readMcpRemoteTargets(agentDir?: string): McpRemoteTargets {
  const path = mcpRemoteTargetsPath(agentDir);
  if (!existsSync(path)) return {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    const targets = isRecord(raw) && isRecord(raw.targets) ? raw.targets : {};
    const result: McpRemoteTargets = {};
    for (const [key, value] of Object.entries(targets)) {
      if (!Array.isArray(value)) continue;
      result[key] = value.filter((id): id is string => typeof id === "string" && id.length > 0);
    }
    return result;
  } catch {
    return {};
  }
}

export function writeMcpRemoteTargets(targets: McpRemoteTargets, agentDir?: string): McpRemoteTargets {
  const path = mcpRemoteTargetsPath(agentDir);
  const cleaned: McpRemoteTargets = {};
  for (const [key, ids] of Object.entries(targets)) {
    cleaned[key] = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ targets: cleaned }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
  chmodSync(path, 0o600);
  return cleaned;
}

/** 一个条目勾选的服务器；没勾过就是空列表，远端模式下等于关闭 */
export function mcpRemoteTargetsOf(targets: McpRemoteTargets, scope: string, name: string): string[] {
  return targets[mcpRemoteKey(scope, name)] ?? [];
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

/** 条目里指向本机的 HTTP 地址；带变量或命令取值的地址不转发，交给 SDK 自己展开 */
function localEndpoint(url: string): { host: string; port: number } | null {
  if (url.includes("${") || url.includes("$(") || url.startsWith("!")) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!LOCAL_HOSTS.has(host)) return null;
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  return Number.isInteger(port) && port > 0 ? { host, port } : null;
}

async function rewriteUrl(url: string, server: RemoteServer): Promise<string | null> {
  const endpoint = localEndpoint(url);
  if (!endpoint) return null;
  const localPort = await ensureRemoteTunnel(server, endpoint.host, endpoint.port);
  const next = new URL(url);
  next.hostname = "127.0.0.1";
  next.port = String(localPort);
  return next.toString();
}

/**
 * 远端模式下筛掉没勾选当前服务器的条目，并把本机地址改写到隧道。
 * 选的是本地（没有激活的远端）时原样返回。
 */
export async function applyRemoteMcpPolicy<T extends { config: unknown; scope: string }>(
  desired: Map<string, T>,
  agentDir?: string,
): Promise<Map<string, T>> {
  const server = readSelectedServer(agentDir);
  if (!server) return desired;
  const targets = readMcpRemoteTargets(agentDir);
  const result = new Map<string, T>();
  const rewriting: { name: string; wanted: T; url: string }[] = [];
  for (const [name, wanted] of desired) {
    if (!mcpRemoteTargetsOf(targets, wanted.scope, name).includes(server.id)) continue;
    const config = wanted.config;
    if (!isRecord(config) || typeof config.url !== "string" || !localEndpoint(config.url)) {
      result.set(name, wanted);
      continue;
    }
    rewriting.push({ name, wanted, url: config.url });
  }
  // 并行建隧道：几条都指向本机时不必一条条等超时
  await Promise.all(rewriting.map(async ({ name, wanted, url }) => {
    try {
      const next = await rewriteUrl(url, server);
      if (next === null) {
        result.set(name, wanted);
        return;
      }
      result.set(name, { ...wanted, config: { ...(wanted.config as Record<string, unknown>), url: next } });
    } catch (error) {
      // 隧道起不来就不连这条，原因写进日志，面板上会显示为未连接
      console.warn(`[pi-web] MCP server "${name}" is skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  // 按原本的顺序重建，注册顺序与配置一致
  return new Map([...desired.keys()].filter((name) => result.has(name)).map((name) => [name, result.get(name) as T]));
}
