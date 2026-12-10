/**
 * agent 的「抓取微信聊天记录」窗口。
 *
 * 一次走完四步：
 *  1. 只读扫描本机会话（不读正文、不写文件）；
 *  2. 按「群聊 / 好友」自动分组，用户可以改名、新建分类、把会话换个分类，
 *     分类只记在本机，下次打开同一台电脑仍然生效；
 *  3. 勾选要保留的会话，选时间范围（默认由用户每次决定）；
 *  4. 一键导出并逐条导入软件：已经在软件里的会话自动合并进原会话，
 *     不会出现两条同名会话。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  FolderPlus,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react';
import { cn, ghostButtonClass, glassCardClass, inputClass, primaryButtonClass } from '@convo/ui';
import type { ConversationRecord } from '@convo/shared';
import {
  WeChatExportCancelled,
  WeChatExportError,
  cancelExport,
  exportItems,
  getEnvironment,
  isDesktopRuntime,
  listAccounts,
  listChats,
  prepareEnvironment,
  runExport,
  type ChatInfo,
  type ExportRequest,
  type ListResult,
  type SingleExport,
  type WeChatEnvironment
} from '../services/wechatExport';
import { parentDirectory } from '../services/exportHistory';
import {
  addCategory,
  assignChat,
  categoryOf,
  groupChats,
  loadFetchCategories,
  removeCategory,
  renameCategory,
  saveFetchCategories,
  type FetchCategoryPrefs
} from '../services/wechatFetchCategories';
import { loadFetchOptions, saveFetchOptions } from '../services/wechatFetchOptions';
import { fetchProgress } from '../services/wechatFetchProgress';

export interface FetchImportSummary {
  added: number;
  merged: number;
  mergedMessages: number;
  focusId?: string;
  message?: string;
}

interface WeChatFetchDialogProps {
  open: boolean;
  onClose: () => void;
  /** 已导入的会话，用来标记「已导入（抓取后会自动合并）」。 */
  records: ConversationRecord[];
  /** 逐条导入一个导出目录；由上层复用批量导入的合并逻辑。 */
  onImportPaths: (paths: string[]) => Promise<FetchImportSummary>;
  /** 抓取完成后跳到会话页查看结果。 */
  onOpenConversations?: (recordId?: string) => void;
}

type Phase = 'idle' | 'scanning' | 'ready' | 'running' | 'done' | 'failed';
type RangeMode = 'all' | '30d' | '180d' | 'custom';

interface ChatProgress {
  state: 'pending' | 'running' | 'done' | 'failed';
  message?: string;
}

const RANGE_LABELS: Array<{ value: RangeMode; label: string; hint: string }> = [
  { value: 'all', label: '全部历史', hint: '本机保存的全部消息，首次抓取最完整' },
  { value: '30d', label: '最近 30 天', hint: '只取近 30 天，适合日常补新' },
  { value: '180d', label: '最近半年', hint: '半年内的消息' },
  { value: 'custom', label: '自定义', hint: '自己选开始与结束日期' }
];

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function dayStartIso(value: string): string {
  // 用户选的是本地日历日；按本地 0 点解释，再交给导出核心比较。
  return new Date(`${value}T00:00:00`).toISOString();
}

function formatActivity(seconds?: number): string {
  if (!seconds) return '';
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date);
}

export default function WeChatFetchDialog({
  open,
  onClose,
  records,
  onImportPaths,
  onOpenConversations
}: WeChatFetchDialogProps) {
  const [prefs, setPrefs] = useState<FetchCategoryPrefs>(() => loadFetchCategories());
  const [phase, setPhase] = useState<Phase>('idle');
  const [env, setEnv] = useState<WeChatEnvironment | null>(null);
  const [dbDir, setDbDir] = useState('');
  const [accounts, setAccounts] = useState<Array<{ name: string; dbDir: string }>>([]);
  const [catalog, setCatalog] = useState<ListResult | null>(null);
  const [chats, setChats] = useState<ChatInfo[]>([]);
  const [activeCategory, setActiveCategory] = useState('群聊');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [range, setRange] = useState<RangeMode>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [includeMedia, setIncludeMedia] = useState(() => loadFetchOptions().includeMedia);
  const [consented, setConsented] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<Record<string, ChatProgress>>({});
  const [runningName, setRunningName] = useState('');
  /** 扫描阶段进度：环境检查 → 准备运行环境 → 读账号 → 列会话 → 完成。 */
  const [scanStep, setScanStep] = useState(0);
  const [scanLabel, setScanLabel] = useState('');
  /** 导出核心返回后为 true：进度条的第一小步完成。 */
  const [exportReady, setExportReady] = useState(false);
  const [lastFocus, setLastFocus] = useState<string | undefined>();
  /** 分类改名：点铅笔后原地变成输入框，回车保存、Esc 取消。 */
  const [editing, setEditing] = useState<{ from: string; value: string } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    saveFetchCategories(prefs);
  }, [prefs]);

  useEffect(() => {
    saveFetchOptions({ includeMedia });
  }, [includeMedia]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    setScanStep(0);
    setScanLabel('');
    setPhase((current) => (current === 'running' || current === 'done' ? current : chats.length > 0 ? 'ready' : 'idle'));
  }, [open, chats.length]);

  /**
   * 打开窗口就先读一次账号：账号下拉框不用等用户点「扫描」才出现。
   * 环境还没准备好时静默跳过，真正扫描时再走准备流程并给出提示。
   */
  useEffect(() => {
    if (!open || !isDesktopRuntime()) return;
    let cancelled = false;
    void (async () => {
      try {
        const current = await getEnvironment();
        if (cancelled) return;
        setEnv(current);
        if (!current.ready) return;
        const result = await listAccounts();
        if (cancelled) return;
        setAccounts(result.accounts);
        if (result.error) setError(result.error);
        setDbDir((value) => value || (result.accounts.length === 1 ? result.accounts[0].dbDir : ''));
      } catch {
        // 预加载失败不打扰用户；点扫描时会给出具体原因。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const importedUsernames = useMemo(() => {
    const set = new Set<string>();
    for (const record of records) {
      const username = record.sourceMeta?.chatUsername?.trim().toLowerCase();
      if (username) set.add(username);
    }
    return set;
  }, [records]);

  const groups = useMemo(() => groupChats(chats, prefs), [chats, prefs]);
  const activeGroup = groups.find((group) => group.name === activeCategory) ?? groups[0];
  const visibleChats = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return (activeGroup?.chats ?? []).filter((chat) => {
      if (!keyword) return true;
      return `${chat.name} ${chat.username}`.toLowerCase().includes(keyword);
    });
  }, [activeGroup, query]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedChats = useMemo(
    () => chats.filter((chat) => selectedSet.has(chat.username)),
    [chats, selectedSet]
  );

  const progressView = fetchProgress({
    totalChats: selectedChats.length,
    exportReady,
    states: selectedChats.map((chat) => progress[chat.username]?.state),
    finished: phase === 'done'
  });
  const progressLabel =
    phase === 'done'
      ? '全部完成'
      : !exportReady
        ? '正在导出本机聊天记录…'
        : runningName
          ? `正在导入：${runningName}`
          : '正在逐条导入会话…';
  const scanPercent = Math.min(100, Math.round((scanStep / 5) * 100));

  const commitRename = () => {
    if (!editing) return;
    const next = editing.value.trim();
    if (next && next !== editing.from) {
      const updated = renameCategory(prefs, editing.from, next);
      setPrefs(updated);
      if (activeCategory === editing.from && updated.categories.includes(next.slice(0, 12))) {
        setActiveCategory(next.slice(0, 12));
      }
    }
    setEditing(null);
  };

  const commitAdd = () => {
    if (adding === null) return;
    const name = adding.trim();
    if (name) {
      const updated = addCategory(prefs, name);
      setPrefs(updated);
      setActiveCategory(name.slice(0, 12));
    }
    setAdding(null);
  };

  const toggleChat = (username: string) => {
    setSelected((current) =>
      current.includes(username) ? current.filter((item) => item !== username) : [...current, username]
    );
  };

  const toggleCategory = () => {
    const names = visibleChats.map((chat) => chat.username);
    const allSelected = names.length > 0 && names.every((name) => selectedSet.has(name));
    setSelected((current) =>
      allSelected ? current.filter((name) => !names.includes(name)) : [...new Set([...current, ...names])]
    );
  };

  const scan = async () => {
    if (!consented) {
      setError('请先勾选「仅抓取本人账号或已获授权数据」的确认。');
      return;
    }
    setPhase('scanning');
    setError('');
    setScanStep(1);
    setScanLabel('检查本机微信环境…');
    setNotice('正在只读检查本机微信环境……首次使用需要准备离线运行环境，可能需要一两分钟。');
    try {
      let current = await getEnvironment();
      if (!current.runtimeOk) throw new Error('本机缺少可用的 Python 运行环境，无法读取微信数据库。');
      setScanStep(2);
      setScanLabel(current.ready ? '运行环境已就绪…' : '首次准备离线运行环境，可能需要一两分钟…');
      if (!current.ready) current = await prepareEnvironment();
      setEnv(current);
      setScanStep(3);
      setScanLabel('读取微信账号…');
      const accountResult = await listAccounts();
      setAccounts(accountResult.accounts);
      if (accountResult.error) setError(accountResult.error);
      const picked = dbDir || accountResult.accounts[0]?.dbDir || '';
      if (accountResult.multiple && !dbDir) {
        setDbDir('');
        setPhase('idle');
        setScanStep(0);
        setScanLabel('');
        setNotice('检测到多个微信账号，请先选择要抓取哪个账号。');
        return;
      }
      setDbDir(picked);
      setScanStep(4);
      setScanLabel('列出本机会话（只读元数据）…');
      setNotice('正在列出本机会话（只读元数据，不读聊天正文）……');
      const listed = await listChats('', picked || undefined, true);
      setCatalog(listed);
      setChats(listed.chats);
      setScanStep(5);
      setScanLabel('扫描完成');
      setPhase('ready');
      setNotice(
        `共发现 ${listed.chat_count} 个会话${listed.contacts_available ? '' : '（本机通讯录不可用，名称可能显示为账号）'}。` +
          '消息正文尚未读取，勾选后才开始导出。'
      );
    } catch (scanError) {
      setPhase('failed');
      setError(scanError instanceof Error ? scanError.message : String(scanError));
    }
  };

  const validateRange = (): string | undefined => {
    if (range !== 'custom') return undefined;
    if (!startDate || !endDate) return '请选择开始日期和结束日期。';
    if (dayStartIso(startDate) >= dayStartIso(endDate)) return '结束日期必须晚于开始日期。';
    return undefined;
  };

  const start = async () => {
    if (selectedChats.length === 0) {
      setError('请至少勾选一个要保留的聊天对象。');
      return;
    }
    const rangeError = validateRange();
    if (rangeError) {
      setError(rangeError);
      return;
    }
    setError('');
    setPhase('running');
    setExportReady(false);
    const initial: Record<string, ChatProgress> = {};
    for (const chat of selectedChats) initial[chat.username] = { state: 'pending' };
    setProgress(initial);

    try {
      const request: ExportRequest = {
        chats: selectedChats.map((chat) => chat.username),
        dbDir: dbDir.trim() || undefined
      };
      if (range === 'all') request.allHistory = true;
      else if (range === 'custom') {
        request.start = dayStartIso(startDate);
        request.end = dayStartIso(endDate);
      } else {
        request.start = daysAgoIso(range === '30d' ? 30 : 180);
      }
      if (includeMedia) {
        request.includeMedia = true;
        request.mediaKinds = ['image', 'sticker', 'voice', 'video', 'file'];
      }

      setNotice(`正在抓取 ${selectedChats.length} 个会话${includeMedia ? '（含本机已缓存的图片/语音等媒体）' : '（仅文字）'}……`);
      const exported = await runExport(request);
      setExportReady(true);
      const items = exportItems(exported);
      const byUsername = new Map<string, SingleExport>();
      for (const item of items) byUsername.set(item.chat_username.toLowerCase(), item);

      let added = 0;
      let merged = 0;
      let mergedMessages = 0;
      let focusId: string | undefined;
      for (const chat of selectedChats) {
        const key = chat.username.toLowerCase();
        const item = byUsername.get(key);
        if (!item) {
          setProgress((current) => ({
            ...current,
            [chat.username]: { state: 'failed', message: '这个时间范围内没有消息，未生成目录' }
          }));
          continue;
        }
        setRunningName(chat.name);
        setProgress((current) => ({ ...current, [chat.username]: { state: 'running' } }));
        try {
          const summary = await onImportPaths([parentDirectory(item.json_file)]);
          added += summary.added;
          merged += summary.merged;
          mergedMessages += summary.mergedMessages;
          focusId = focusId ?? summary.focusId;
          setProgress((current) => ({
            ...current,
            [chat.username]: {
              state: 'done',
              message:
                summary.merged > 0
                  ? `合并到已有会话，新增 ${summary.mergedMessages} 条消息`
                  : `已导入 ${summary.added} 条会话`
            }
          }));
        } catch (importError) {
          setProgress((current) => ({
            ...current,
            [chat.username]: {
              state: 'failed',
              message: importError instanceof Error ? importError.message : String(importError)
            }
          }));
        }
      }
      setLastFocus(focusId);
      setPhase('done');
      setRunningName('');
      const parts = [
        `抓取完成：${items.length} 个会话、${items.reduce((sum, item) => sum + item.messages, 0)} 条消息。`,
        added > 0 ? `新增 ${added} 条会话` : '',
        merged > 0 ? `${merged} 条合并进已有会话（补入 ${mergedMessages} 条消息）` : '',
        includeMedia
          ? `媒体导出 ${items.reduce((sum, item) => sum + (item.media?.exported ?? 0), 0)} 个、本机缺失 ${items.reduce((sum, item) => sum + (item.media?.missing ?? 0), 0)} 个。`
          : '本次只抓取文字，未复制媒体文件。'
      ].filter(Boolean);
      setNotice(parts.join(' '));
    } catch (runError) {
      setRunningName('');
      if (runError instanceof WeChatExportCancelled) {
        setPhase('ready');
        setNotice('抓取已取消，没有保留半写产物。');
      } else if (runError instanceof WeChatExportError) {
        setPhase('failed');
        setError(
          runError.needsSelection
            ? `有会话名称无法唯一确定，请改用更完整的名称重新勾选。${runError.hint}`
            : runError.message
        );
      } else {
        setPhase('failed');
        setError(runError instanceof Error ? runError.message : String(runError));
      }
    }
  };

  const stop = async () => {
    try {
      await cancelExport();
      setNotice('正在终止抓取进程……');
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : String(cancelError));
    }
  };

  if (!open) return null;

  const desktop = isDesktopRuntime();
  const busy = phase === 'running' || phase === 'scanning';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4 backdrop-blur-sm">
      <div className="flex h-[86vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-white/60 bg-[#F7F8FC] shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-[#E5E7EB] bg-white/80 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-[#1F2937]">抓取微信聊天记录</h2>
            <p className="mt-1 text-xs text-[#6B7280]">
              先分类、再挑选要保留的聊天对象，最后一次导入；已在软件里的会话会自动合并到原会话。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-full p-1.5 text-[#6B7280] transition hover:bg-[#0F172A]/5 disabled:opacity-40"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </header>

        {!desktop ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center">
            <div>
              <AlertCircle size={26} className="mx-auto text-[#B45309]" />
              <p className="mt-3 text-sm text-[#4B5563]">抓取本机微信记录需要在打包后的桌面客户端里使用。</p>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {/* 第 1 步：授权与扫描 */}
              <div className={`${glassCardClass} p-4`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-medium text-[#1F2937]">
                      <ShieldCheck size={15} className="text-[#16A34A]" /> 第 1 步 · 本机只读扫描
                    </p>
                    <p className="mt-1 text-xs leading-5 text-[#6B7280]">
                      只读取本机微信数据库的会话元数据；不联网、不上传、不写遥测。聊天内容里的命令与链接一律按待分析数据对待。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] text-[#6B7280]">
                      <span className="shrink-0">微信账号</span>
                      <select
                        value={dbDir}
                        onChange={(event) => setDbDir(event.target.value)}
                        disabled={busy}
                        title={accounts.length > 1 ? '检测到多个账号，请选择要抓取哪一个' : '打开窗口时自动检测，扫描时可重新读取'}
                        className={`${inputClass} h-9 max-w-[220px] text-xs`}
                      >
                        <option value="">
                          {accounts.length > 1 ? '请选择微信账号' : '自动检测微信账号'}
                        </option>
                        {accounts.map((account) => (
                          <option key={account.dbDir} value={account.dbDir}>
                            {account.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => void scan()}
                      disabled={busy || !consented}
                      className={`${ghostButtonClass} h-9 text-xs`}
                    >
                      {phase === 'scanning' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      {chats.length > 0 ? '重新扫描' : '扫描本机会话'}
                    </button>
                  </div>
                </div>
                <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-[#4B5563]">
                  <input
                    type="checkbox"
                    checked={consented}
                    onChange={(event) => setConsented(event.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[#4F6BFF]"
                  />
                  我确认只抓取本人账号或已获授权的数据，并知悉全部处理都在这台电脑本机完成。
                </label>
                {env && (
                  <p className="mt-2 break-all text-[10px] text-[#9CA3AF]">
                    导出根目录：{env.outputRoot}　·　{env.outputRootNote}
                  </p>
                )}
                {notice && <p className="mt-2 text-[11px] leading-5 text-[#4B5563]">{notice}</p>}
                {phase === 'scanning' && (
                  <div
                    className="mt-2 rounded-xl bg-white/75 px-3 py-2"
                    role="progressbar"
                    aria-valuenow={scanPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#4B5563]">
                      <span className="min-w-0 truncate">{scanLabel || '正在扫描…'}</span>
                      <span className="shrink-0 font-semibold text-[#1D4ED8]">{scanPercent}%</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#E5E7EB]">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF] transition-[width] duration-300"
                        style={{ width: `${scanPercent}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[10px] text-[#9CA3AF]">只读会话元数据，不读取聊天正文。</p>
                  </div>
                )}
                {error && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-[#FEF2F2] px-3 py-2 text-[11px] leading-5 text-[#B91C1C]">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" /> {error}
                  </p>
                )}
              </div>

              {chats.length > 0 && (
                <div className="mt-4 grid min-h-0 gap-4 lg:grid-cols-[190px_minmax(0,1fr)_260px]">
                  {/* 分类 */}
                  <aside className={`${glassCardClass} flex min-h-0 flex-col p-3`}>
                    <p className="px-1 text-xs font-semibold text-[#1F2937]">我的分类</p>
                    <p className="mt-1 px-1 text-[10px] leading-4 text-[#9CA3AF]">
                      默认按群聊/好友分组，可改名；分类只记在本机。
                    </p>
                    <ul className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
                      {groups.map((group) => {
                        const active = group.name === activeCategory;
                        return (
                          <li key={group.name}>
                            <div
                              className={cn(
                                'group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition',
                                active ? 'bg-[#4F6BFF]/10 text-[#1D4ED8]' : 'text-[#4B5563] hover:bg-white/70'
                              )}
                            >
                              {editing?.from === group.name ? (
                                <input
                                  autoFocus
                                  value={editing.value}
                                  onChange={(event) => setEditing({ from: group.name, value: event.target.value })}
                                  onBlur={commitRename}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') commitRename();
                                    if (event.key === 'Escape') setEditing(null);
                                  }}
                                  maxLength={12}
                                  className="min-w-0 flex-1 rounded border border-[#4F6BFF]/40 bg-white px-1 py-0.5 text-[11px] outline-none"
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setActiveCategory(group.name)}
                                  onDoubleClick={() => setEditing({ from: group.name, value: group.name })}
                                  className="min-w-0 flex-1 truncate text-left"
                                  title={`${group.name}（双击改名）`}
                                >
                                  {group.name}
                                </button>
                              )}
                              <span className="text-[10px] text-[#9CA3AF]">{group.chats.length}</span>
                              <button
                                type="button"
                                onClick={() => setEditing({ from: group.name, value: group.name })}
                                className="rounded p-0.5 text-[#9CA3AF] opacity-0 transition group-hover:opacity-100 hover:text-[#4F6BFF]"
                                title="改名"
                              >
                                <Pencil size={11} />
                              </button>
                              {group.name !== prefs.defaults.group && group.name !== prefs.defaults.private && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPrefs(removeCategory(prefs, group.name));
                                    if (activeCategory === group.name) setActiveCategory(prefs.defaults.group);
                                  }}
                                  className="rounded p-0.5 text-[#9CA3AF] opacity-0 transition group-hover:opacity-100 hover:text-[#B91C1C]"
                                  title="删除分类（会话回到自动归类）"
                                >
                                  <Trash2 size={11} />
                                </button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {adding === null ? (
                      <button
                        type="button"
                        onClick={() => setAdding('')}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[#4F6BFF] hover:bg-[#4F6BFF]/10"
                      >
                        <FolderPlus size={12} /> 新建分类
                      </button>
                    ) : (
                      <input
                        autoFocus
                        value={adding}
                        onChange={(event) => setAdding(event.target.value)}
                        onBlur={commitAdd}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitAdd();
                          if (event.key === 'Escape') setAdding(null);
                        }}
                        placeholder="例如：客户 / 供应商"
                        maxLength={12}
                        className="mt-2 w-full rounded-lg border border-[#4F6BFF]/40 bg-white px-2 py-1 text-[11px] outline-none"
                      />
                    )}
                  </aside>

                  {/* 会话列表 */}
                  <section className={`${glassCardClass} flex min-h-0 flex-col p-3`}>
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          placeholder={`在「${activeCategory}」里搜索`}
                          className={`${inputClass} h-8 pl-7 text-xs`}
                        />
                      </div>
                      <button type="button" onClick={toggleCategory} className={`${ghostButtonClass} h-8 text-[11px]`}>
                        全选本类
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelected([])}
                        className="text-[11px] text-[#6B7280] hover:text-[#B91C1C]"
                      >
                        清空
                      </button>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10px] text-[#9CA3AF]">
                      <span>
                        本类 {visibleChats.length} 个 · 已选 {selectedChats.length} 个
                      </span>
                      {catalog && <span>本机共 {catalog.chat_count} 个会话</span>}
                    </div>
                    <ul className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
                      {visibleChats.length === 0 && (
                        <li className="px-2 py-10 text-center text-xs text-[#9CA3AF]">这个分类里还没有会话。</li>
                      )}
                      {visibleChats.map((chat) => {
                        const checked = selectedSet.has(chat.username);
                        const imported = importedUsernames.has(chat.username.toLowerCase());
                        const state = progress[chat.username];
                        return (
                          <li
                            key={chat.username}
                            className={cn(
                              'rounded-xl border px-2.5 py-2 transition',
                              checked
                                ? 'border-[#4F6BFF]/30 bg-[#4F6BFF]/6'
                                : 'border-transparent bg-white/50 hover:bg-white/80'
                            )}
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleChat(chat.username)}
                                className="h-3.5 w-3.5 shrink-0 accent-[#4F6BFF]"
                              />
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#4F6BFF]/15 to-[#2DD4BF]/15 text-[11px] font-semibold text-[#1D4ED8]">
                                {chat.name.trim().slice(0, 1)}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-[#1F2937]">
                                  {chat.name}
                                  {imported && (
                                    <span className="ml-1.5 rounded-full bg-[#16A34A]/12 px-1.5 py-0.5 text-[10px] font-normal text-[#15803D]">
                                      已导入
                                    </span>
                                  )}
                                </p>
                                <p className="truncate text-[10px] text-[#9CA3AF]">
                                  {chat.type === 'group' ? '群聊' : '好友'}
                                  {chat.last_message_time ? ` · 最近 ${formatActivity(chat.last_message_time)}` : ''}
                                </p>
                              </div>
                              <select
                                value={categoryOf(chat, prefs)}
                                onChange={(event) => setPrefs(assignChat(prefs, chat.username, event.target.value))}
                                className="h-7 max-w-[92px] rounded-lg border border-[#E5E7EB] bg-white/80 px-1 text-[10px] text-[#4B5563]"
                                title="调整分类"
                              >
                                {prefs.categories.map((name) => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {state && (
                              <p
                                className={cn(
                                  'mt-1 pl-7 text-[10px]',
                                  state.state === 'failed'
                                    ? 'text-[#B91C1C]'
                                    : state.state === 'done'
                                      ? 'text-[#15803D]'
                                      : 'text-[#6B7280]'
                                )}
                              >
                                {state.state === 'running' && '正在导入…'}
                                {state.state === 'pending' && '排队中'}
                                {state.message}
                              </p>
                            )}
                            {state && phase === 'running' && (
                              <div className="ml-7 mt-1 h-1 overflow-hidden rounded-full bg-[#E5E7EB]">
                                <div
                                  className={cn(
                                    'h-full rounded-full transition-[width] duration-300',
                                    state.state === 'done'
                                      ? 'w-full bg-[#16A34A]'
                                      : state.state === 'failed'
                                        ? 'w-full bg-[#DC2626]'
                                        : state.state === 'running'
                                          ? 'w-1/2 animate-pulse bg-[#4F6BFF]'
                                          : 'w-0'
                                  )}
                                />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>

                  {/* 时间范围与执行 */}
                  <aside className={`${glassCardClass} flex min-h-0 flex-col gap-3 p-3`}>
                    <div>
                      <p className="text-xs font-semibold text-[#1F2937]">时间范围</p>
                      <div className="mt-2 space-y-1">
                        {RANGE_LABELS.map((item) => (
                          <label
                            key={item.value}
                            className={cn(
                              'flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-[11px]',
                              range === item.value ? 'bg-[#4F6BFF]/8 text-[#1D4ED8]' : 'text-[#4B5563] hover:bg-white/70'
                            )}
                          >
                            <input
                              type="radio"
                              name="fetch-range"
                              checked={range === item.value}
                              onChange={() => setRange(item.value)}
                              className="mt-0.5 h-3 w-3 accent-[#4F6BFF]"
                            />
                            <span>
                              {item.label}
                              <span className="block text-[10px] text-[#9CA3AF]">{item.hint}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                      {range === 'custom' && (
                        <div className="mt-2 space-y-1.5">
                          <input
                            type="date"
                            value={startDate}
                            onChange={(event) => setStartDate(event.target.value)}
                            className={`${inputClass} h-8 text-[11px]`}
                          />
                          <input
                            type="date"
                            value={endDate}
                            onChange={(event) => setEndDate(event.target.value)}
                            className={`${inputClass} h-8 text-[11px]`}
                          />
                        </div>
                      )}
                    </div>

                    <label className="flex items-start gap-2 rounded-xl bg-[#F59E0B]/8 px-2.5 py-2 text-[11px] leading-5 text-[#92400E]">
                      <input
                        type="checkbox"
                        checked={includeMedia}
                        onChange={(event) => setIncludeMedia(event.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[#B45309]"
                      />
                      <span>
                        同时抓取本机已缓存的图片 / 表情 / 语音 / 视频 / 文件
                        <span className="block text-[10px] text-[#B45309]/80">
                          只复制本机已下载的文件，不联网补齐；会增加耗时与磁盘占用。语音需要先在微信里点开播放过一次，才会缓存到本机。
                        </span>
                      </span>
                    </label>

                    <div className="rounded-xl bg-white/70 px-2.5 py-2 text-[11px] text-[#4B5563]">
                      将抓取 <span className="font-semibold text-[#1D4ED8]">{selectedChats.length}</span> 个会话
                      {selectedChats.some((chat) => importedUsernames.has(chat.username.toLowerCase())) && (
                        <span className="mt-1 block text-[10px] text-[#15803D]">
                          其中
                          {selectedChats.filter((chat) => importedUsernames.has(chat.username.toLowerCase())).length}
                          个已导入，抓取后会按时间去重合并，不会重复。
                        </span>
                      )}
                    </div>

                    {(phase === 'running' || phase === 'done') && (
                      <div className="rounded-xl bg-white/80 px-2.5 py-2" role="progressbar" aria-valuenow={progressView.percent} aria-valuemin={0} aria-valuemax={100}>
                        <div className="flex items-center justify-between gap-2 text-[10px] text-[#4B5563]">
                          <span className="min-w-0 truncate">{progressLabel}</span>
                          <span className="shrink-0 font-semibold text-[#1D4ED8]">{progressView.percent}%</span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#E5E7EB]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF] transition-[width] duration-300"
                            style={{ width: `${progressView.percent}%` }}
                          />
                        </div>
                        <p className="mt-1 text-[10px] text-[#9CA3AF]">
                          已完成 {progressView.finished} / {progressView.total} 步（导出 1 步 + 每个会话导入 1 步）
                        </p>
                      </div>
                    )}

                    <div className="mt-auto space-y-2">
                      {phase === 'running' ? (
                        <button type="button" onClick={() => void stop()} className={`${ghostButtonClass} w-full text-xs`}>
                          取消抓取
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void start()}
                          disabled={busy || selectedChats.length === 0 || !consented}
                          className={`${primaryButtonClass} w-full text-xs disabled:opacity-50`}
                        >
                          {busy && <Loader2 size={13} className="animate-spin" />}
                          {phase === 'done' ? '再抓取一次' : `抓取并导入 ${selectedChats.length} 个会话`}
                        </button>
                      )}
                      {phase === 'done' && onOpenConversations && (
                        <button
                          type="button"
                          onClick={() => onOpenConversations(lastFocus)}
                          className={`${ghostButtonClass} w-full text-xs`}
                        >
                          去会话页查看结果
                        </button>
                      )}
                    </div>
                  </aside>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
