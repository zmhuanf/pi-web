// SSH 远程模式判定，供上游 resolveShellTools 决定用哪个 shell 工具：
// 远端只有 bash 时内置 powershell 工具会绕过 ssh 扩展打本机，故默认强制 bash；
// 远端是 Windows 时改用 powershell 工具，远端实现由 ssh 扩展提供

import { readSelectedServer } from "./remote-servers";
import { remoteLogin } from "./remote-types";

export const SSH_SHELL_ENV = "PI_WEB_SSH_SHELL";

export type SshRemoteShell = "bash" | "powershell";

export interface SshSelection {
  /** 登录名@主机，不含端口 */
  remote: string;
  shell: SshRemoteShell;
}

// 页面里选中的远端，写进模块内而非环境变量：测试与其它进程读不到它
let selection: SshSelection | null = null;

export function setSshSelection(next: SshSelection | null): void {
  selection = next;
}

export function sshSelection(): SshSelection | null {
  return selection;
}

/** 从远端清单同步选中项，会话创建前调用一次，之后 isSshSession 读到的就是它；给 sessionId 则按本会话的选择 */
export function syncSshSelection(sessionId?: string): SshSelection | null {
  const server = readSelectedServer(undefined, sessionId);
  setSshSelection(server
    ? { remote: remoteLogin(server), shell: server.osType === "windows" ? "powershell" : "bash" }
    : null);
  return selection;
}

export function isSshSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(selection?.remote || env.PI_WEB_SSH);
}

/** 远端是 Windows 时 SSH 会话改用 powershell 工具名 */
export function isSshPowerShell(env: NodeJS.ProcessEnv = process.env): boolean {
  if (selection?.remote) return selection.shell === "powershell";
  return isSshSession(env) && env[SSH_SHELL_ENV] === "powershell";
}
