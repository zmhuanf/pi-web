import { spawn, type ChildProcess } from "node:child_process";
import { createConnection, createServer } from "node:net";
import {
  collectStderr,
  findPlink,
  remoteHostKey,
  remoteLoginOf,
  saveRemoteHostKey,
} from "./remote-ssh";
import type { RemoteServer } from "./remote-types";

// MCP 条目的 127.0.0.1 地址在远端模式下要落在远端那台机器上：
// 按「服务器 + 目标端口」开一条 ssh -L 本地隧道，把 URL 改写到隧道端口。
// 隧道按需复用，空闲就关，切换服务器后旧隧道自然过期

const IDLE_MS = 10 * 60 * 1000;
const READY_TIMEOUT_MS = 8_000;

interface Tunnel {
  localPort: number;
  child: ChildProcess;
  timer?: NodeJS.Timeout;
  stderr: () => string;
}

const tunnels = new Map<string, Tunnel>();
// 连不上的目标短时间内不再重试：否则每次 prompt 的同步都要等一次超时
const FAILURE_BACKOFF_MS = 60_000;
const failures = new Map<string, { at: number; message: string }>();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("can't allocate a local port"))));
    });
  });
}

function portAccepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(800, () => done(false));
  });
}

async function waitForPort(port: number, child: ChildProcess): Promise<boolean> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.killed) return false;
    if (await portAccepts(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function forwardSpec(localPort: number, host: string, port: number): string {
  return `127.0.0.1:${localPort}:${host}:${port}`;
}

function startSsh(server: RemoteServer, localPort: number, host: string, port: number): ChildProcess {
  const args = [
    "-N",
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ExitOnForwardFailure=yes",
    "-o", `ConnectTimeout=${READY_TIMEOUT_MS / 1000}`,
    "-o", "ServerAliveInterval=30",
    "-L", forwardSpec(localPort, host, port),
    ...(server.keyFile ? ["-i", server.keyFile] : []),
    ...(server.port === 22 ? [] : ["-p", String(server.port)]),
    remoteLoginOf(server),
  ];
  return spawn("ssh", args, { stdio: ["ignore", "ignore", "pipe"] });
}

// 保持隧道进程存活的命令必须不依赖远端默认 shell：Windows 的 cmd 里没有 cat
function keepAliveCommand(server: RemoteServer): string {
	if (server.osType !== "windows") return "cat";
	const script = Buffer.from("[Console]::In.ReadToEnd() | Out-Null", "utf16le").toString("base64");
	return `powershell -NoProfile -NonInteractive -EncodedCommand ${script}`;
}

function startPlink(server: RemoteServer, localPort: number, host: string, port: number, hostKey?: string): ChildProcess {
  const bin = findPlink();
  if (!bin) throw new Error("密码登录需要 plink（scoop install putty 或 winget install PuTTY.PuTTY）");
  const remote = remoteLoginOf(server);
  const args = [
    "-ssh",
    "-no-antispoof",
    "-batch",
    ...(server.port === 22 ? [] : ["-P", String(server.port)]),
    "-pw", server.password,
    "-L", forwardSpec(localPort, host, port),
    ...(hostKey ? ["-hostkey", hostKey] : []),
		remote,
		// 常驻命令：stdin 保持打开，隧道随进程存活
		keepAliveCommand(server),
	];
  return spawn(bin, args, { stdio: ["pipe", "ignore", "pipe"] });
}

function stop(key: string): void {
  const tunnel = tunnels.get(key);
  if (!tunnel) return;
  clearTimeout(tunnel.timer);
  tunnels.delete(key);
  tunnel.child.kill();
}

function arm(key: string): void {
  const tunnel = tunnels.get(key);
  if (!tunnel) return;
  clearTimeout(tunnel.timer);
  tunnel.timer = setTimeout(() => stop(key), IDLE_MS);
  tunnel.timer.unref();
}

async function open(server: RemoteServer, host: string, port: number, key: string): Promise<number> {
  const localPort = await freePort();
  const spawnTunnel = (hostKey?: string) => (server.password
    ? startPlink(server, localPort, host, port, hostKey)
    : startSsh(server, localPort, host, port));
  let child = spawnTunnel(server.password ? remoteHostKey(remoteLoginOf(server), server.port) : undefined);
  let stderr = collectStderr(child);
  if (await waitForPort(localPort, child)) {
    tunnels.set(key, { localPort, child, stderr });
    arm(key);
    return localPort;
  }
  // 首次连接没有可信指纹：plink 的报错里带着它，存下后连一次
  const fingerprint = stderr().match(/SHA256:[A-Za-z0-9+/=]+/)?.[0];
  child.kill();
  if (!server.password || !fingerprint) {
    throw new Error(stderr().trim() || `隧道未在 ${READY_TIMEOUT_MS / 1000}s 内就绪`);
  }
  saveRemoteHostKey(remoteLoginOf(server), server.port, fingerprint);
  child = spawnTunnel(fingerprint);
  stderr = collectStderr(child);
  if (await waitForPort(localPort, child)) {
    tunnels.set(key, { localPort, child, stderr });
    arm(key);
    return localPort;
  }
  child.kill();
  throw new Error(stderr().trim() || `隧道未在 ${READY_TIMEOUT_MS / 1000}s 内就绪`);
}

/** 返回本地隧道端口；同服务器同目标端口复用已有隧道 */
export async function ensureRemoteTunnel(server: RemoteServer, host: string, port: number): Promise<number> {
  const key = `${server.id}|${host}|${port}`;
  const existing = tunnels.get(key);
  if (existing && existing.child.exitCode === null && !existing.child.killed) {
    arm(key);
    return existing.localPort;
  }
  if (existing) stop(key);
  const failed = failures.get(key);
  if (failed && Date.now() - failed.at < FAILURE_BACKOFF_MS) throw new Error(failed.message);
  try {
    const localPort = await open(server, host, port, key);
    failures.delete(key);
    return localPort;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.set(key, { at: Date.now(), message });
    throw error;
  }
}
