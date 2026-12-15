import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";
import { readRemoteMcpServers, remoteMcpPath, writeRemoteMcpServers } from "@/lib/zmhuanf/remote-mcp";

export const dynamic = "force-dynamic";

// 一台远端服务器自己的 MCP 清单：连上它之后会话只用这些，本机 mcp.json 不参与

function snapshot(id: string, servers: unknown) {
  return { id, mcpServers: servers, path: remoteMcpPath() };
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  try {
    return NextResponse.json(snapshot(id, readRemoteMcpServers(id)));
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
  if (!isRecord(body) || typeof body.id !== "string" || !body.id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  if (!isRecord(body.mcpServers)) {
    return NextResponse.json({ error: "mcpServers must be an object" }, { status: 400 });
  }
  try {
    return NextResponse.json(snapshot(body.id, writeRemoteMcpServers(body.id, body.mcpServers)));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
