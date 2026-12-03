/**
 * 微信桥接层的前端入口。
 *
 * 真正的网络请求在独立 Node 进程里（`bridge/bridge.mjs`），这里只是把 Tauri 命令
 * 包成带类型的函数，并把子进程推上来的事件收成一条 `onBridgeEvent` 回调。
 *
 * 协议细节（为什么不能主动发第一条、一个窗口 10 条）见 `docs/WECHAT_BRIDGE.md`。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isDesktopRuntime } from './wechatExport';

/** 子进程事件名，与 Rust 侧 `BRIDGE_EVENT` 必须一致。 */
export const BRIDGE_EVENT = 'wechat-bridge-event';

/** 当前回复窗口还剩几条；窗口由用户的一条消息打开，一个窗口最多 10 条。 */
export interface BridgeQuota {
  used: number;
  remaining: number;
  /** 桥接层判断「快到上限了」，界面据此提醒用户回一句。 */
  warn?: boolean;
}

export interface BridgeStatus {
  loggedIn: boolean;
  accountId: string;
  userId: string;
  /** 最近一次收到消息的对方（主动推送就是发给它）。 */
  peerId: string;
  lastInboundAt: number;
  monitoring: boolean;
  loggingIn: boolean;
  lastError: string;
  quota: BridgeQuota;
  /** 文件信箱：把消息转给定时任务执行时的状态；老版本桥接没有这个字段。 */
  mailbox?: {
    enabled: boolean;
    ownerPeerId: string;
    dir: string;
    pending: number;
  };
  stateDir: string;
  qrPath: string;
}

/** 进程层面的状态：Node 在哪、脚本在哪、有没有真的在跑。 */
export interface BridgeRuntime {
  running: boolean;
  node: string;
  nodeReady: boolean;
  script: string;
  scriptReady: boolean;
  stateDir: string;
  lastError: string;
}

export interface BridgeInbound {
  peerId: string;
  conversationId: string;
  text: string;
  mediaCount: number;
  messageId: string;
  receivedAt: number;
}

export interface BridgeSendResult {
  clientId: string;
  serverMessageId: string;
  kind?: 'file' | 'image' | 'video';
  quota: BridgeQuota;
}

/** 子进程推送的事件；`data` 的形状随 `event` 变化。 */
export interface BridgeEvent {
  event: 'ready' | 'status' | 'qr' | 'login' | 'inbound' | 'exit' | string;
  data?: unknown;
}

function requireDesktop(): void {
  if (!isDesktopRuntime()) throw new Error('微信桥接只在桌面客户端可用');
}

export async function getBridgeRuntime(): Promise<BridgeRuntime> {
  if (!isDesktopRuntime()) {
    return { running: false, node: '', nodeReady: false, script: '', scriptReady: false, stateDir: '', lastError: '' };
  }
  return invoke<BridgeRuntime>('wechat_bridge_state');
}

/** 拉起子进程（已在跑就直接返回它的 status）。 */
export async function startBridge(): Promise<BridgeStatus> {
  requireDesktop();
  return invoke<BridgeStatus>('wechat_bridge_start');
}

export async function callBridge<T>(
  method: string,
  params?: Record<string, unknown>,
  timeoutMs?: number,
): Promise<T> {
  requireDesktop();
  return invoke<T>('wechat_bridge_call', { method, params: params ?? {}, timeoutMs });
}

/** 开始扫码登录；已登录时服务端会复用手上的令牌，不重新发码。 */
export async function startBridgeLogin(force = false): Promise<{ started: boolean; reason?: string }> {
  return callBridge('login.start', { force });
}

export async function sendBridgeText(text: string): Promise<BridgeSendResult> {
  return callBridge('send.text', { text });
}

/**
 * 发文件。带 `text` 时说明会先单独发一条（占一个额度），再发文件本身。
 * 上传大文件会慢，超时留给 3 分钟。
 */
export async function sendBridgeFile(path: string, text?: string): Promise<BridgeSendResult> {
  return callBridge('send.file', { path, text }, 180_000);
}

/** 二维码 PNG 的 data URL；还没生成（或文件被删）时为 null。 */
export async function fetchBridgeQr(): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  return invoke<string | null>('wechat_bridge_qr');
}

export async function stopBridge(): Promise<{ stopped: boolean }> {
  if (!isDesktopRuntime()) return { stopped: false };
  return invoke<{ stopped: boolean }>('wechat_bridge_stop');
}

export async function logoutBridge(): Promise<{ loggedOut: boolean }> {
  return callBridge('login.logout');
}

/** 订阅子进程事件；返回取消订阅函数，组件卸载时必须调用。 */
export async function onBridgeEvent(handler: (event: BridgeEvent) => void): Promise<UnlistenFn> {
  if (!isDesktopRuntime()) return () => {};
  return listen<BridgeEvent>(BRIDGE_EVENT, (payload) => handler(payload.payload));
}

/** 把入站事件收敛成面板要显示的一行字。 */
export function describeInbound(inbound: BridgeInbound): string {
  const text = inbound.text.trim();
  if (text !== '') return text;
  return inbound.mediaCount > 0 ? `[收到 ${inbound.mediaCount} 个附件]` : '[空消息]';
}
