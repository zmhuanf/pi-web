import {
  findPlink,
  remoteHostKey,
  remoteLoginOf,
  runToEnd,
  saveRemoteHostKey,
  type RunResult,
} from "./remote-ssh";
import type { RemoteServer } from "./remote-types";

// 页面上的「测试连接」：一次握手加一条 echo，确认凭据与主机可用。
// hostkey 缓存与 ssh 扩展、MCP 隧道共用，测通之后连接不必再信任一次

const TIMEOUT_MS = 15_000;

export interface RemoteTestResult {
  ok: boolean;
  message: string;
}

function failure(result: RunResult, fallback: string): RemoteTestResult {
  if (result.timedOut) return { ok: false, message: `连接超时（${TIMEOUT_MS / 1000}s）` };
  const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-3).join("\n");
  return { ok: false, message: detail || fallback };
}

/** key 认证走原生 ssh，密码认证走 plink；两者都以远端执行一条 echo 作为成功判据 */
export async function testRemoteServer(server: RemoteServer): Promise<RemoteTestResult> {
  const remote = remoteLoginOf(server);
  const marker = "pi-web-ok";
  if (!server.password) {
    const args = [
      "-o", "BatchMode=yes",
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", `ConnectTimeout=${TIMEOUT_MS / 1000}`,
      ...(server.keyFile ? ["-i", server.keyFile] : []),
      ...(server.port === 22 ? [] : ["-p", String(server.port)]),
      remote,
      `echo ${marker}`,
    ];
    const result = await runToEnd("ssh", args, TIMEOUT_MS);
    if (result.code === 0 && result.stdout.includes(marker)) return { ok: true, message: "连接成功" };
    return failure(result, `ssh 退出码 ${result.code ?? "null"}`);
  }
  const plink = findPlink();
  if (!plink) return { ok: false, message: "密码登录需要 plink（scoop install putty 或 winget install PuTTY.PuTTY）" };
  const base = [
    "-ssh",
    "-no-antispoof",
    ...(server.port === 22 ? [] : ["-P", String(server.port)]),
    "-pw", server.password,
  ];
  const attempt = async (hostKey?: string) => runToEnd(plink, [
    ...base,
    "-batch",
    ...(hostKey ? ["-hostkey", hostKey] : []),
    remote,
    `echo ${marker}`,
  ], TIMEOUT_MS);
  let result = await attempt(remoteHostKey(remote, server.port));
  if (result.code !== 0) {
    const fingerprint = result.stderr.match(/SHA256:[A-Za-z0-9+/=]+/)?.[0];
    if (fingerprint) {
      saveRemoteHostKey(remote, server.port, fingerprint);
      result = await attempt(fingerprint);
    }
  }
  if (result.code === 0 && result.stdout.includes(marker)) return { ok: true, message: "连接成功" };
  return failure(result, `plink 退出码 ${result.code ?? "null"}`);
}
