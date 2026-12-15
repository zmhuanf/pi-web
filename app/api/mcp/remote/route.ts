import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";
import {
  mcpRemoteTargetsPath,
  readMcpRemoteTargets,
  writeMcpRemoteTargets,
} from "@/lib/zmhuanf/mcp-remote";
import type { McpRemoteTargets } from "@/lib/zmhuanf/remote-types";
import { readRemoteConfig } from "@/lib/zmhuanf/remote-servers";
import { remoteServerView } from "@/lib/zmhuanf/remote-types";

export const dynamic = "force-dynamic";

// Settings › MCP 详情里的「远端服务器」勾选：存的是「条目 → 勾选的服务器 id」，
// 与 ~/.pi/agent/pi-web-mcp-remote.json 一一对应；远端模式下没勾选当前服务器的条目不连

function snapshot(targets: McpRemoteTargets = readMcpRemoteTargets()) {
  const config = readRemoteConfig();
  return {
    targets,
    servers: config.servers.map(remoteServerView),
    activeId: config.selectedId,
    path: mcpRemoteTargetsPath(),
  };
}

export async function GET() {
  try {
    return NextResponse.json(snapshot());
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.key !== "string" || !body.key) {
    return NextResponse.json({ error: "key must be a non-empty string" }, { status: 400 });
  }
  const serverIds = Array.isArray(body.serverIds)
    ? body.serverIds.filter((id): id is string => typeof id === "string")
    : null;
  if (!serverIds) return NextResponse.json({ error: "serverIds must be an array" }, { status: 400 });
  try {
    const targets = readMcpRemoteTargets();
    const next = { ...targets, [body.key]: serverIds };
    if (serverIds.length === 0) delete next[body.key];
    return NextResponse.json(snapshot(writeMcpRemoteTargets(next)));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
