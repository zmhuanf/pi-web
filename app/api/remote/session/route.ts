import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { readRemoteConfig } from "@/lib/zmhuanf/remote-servers";
import { readSessionChoice, writeSessionChoice } from "@/lib/zmhuanf/remote-sessions";

export const dynamic = "force-dynamic";

// 单个会话的远端选择：顶栏下拉切换时写这里，只影响这个会话
// 全局选中项（Settings › Remote）仍是新会话的起点

export async function GET(req: Request) {
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "";
  if (!sessionId) return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  try {
    const choice = readSessionChoice(sessionId);
    // hasChoice 区分「本会话选的是本地」与「本会话没选过」
    return NextResponse.json({ sessionId, serverId: choice ?? null, hasChoice: choice !== undefined });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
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
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const serverId = record.serverId === null ? null : typeof record.serverId === "string" ? record.serverId.trim() : undefined;
  if (!sessionId) return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  if (serverId === undefined) return NextResponse.json({ error: "serverId must be a string or null" }, { status: 400 });
  try {
    if (serverId && !readRemoteConfig().servers.some((server) => server.id === serverId)) {
      return NextResponse.json({ error: "Unknown server" }, { status: 400 });
    }
    writeSessionChoice(sessionId, serverId || null);
    return NextResponse.json({ sessionId, serverId });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
