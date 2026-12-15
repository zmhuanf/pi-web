import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../is-record";

// 会话级远端选择：每个会话可以连不同的电脑，互不影响
// `会话 id → 服务器 id`，null 表示这个会话明确用本机，没有记录则回落到全局选中项
// 会话 id 与 pi 的 sessionId 一致，pi-plugin/ssh.ts 按同路径同格式读取

export function remoteSessionsPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-remote-sessions.json");
}

type Choices = Record<string, string | null>;

function parse(agentDir?: string): Choices {
  const path = remoteSessionsPath(agentDir);
  if (!existsSync(path)) return {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(raw)) return {};
    const result: Choices = {};
    for (const [id, value] of Object.entries(raw)) {
      if (!id) continue;
      if (value === null) result[id] = null;
      else if (typeof value === "string" && value.trim()) result[id] = value.trim();
    }
    return result;
  } catch {
    return {};
  }
}

/** undefined 表示这个会话没有自己的选择，用全局选中项 */
export function readSessionChoice(sessionId: string, agentDir?: string): string | null | undefined {
  if (!sessionId) return undefined;
  return parse(agentDir)[sessionId];
}

export function writeSessionChoice(sessionId: string, serverId: string | null, agentDir?: string): Choices {
  const path = remoteSessionsPath(agentDir);
  const choices = parse(agentDir);
  choices[sessionId] = serverId;
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(choices, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
  chmodSync(path, 0o600);
  return choices;
}
