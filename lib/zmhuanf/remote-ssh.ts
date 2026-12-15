import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 远端连接的公共件：plink 定位、hostkey 缓存、子进程收尾。
// 试连（remote-test）与 MCP 隧道（remote-tunnel）都用这一份，避免两套指纹逻辑走偏

// pi-plugin/ssh.ts 用同一个缓存文件，扩展那边信任过的主机这里也认
const HOSTKEY_STORE = join(tmpdir(), "pi-web-ssh-hostkeys.json");

export function remoteHostKey(remote: string, port: number): string | undefined {
  try {
    const store = JSON.parse(readFileSync(HOSTKEY_STORE, "utf8")) as Record<string, string>;
    return store[`${remote}:${port}`];
  } catch {
    return undefined;
  }
}

export function saveRemoteHostKey(remote: string, port: number, fingerprint: string): void {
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
    // 写失败只影响下次再信任一次
  }
}

export function findPlink(): string | undefined {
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

/** 登录名@主机；端口与凭据由调用方按自己的参数拼进去 */
export { remoteLogin as remoteLoginOf } from "./remote-types";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** 跑一条命令到结束；超时杀掉，输出按流收齐 */
export function runToEnd(bin: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout?.on("data", (data: Buffer) => out.push(data));
    child.stderr?.on("data", (data: Buffer) => err.push(data));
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

/** 持续收着 stderr，隧道进程起来后仍要能读出失败原因 */
export function collectStderr(child: ChildProcess, limit = 8192): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  child.stderr?.on("data", (data: Buffer) => {
    if (size >= limit) return;
    chunks.push(data);
    size += data.length;
  });
  return () => Buffer.concat(chunks).toString();
}
