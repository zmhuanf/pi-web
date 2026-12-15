import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RemoteServer } from "./remote-types";

// 页面上的「测试连接」：一次握手加一条 echo，确认凭据与主机可用。
// hostkey 缓存与 pi-plugin/ssh.ts 共用，测试通过后会话内不必再信任一次

const HOSTKEY_STORE = join(tmpdir(), "pi-web-ssh-hostkeys.json");
const TIMEOUT_MS = 15_000;

export interface RemoteTestResult {
  ok: boolean;
  message: string;
}

function hostKeyOf(remote: string, port: number): string | undefined {
  try {
    const store = JSON.parse(readFileSync(HOSTKEY_STORE, "utf8")) as Record<string, string>;
    return store[`${remote}:${port}`];
  } catch {
    return undefined;
  }
}

function saveHostKey(remote: string, port: number, fingerprint: string): void {
  let store: Record<string, string> = {};
  try {
    store = JSON.parse(readFileSync(HOSTKEY_STORE, "utf8")) as Record<string, string>;
  } catch {
    // 缓存损坏时重建
  }
  store[`${remote}:${port}`] = fingerprint;
  try {
    writeFileSync(HOSTKEY_STORE, JSON.stringify(store), "utf8");
  } catch {
    // 写失败只影响下次再测一次
  }
}

function findPlink(): string | undefined {
  const home = process.env.USERPROFILE || process.env.HOME;
  const candidates = [
    process.env.PLINK,
    home && join(home, "bin", "plink.exe"),
    home && join(home, "scoop", "shims", "plink.exe"),
    home && join(home, "scoop", "apps", "putty", "current", "plink.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const found = spawnSync("where", ["plink"], { encoding: "utf8" }).stdout?.split(/\r?\n/)[0]?.trim();
    return found && existsSync(found) ? found : undefined;
  } catch {
    return undefined;
  }
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function run(bin: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TIMEOUT_MS);
    child.stdout.on("data", (data: Buffer) => out.push(data));
    child.stderr.on("data", (data: Buffer) => err.push(data));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: error.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        timedOut,
      });
    });
  });
}

function failure(result: RunResult, fallback: string): RemoteTestResult {
  if (result.timedOut) return { ok: false, message: `连接超时（${TIMEOUT_MS / 1000}s）` };
  const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-3).join("\n");
  return { ok: false, message: detail || fallback };
}

/** key 认证走原生 ssh，密码认证走 plink；两者都以远端执行一条 echo 作为成功判据 */
export async function testRemoteServer(server: RemoteServer): Promise<RemoteTestResult> {
  const remote = `${server.username}@${server.host}`;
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
    const result = await run("ssh", args);
    if (result.code === 0 && result.stdout.includes(marker)) return { ok: true, message: "连接成功" };
    return failure(result, `ssh 退出码 ${result.code ?? "null"}`);
  }
  const plink = findPlink();
  if (!plink) return { ok: false, message: "密码登录需要 plink（scoop install putty 或 winget install PuTTY.PuTTY）" };
  const base = ["-ssh", "-no-antispoof", ...(server.port === 22 ? [] : ["-P", String(server.port)]), "-pw", server.password];
  const attempt = async (hostKey?: string) => run(plink, [
    ...base,
    "-batch",
    ...(hostKey ? ["-hostkey", hostKey] : []),
    remote,
    `echo ${marker}`,
  ]);
  let result = await attempt(hostKeyOf(remote, server.port));
  if (result.code !== 0) {
    // 首次连接没有可信指纹：从报错里取出来存下，再连一次
    const fingerprint = result.stderr.match(/SHA256:[A-Za-z0-9+/=]+/)?.[0];
    if (fingerprint) {
      saveHostKey(remote, server.port, fingerprint);
      result = await attempt(fingerprint);
    }
  }
  if (result.code === 0 && result.stdout.includes(marker)) return { ok: true, message: "连接成功" };
  return failure(result, `plink 退出码 ${result.code ?? "null"}`);
}
