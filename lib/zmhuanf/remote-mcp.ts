import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../is-record";
import { mcpConfigKey } from "../mcp-config-key";
import { findPlink, remoteHostKey } from "./remote-ssh";
import { readSelectedServer } from "./remote-servers";
import { remoteLogin, type RemoteServer } from "./remote-types";
import { ensureRemoteTunnel } from "./remote-tunnel";

// 每台远端服务器一份自己的 MCP 清单，连上它之后只连这些：
// - stdio 条目改写成 ssh/plink 在目标机上跑，stdin/stdout 直接透传 JSON-RPC
// - 127.0.0.1 / localhost 的 HTTP 条目走 SSH 隧道打到目标机
// 本机 mcp.json 与项目 .pi/mcp.json 在远端模式下完全不参与

export function remoteMcpPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-remote-mcp.json");
}

type McpServerConfigs = Record<string, Record<string, unknown>>;
type RemoteMcpFile = Record<string, McpServerConfigs>;

function parseFile(agentDir?: string): RemoteMcpFile {
  const path = remoteMcpPath(agentDir);
  if (!existsSync(path)) return {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(raw) || !isRecord(raw.servers)) return {};
    const result: RemoteMcpFile = {};
    for (const [id, value] of Object.entries(raw.servers)) {
      if (!isRecord(value) || !isRecord(value.mcpServers)) continue;
      result[id] = unwrapServers(normalizeMcpServers(value.mcpServers));
    }
    return result;
  } catch {
    return {};
  }
}

/** 只留对象形式的条目，其余丢弃；与 pi 读取 mcp.json 的宽容度一致 */
export function normalizeMcpServers(raw: unknown): McpServerConfigs {
  if (!isRecord(raw)) return {};
  const result: McpServerConfigs = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name && isRecord(value)) result[name] = value;
  }
  return result;
}

/** 兼容早期把整段 { mcpServers: ... } 存进来的数据，解包回条目表 */
function unwrapServers(servers: McpServerConfigs): McpServerConfigs {
  const keys = Object.keys(servers);
  if (keys.length === 1 && keys[0] === "mcpServers" && isRecord(servers.mcpServers)) {
    return normalizeMcpServers(servers.mcpServers);
  }
  return servers;
}

export function readRemoteMcpServers(serverId: string, agentDir?: string): McpServerConfigs {
  return parseFile(agentDir)[serverId] ?? {};
}

export function writeRemoteMcpServers(serverId: string, servers: unknown, agentDir?: string): McpServerConfigs {
  const path = remoteMcpPath(agentDir);
  const file = parseFile(agentDir);
  const normalized = unwrapServers(normalizeMcpServers(servers));
  file[serverId] = normalized;
  mkdirSync(dirname(path), { recursive: true });
  const body = { servers: Object.fromEntries(Object.entries(file).map(([id, mcpServers]) => [id, { mcpServers }])) };
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
  chmodSync(path, 0o600);
  return normalized;
}

/** POSIX 单引号字面量：远端 shell 会原样还原这个参数 */
function posixQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** 远端命令一行：环境变量内联给 env，命令与参数逐个加引号 */
function remoteCommandLine(config: Record<string, unknown>): string {
  const parts = [config.command, ...(Array.isArray(config.args) ? config.args : [])]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .map(posixQuote);
  const env = isRecord(config.env)
    ? Object.entries(config.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    : [];
  const prefix = env.length > 0 ? `env ${env.map(([key, value]) => posixQuote(`${key}=${value}`)).join(" ")} ` : "";
  return `${prefix}${parts.join(" ")}`;
}

/** stdio 条目改成 ssh/plink 启动；Windows 远端的 shell 语义不同，暂不支持 */
export function remoteStdioConfig(config: Record<string, unknown>, server: RemoteServer): Record<string, unknown> | null {
  if (server.osType === "windows") return null;
  // 本机语义的 command/args/env/cwd 已内联进远端命令，不能再传给 ssh
  const rest = { ...config };
  delete rest.command;
  delete rest.args;
  delete rest.env;
  delete rest.cwd;
  const script = remoteCommandLine(config);
  if (script.trim() === "") return null;
  if (server.password) {
    const plink = findPlink() ?? "plink";
    const hostKey = remoteHostKey(remoteLogin(server), server.port);
    return {
      ...rest,
      command: plink,
      args: [
        "-ssh",
        "-batch",
        "-no-antispoof",
        ...(server.port === 22 ? [] : ["-P", String(server.port)]),
        "-pw", server.password,
        ...(hostKey ? ["-hostkey", hostKey] : []),
        remoteLogin(server),
        script,
      ],
    };
  }
  return {
    ...rest,
    command: "ssh",
    args: [
      "-T",
      "-o", "BatchMode=yes",
      "-o", "StrictHostKeyChecking=accept-new",
      ...(server.keyFile ? ["-i", server.keyFile] : []),
      ...(server.port === 22 ? [] : ["-p", String(server.port)]),
      remoteLogin(server),
      script,
    ],
  };
}

/** 没有 codemode 沙箱时，只脚本能碰到的工具改用 tool_search 提供 */
function withReachableExposure(config: Record<string, unknown>, codemodeAvailable: boolean): Record<string, unknown> {
  if (codemodeAvailable) return config;
  const reachable = (value: unknown) => (value === "codemode" ? "deferred" : value);
  const toolExposure = isRecord(config.toolExposure)
    ? Object.fromEntries(Object.entries(config.toolExposure).map(([tool, value]) => [tool, reachable(value)]))
    : undefined;
  return {
    ...config,
    exposure: reachable(config.exposure ?? "codemode"),
    ...(toolExposure ? { toolExposure } : {}),
  };
}

/**
 * 远端模式下这一轮要注册的服务器：只有选中那台机器的清单，本机的不参与。
 * 没有选中的远端时返回 null，交回本机 mcp.json 那条路。
 */
export function remoteDesiredServers<T>(agentDir?: string, codemodeAvailable = true, sessionId?: string): Map<string, T> | null {
  const server = readSelectedServer(agentDir, sessionId);
  if (!server) return null;
  const desired = new Map<string, T>();
  for (const [name, raw] of Object.entries(readRemoteMcpServers(server.id, agentDir))) {
    if (raw.enabled === false) continue;
    let config: Record<string, unknown> = raw;
    if (typeof raw.command === "string") {
      const stdio = remoteStdioConfig(raw, server);
      if (!stdio) {
        console.warn(`[pi-web] MCP server "${name}" is skipped: ${server.osType === "windows" ? "远端是 Windows，暂不支持 stdio 条目" : "缺少 command"}`);
        continue;
      }
      config = stdio;
    }
    desired.set(name, {
      config: withReachableExposure(config, codemodeAvailable),
      scope: "global",
      target: {
        scope: "global",
        sourcePath: `remote:${server.id}:mcp`,
        name,
        configKey: mcpConfigKey(raw),
      },
    } as unknown as T);
  }
  return desired;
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

/** 把本机地址改写到隧道端口；隧道起不来的条目本轮不连 */
export async function applyRemoteMcpTunnels<T extends { config: unknown }>(
  desired: Map<string, T>,
  agentDir?: string,
  sessionId?: string,
): Promise<Map<string, T>> {
  const server = readSelectedServer(agentDir, sessionId);
  if (!server || desired.size === 0) return desired;
  const result = new Map<string, T>();
  const rewriting: { name: string; wanted: T; url: string }[] = [];
  for (const [name, wanted] of desired) {
    const config = wanted.config;
    if (!isRecord(config) || typeof config.url !== "string" || !localEndpoint(config.url)) {
      result.set(name, wanted);
      continue;
    }
    rewriting.push({ name, wanted, url: config.url });
  }
  await Promise.all(rewriting.map(async ({ name, wanted, url }) => {
    const endpoint = localEndpoint(url) as { host: string; port: number };
    try {
      const localPort = await ensureRemoteTunnel(server, endpoint.host, endpoint.port);
      const next = new URL(url);
      next.hostname = "127.0.0.1";
      next.port = String(localPort);
      result.set(name, { ...wanted, config: { ...(wanted.config as Record<string, unknown>), url: next.toString() } });
    } catch (error) {
      console.warn(`[pi-web] MCP server "${name}" is skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  // 按原本的顺序重建，注册顺序与配置一致
  return new Map([...desired.keys()].filter((name) => result.has(name)).map((name) => [name, result.get(name) as T]));
}
