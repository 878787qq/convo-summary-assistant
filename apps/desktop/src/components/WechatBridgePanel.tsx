import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Inbox, Loader2, LogOut, MessageSquare, QrCode, RefreshCw, Send, ShieldAlert } from 'lucide-react';
import { glassCardClass } from '@convo/ui';
import {
  describeInbound,
  fetchBridgeQr,
  getBridgeRuntime,
  logoutBridge,
  onBridgeEvent,
  sendBridgeText,
  startBridge,
  startBridgeLogin,
  type BridgeEvent,
  type BridgeInbound,
  type BridgeRuntime,
  type BridgeStatus,
} from '../services/wechatBridge';

/**
 * 微信通道面板。
 *
 * 这里只负责「看得见状态」和「手动测试一条」：登录扫码、连接状态、剩余额度、
 * 最近收到的消息。真正的自动推送由导出流程触发，遥控指令由 App 层处理。
 */
export default function WechatBridgePanel() {
  const [runtime, setRuntime] = useState<BridgeRuntime | null>(null);
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [messages, setMessages] = useState<{ id: string; text: string; at: number }[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'start' | 'login' | 'send' | 'logout' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);

  const refreshRuntime = useCallback(async () => {
    try {
      const next = await getBridgeRuntime();
      if (mounted.current) setRuntime(next);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refreshRuntime();
    return () => {
      mounted.current = false;
    };
  }, [refreshRuntime]);

  // 子进程是长轮询，状态会在后台自己变（扫码确认、令牌过期、窗口额度用完），
  // 所以用轮询兜底，事件只用来做「立刻响应」。
  useEffect(() => {
    let timer: number | undefined;
    const tick = async () => {
      try {
        const next = await startBridge();
        if (!mounted.current) return;
        setStatus(next);
        setRuntime((prev) => (prev === null ? prev : { ...prev, running: true, lastError: '' }));
        if (!next.loggedIn) {
          const image = await fetchBridgeQr();
          if (mounted.current) setQr(image);
        }
      } catch (cause) {
        if (!mounted.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    void tick();
    timer = window.setInterval(() => void tick(), 4000);
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onBridgeEvent((event: BridgeEvent) => {
      if (!mounted.current) return;
      if (event.event === 'inbound') {
        const inbound = event.data as BridgeInbound;
        setMessages((prev) =>
          [
            { id: inbound.messageId || `${inbound.receivedAt}`, text: describeInbound(inbound), at: inbound.receivedAt },
            ...prev,
          ].slice(0, 8),
        );
        return;
      }
      if (event.event === 'qr') {
        void fetchBridgeQr().then((image) => {
          if (mounted.current) setQr(image);
        });
        return;
      }
      if (event.event === 'exit') {
        setNotice('桥接进程已退出，重新打开面板会自动拉起。');
      }
    }).then((off) => {
      unlisten = off;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleStart = async () => {
    setBusy('start');
    setError('');
    setNotice('');
    try {
      const next = await startBridge();
      setStatus(next);
      await refreshRuntime();
      if (!next.loggedIn) await handleLogin();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleLogin = async () => {
    setBusy('login');
    setError('');
    try {
      const result = await startBridgeLogin();
      setNotice(result.reason ?? '二维码已刷新，请在微信里扫码。');
      const image = await fetchBridgeQr();
      setQr(image);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (text === '') return;
    setBusy('send');
    setError('');
    setNotice('');
    try {
      const result = await sendBridgeText(text);
      setDraft('');
      setNotice(
        result.quota?.warn
          ? '已发送。这个窗口快到 10 条上限了，请在微信里随便回一句，我才能继续发。'
          : `已发送（窗口剩 ${result.quota?.remaining ?? '未知'} 条）`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    setBusy('logout');
    setError('');
    try {
      await logoutBridge();
      setQr(null);
      setNotice('已退出微信通道，下次需要重新扫码。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const connected = status?.loggedIn === true;
  const badge = connected
    ? { text: '已连接', tone: 'bg-[#16A34A]/10 text-[#15803D]' }
    : status?.loggingIn
      ? { text: '等待扫码', tone: 'bg-[#B45309]/10 text-[#B45309]' }
      : { text: '未连接', tone: 'bg-[#6B7280]/10 text-[#6B7280]' };

  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-[#1F2937]">
            <MessageSquare size={16} /> 微信通道
          </h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            扫码绑定后，本机可以把生成的清单直接发到你的微信；你也能用微信发指令回来查状态。
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${badge.tone}`}>
          <CheckCircle2 size={13} /> {badge.text}
        </span>
      </div>

      <dl className="mt-4 grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">账号</dt>
          <dd className="mt-0.5 truncate text-sm font-semibold text-[#1F2937]">
            {status?.accountId || '—'}
          </dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">本窗口剩余可发</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">
            {connected ? `${status?.quota?.remaining ?? 0} 条` : '—'}
          </dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">上次收到消息</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">
            {status && status.lastInboundAt > 0
              ? new Date(status.lastInboundAt).toLocaleTimeString('zh-CN')
              : '—'}
          </dd>
        </div>
      </dl>

      {status?.mailbox?.enabled && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-[#4F6BFF]/6 px-3 py-2 text-[11.5px] leading-5 text-[#4B5563]">
          <Inbox size={13} className="mt-0.5 shrink-0 text-[#4F6BFF]" />
          <span>
            传话筒已开启：消息交给定时任务处理，待发回 {status.mailbox.pending} 条
            {status.mailbox.ownerPeerId === ''
              ? ' · 尚未绑定主人，下一条消息的发送者会被认领'
              : ` · 只认 ${status.mailbox.ownerPeerId}`}
          </span>
        </p>
      )}

      {runtime && (!runtime.nodeReady || !runtime.scriptReady) && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-[#B45309]/8 px-3 py-2 text-xs text-[#B45309]">
          <ShieldAlert size={14} className="mt-0.5 shrink-0" />
          <span>
            {!runtime.scriptReady
              ? `找不到桥接脚本：${runtime.script}。请把 bridge 目录放到软件安装目录下。`
              : `找不到 Node 运行时（当前尝试：${runtime.node}）。请安装 Node.js，或把 node.exe 放到安装目录的 node 子目录。`}
          </span>
        </p>
      )}

      {!connected && (
        <div className="mt-4 flex flex-col items-center gap-3 rounded-xl bg-white/60 px-4 py-5">
          {qr ? (
            <img src={qr} alt="微信登录二维码" className="h-44 w-44 rounded-lg bg-white object-contain" />
          ) : (
            <div className="flex h-44 w-44 items-center justify-center rounded-lg bg-white/80 text-[#9CA3AF]">
              <QrCode size={40} />
            </div>
          )}
          <p className="text-xs text-[#6B7280]">用微信扫码并确认，之后就能收推送、发指令。</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleLogin()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F6BFF] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
            >
              {busy === 'login' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              刷新二维码
            </button>
            <button
              type="button"
              onClick={() => void handleStart()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-[#1F2937] ring-1 ring-black/5 disabled:opacity-60"
            >
              {busy === 'start' ? <Loader2 size={13} className="animate-spin" /> : <QrCode size={13} />}
              启动桥接
            </button>
          </div>
        </div>
      )}

      {connected && (
        <>
          <div className="mt-4 flex gap-2">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleSend();
              }}
              placeholder="发一条测试消息给你自己"
              className="min-w-0 flex-1 rounded-lg bg-white px-3 py-2 text-sm text-[#1F2937] ring-1 ring-black/5 outline-none placeholder:text-[#9CA3AF]"
            />
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={busy !== null || draft.trim() === ''}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F6BFF] px-3 py-2 text-xs font-medium text-white disabled:opacity-60"
            >
              {busy === 'send' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
              发送
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-xs font-medium text-[#B91C1C] ring-1 ring-black/5 disabled:opacity-60"
            >
              {busy === 'logout' ? <Loader2 size={13} className="animate-spin" /> : <LogOut size={13} />}
              退出
            </button>
          </div>

          <p className="mt-2 text-[11px] text-[#9CA3AF]">
            微信限制：一个回复窗口最多连发 10 条，用完后你在微信里随便回一句就会重置。所以推送一律合并成一条。
          </p>

          <div className="mt-3 rounded-xl bg-white/60 px-3 py-2.5">
            <p className="text-[11px] text-[#9CA3AF]">最近收到的消息</p>
            {messages.length === 0 ? (
              <p className="mt-1 text-xs text-[#6B7280]">还没有。在微信里给机器人发一句试试。</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {messages.map((item) => (
                  <li key={`${item.id}-${item.at}`} className="truncate text-xs text-[#1F2937]">
                    <span className="text-[#9CA3AF]">{new Date(item.at).toLocaleTimeString('zh-CN')}</span>{' '}
                    {item.text}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {notice && <p className="mt-3 text-xs text-[#15803D]">{notice}</p>}
      {error && <p className="mt-3 text-xs text-[#B91C1C]">{error}</p>}
    </section>
  );
}
