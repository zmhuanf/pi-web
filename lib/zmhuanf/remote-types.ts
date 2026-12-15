// 远端服务器清单的共享类型，客户端与服务端都从这里取，避免各自维护一份字段

export type RemoteOsType = "linux" | "windows";

/** 一份可连接的远端服务器，字段对齐 YF-deploy 的 servers.json */
export interface RemoteServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  password: string;
  keyFile: string;
  keyPassphrase: string;
  osType: RemoteOsType;
  /** 连上后在目标机上的工作目录，空表示登录目录 */
  workPath: string;
  /** 工作路径的下拉候选，按服务器各存一份 */
  workPaths: string[];
}

/** 发给页面的形态：密码与密钥口令不外传，只说明是否已设置 */
export interface RemoteServerView extends Omit<RemoteServer, "password" | "keyPassphrase"> {
  hasPassword: boolean;
  hasKeyPassphrase: boolean;
}

export interface RemoteConfig {
  /** null 表示使用本机 */
  selectedId: string | null;
  servers: RemoteServer[];
}

export interface RemoteConfigView {
  selectedId: string | null;
  servers: RemoteServerView[];
}

/** `条目键(scope:name) → 勾选的服务器 id`，见 lib/zmhuanf/mcp-remote.ts */
export type McpRemoteTargets = Record<string, string[]>;

export function remoteServerView(server: RemoteServer): RemoteServerView {
  const { password, keyPassphrase, ...rest } = server;
  return { ...rest, hasPassword: password.length > 0, hasKeyPassphrase: keyPassphrase.length > 0 };
}

export function remoteConfigView(config: RemoteConfig): RemoteConfigView {
  return { selectedId: config.selectedId, servers: config.servers.map(remoteServerView) };
}

/** ssh 与 plink 都接受的登录名@主机 */
export function remoteLogin(server: Pick<RemoteServer, "username" | "host">): string {
  return `${server.username}@${server.host}`;
}
