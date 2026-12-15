import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { remoteConfigPath, readRemoteConfig, saveRemoteConfig } from "@/lib/zmhuanf/remote-servers";
import { remoteConfigView } from "@/lib/zmhuanf/remote-types";
import { syncSshSelection } from "@/lib/zmhuanf/ssh-session";

export const dynamic = "force-dynamic";

// Settings › Remote：servers.json 形态的远端清单，与 pi-plugin/ssh.ts 共用
// ~/.pi/agent/pi-web-remote.json；选中项决定下一个会话连哪台，现有会话不变

function snapshot() {
  const config = readRemoteConfig();
  return { config: remoteConfigView(config), path: remoteConfigPath() };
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
  try {
    saveRemoteConfig(body);
    // 选中项立即生效：会话创建前读的是这份内存状态，无需重启服务
    syncSshSelection();
    return NextResponse.json(snapshot());
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
