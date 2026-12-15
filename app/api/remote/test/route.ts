import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { isRecord } from "@/lib/is-record";
import { normalizeServer, readRemoteConfig } from "@/lib/zmhuanf/remote-servers";
import { testRemoteServer } from "@/lib/zmhuanf/remote-test";

export const dynamic = "force-dynamic";

// 测试连接：`id` 取已存的凭据，`server` 取表单里的值；表单密码留空时
// 沿用同 id 已存的那一份，和保存的行为一致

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
  if (!isRecord(body)) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const stored = readRemoteConfig().servers;
  const target = normalizeServer(body.server ?? stored.find((server) => server.id === body.id));
  if (!target) return NextResponse.json({ error: "Unknown server" }, { status: 400 });
  const previous = stored.find((server) => server.id === target.id);
  const result = await testRemoteServer({
    ...target,
    password: target.password || previous?.password || "",
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
