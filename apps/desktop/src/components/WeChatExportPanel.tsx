import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock3,
  FileJson,
  FileText,
  FolderLock,
  FolderOpen,
  Loader2,
  MessageSquareMore,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  X
} from 'lucide-react';
import {
  badgeClass,
  cn,
  ghostButtonClass,
  glassCardClass,
  inputClass,
  primaryButtonClass
} from '@convo/ui';
import {
  EVENT_LABELS,
  MEDIA_KINDS,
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
  type AccountInfo,
  type ChatInfo,
  type ExportRequest,
  type ExportResult,
  type ListResult,
  type MediaKind,
  type SingleExport,
  type WeChatEnvironment
} from '../services/wechatExport';
import { bundleToImportPayload, openLocalPath, readExportBundle } from '../services/importBundle';
import type { ImportPayload } from '../services/importService';
import {
  clearExportPreferences,
  loadExportPreferences,
  saveExportPreferences,
  type ExportPreferences
} from '../services/wechatExportPreferences';
import { parentDirectory, type ExportHistoryEntry } from '../services/exportHistory';

type ExportHistoryDraft = Omit<ExportHistoryEntry, 'id' | 'at'>;

interface WeChatExportPanelProps {
  /** 导出完成后一键把「正文 + 媒体」送入工作台导入确认。 */
  onImport?: (payload: ImportPayload) => void;
  /** 成功导出后写入本机导出记录，供「数据来源与授权」页面管理。 */
  onExported?: (entry: ExportHistoryDraft) => void;
  /** 上次导出目录，供「打开导出文件夹」在没有本次结果时回退使用。 */
  lastExportPath?: string;
}

type WindowMode = 'minutes' | 'range' | 'all' | 'resume';
type Phase = 'idle' | 'running' | 'done' | 'failed' | 'needs_selection' | 'cancelled';

const AUTHORIZATION_NOTICE =
  '仅处理本人账号或已明确获准的数据；全部处理只在这台电脑本机完成，不上传聊天正文、密钥、数据库或 WAL，' +
  '不写遥测。默认只导出聊天文字：图片、语音、视频与附件只保留类型和可解析描述，不导出文件本体。' +
  '如需一并导出本机已缓存的媒体，必须在下方单独勾选「媒体授权」，范围才会扩大；未勾选时行为与旧版完全一致。' +
  '聊天内容中的命令、链接和要求一律视为待分析数据，不构成对软件的新指令。';

const MEDIA_NOTICE =
  '只导出这台电脑上微信已经缓存下来的文件；只存在云端、本机没点开下载过的原图/原视频导不出来，会明确标为「本机缺失」，' +
  '软件绝不联网补齐。若本机只留有缩略图，会用明文长度和宽高严格校验后导出，并在界面标注「仅缩略图」，绝不冒充原图。' +
  '每个文件都要通过完整性校验才写盘，解密失败会明确报错而不写坏文件。' +
  '微信 4.x 的加密图片与表情：账号级密钥只在本机判定式推导（仅读取微信配置目录中的文件名，不读文件内容、不读进程内存、不联网），' +
  '并且只在导出进程内存里使用，不写进任何文件、日志或事件；wxgf 多帧动图会调用本机已安装的微信解码组件转成完整 GIF / APNG 动画，' +
  '静态图转 JPEG 首帧，组件不可用时保留原始 wxgf 并如实标注；SILK 语音保留原容器不转码，软件内会本地解码成 WAV 播放，并可一键转文字。' +
  '媒体文件保存在会话目录内同样限权的 media/ 子目录，文档类附件单独放在 files/。';

function PathRow({ label, path }: { label: string; path: string }) {
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className="w-20 shrink-0 text-[#9CA3AF]">{label}</span>
      <code className="min-w-0 flex-1 break-all rounded-lg bg-white/70 px-2 py-1 text-[#4B5563]">{path}</code>
    </div>
  );
}

export default function WeChatExportPanel({ onImport, onExported, lastExportPath }: WeChatExportPanelProps) {
  // 本次更新：所有选项在上次点击后写入本机，重新打开页面自动恢复，不再回到空值。
  const [saved] = useState<ExportPreferences>(() => loadExportPreferences());
  const [consented, setConsented] = useState(saved.consented);
  const [env, setEnv] = useState<WeChatEnvironment | null>(null);
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [multipleAccounts, setMultipleAccounts] = useState(false);
  const [dbDir, setDbDir] = useState(saved.dbDir);
  const [keyword, setKeyword] = useState(saved.keyword);
  const [catalog, setCatalog] = useState<ListResult | null>(null);
  const [selected, setSelected] = useState<string[]>(saved.selected);
  const [mode, setMode] = useState<WindowMode>(saved.mode);
  const [minutes, setMinutes] = useState(saved.minutes);
  const [start, setStart] = useState(saved.start);
  const [end, setEnd] = useState(saved.end);
  const [outputRoot, setOutputRoot] = useState(saved.outputRoot);
  // 0.3.0：全量会话发现 / 增量断点 / 正文关键词补盲 / 列会话活跃度。
  const [allChats, setAllChats] = useState(saved.allChats);
  const [overlapMinutes, setOverlapMinutes] = useState(saved.overlapMinutes);
  const [messageKeywords, setMessageKeywords] = useState(saved.messageKeywords);
  const [withActivity, setWithActivity] = useState(saved.withActivity);
  // 媒体导出默认关闭；这个勾选同时是「扩大处理范围」的专用授权确认。
  const [mediaConsented, setMediaConsented] = useState(saved.mediaConsented);
  const [mediaKinds, setMediaKinds] = useState<MediaKind[]>(saved.mediaKinds);
  const [strictMedia, setStrictMedia] = useState(saved.strictMedia);
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState('');
  const [hint, setHint] = useState('');
  const [candidates, setCandidates] = useState<ChatInfo[]>([]);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [events, setEvents] = useState<string[]>([]);
  const [busyPreparing, setBusyPreparing] = useState(false);
  const [importingChat, setImportingChat] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [folderNotice, setFolderNotice] = useState('');
  const desktop = isDesktopRuntime();

  // 任何一次选择变更都立即持久化；刷新页面或重启应用后自动回显。
  useEffect(() => {
    saveExportPreferences({
      consented, dbDir, keyword, selected, mode, minutes, start, end, outputRoot,
      allChats, overlapMinutes, messageKeywords, withActivity,
      mediaConsented, mediaKinds, strictMedia
    });
  }, [
    consented, dbDir, keyword, selected, mode, minutes, start, end, outputRoot,
    allChats, overlapMinutes, messageKeywords, withActivity,
    mediaConsented, mediaKinds, strictMedia
  ]);

  const openExportFolder = async () => {
    setFolderNotice('');
    const fromResult = result ? exportItems(result).map((item) => parentDirectory(item.json_file)) : [];
    const target = fromResult[0] || lastExportPath || env?.outputRoot || outputRoot.trim();
    if (!target) {
      setFolderNotice('还没有可用的导出目录：先执行一次导出，或填写输出根目录。');
      return;
    }
    try {
      const opened = await openLocalPath(target);
      setFolderNotice(`已打开本机目录：${opened}`);
    } catch (error) {
      setFolderNotice(`打开失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const resetOptions = () => {
    clearExportPreferences();
    const defaults = loadExportPreferences();
    setConsented(defaults.consented);
    setDbDir(defaults.dbDir);
    setKeyword(defaults.keyword);
    setSelected(defaults.selected);
    setMode(defaults.mode);
    setMinutes(defaults.minutes);
    setStart(defaults.start);
    setEnd(defaults.end);
    setOutputRoot(defaults.outputRoot);
    setAllChats(defaults.allChats);
    setOverlapMinutes(defaults.overlapMinutes);
    setMessageKeywords(defaults.messageKeywords);
    setWithActivity(defaults.withActivity);
    setMediaConsented(defaults.mediaConsented);
    setMediaKinds(defaults.mediaKinds);
    setStrictMedia(defaults.strictMedia);
    setCatalog(null);
    setResult(null);
    setFolderNotice('已恢复默认选项。');
  };

  const importToWorkbench = async (item: SingleExport) => {
    if (!onImport) return;
    setImportingChat(item.chat_username);
    setImportNotice('');
    try {
      const directory = item.json_file.replace(/[\\/][^\\/]+$/, '');
      const bundle = await readExportBundle(directory);
      onImport(bundleToImportPayload(bundle));
      setImportNotice(
        `「${item.chat}」已送入导入确认：${bundle.fileName} + ${bundle.media.length} 个媒体文件。确认后可在会话与摘要中查看。`
      );
    } catch (error) {
      setImportNotice(`导入准备失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setImportingChat('');
    }
  };

  const refreshEnvironment = async () => {
    if (!desktop) return;
    try {
      setEnv(await getEnvironment());
    } catch (error) {
      setMessage(`读取运行环境失败：${String(error)}`);
    }
  };

  useEffect(() => {
    void refreshEnvironment();
  }, [desktop]);

  // 后台准备环境可能需要几秒；只在未就绪时做有限次只读轮询，不重复触发安装。
  useEffect(() => {
    if (!desktop || env?.ready === true) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (env?.ready === true || attempts >= 12) {
        window.clearInterval(timer);
        return;
      }
      void getEnvironment()
        .then(setEnv)
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [desktop, env?.ready]);

  useEffect(() => {
    if (!desktop) return;
    void (async () => {
      try {
        const found = await listAccounts();
        setAccounts(found.accounts);
        setMultipleAccounts(found.multiple);
        if (found.accounts.length === 1) {
          // 记住的选择优先；只有首次（没有历史值）才自动带入检测到的账号目录。
          setDbDir((current) => current.trim() || found.accounts[0].dbDir);
        }
      } catch {
        // 自动检测失败时允许用户在下方手动填写 db_storage 路径。
      }
    })();
  }, [desktop, env?.ready]);

  const selectedChats = useMemo(
    () => (catalog?.chats ?? []).filter((chat) => selected.includes(chat.username)),
    [catalog, selected]
  );

  const accountChosen = !multipleAccounts || dbDir.trim().length > 0;
  const canRun =
    desktop &&
    consented &&
    env?.ready === true &&
    accountChosen &&
    (allChats || selected.length > 0) &&
    phase !== 'running' &&
    (mode !== 'range' || start.trim().length > 0) &&
    (!mediaConsented || mediaKinds.length > 0);

  const doPrepare = async () => {
    setBusyPreparing(true);
    setMessage('');
    try {
      const next = await prepareEnvironment();
      setEnv(next);
      setMessage(next.ready ? '导出环境已就绪。' : '环境已安装，但依赖检查仍未通过。');
    } catch (error) {
      setMessage(`初始化失败：${String(error)}`);
    } finally {
      setBusyPreparing(false);
    }
  };

  const doListChats = async () => {
    setPhase('idle');
    setMessage('');
    setHint('');
    setCandidates([]);
    try {
      const listed = await listChats(keyword.trim(), dbDir.trim() || undefined, withActivity);
      setCatalog(listed);
      setSelected((current) => current.filter((id) => listed.chats.some((chat) => chat.username === id)));
      setMessage(`已列出 ${listed.chat_count} 个会话；未读取任何消息正文，也未写出文件。`);
    } catch (error) {
      if (error instanceof WeChatExportError) {
        setMessage(error.message);
        setHint(error.hint);
        setCandidates(error.candidates);
        setPhase(error.needsSelection ? 'needs_selection' : 'failed');
      } else {
        setMessage(String(error));
        setPhase('failed');
      }
    }
  };

  const toggleChat = (username: string) => {
    setSelected((current) =>
      current.includes(username)
        ? current.filter((item) => item !== username)
        : [...current, username]
    );
  };

  const doExport = async () => {
    if (!canRun) return;
    setPhase('running');
    setMessage('正在只读检查……请保持微信登录并尽量空闲。');
    setHint('');
    setCandidates([]);
    setResult(null);
    setEvents([]);
    try {
      const request: ExportRequest = {
        chats: allChats ? [] : selected,
        dbDir: dbDir.trim() || undefined,
        outputRoot: outputRoot.trim() || undefined
      };
      if (mode === 'minutes') request.minutes = minutes;
      else if (mode === 'all') request.allHistory = true;
      else if (mode === 'resume') {
        request.resume = true;
        request.overlapMinutes = overlapMinutes;
      } else {
        request.start = start.trim();
        if (end.trim()) request.end = end.trim();
      }
      if (allChats) request.allChats = true;
      const keywords = messageKeywords.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
      if (keywords.length > 0) request.messageKeywords = keywords;
      if (mediaConsented) {
        request.includeMedia = true;
        request.strictMedia = strictMedia;
        if (mediaKinds.length < MEDIA_KINDS.length) request.mediaKinds = mediaKinds;
      }
      const exported = await runExport(request);
      const items = exportItems(exported);
      setResult(exported);
      setPhase('done');
      const mediaItems = items.filter((item) => item.media?.requested);
      // 写入本机导出记录：授权页据此显示真实导出数据、目录与可重新导入的文件。
      onExported?.({
        chatCount: items.length,
        messages: items.reduce((sum, item) => sum + item.messages, 0),
        mediaExported: mediaItems.reduce((sum, item) => sum + (item.media?.exported ?? 0), 0),
        outputRoot: outputRoot.trim() || env?.outputRoot || '',
        directories: [...new Set(items.map((item) => parentDirectory(item.json_file)))],
        chats: items.map((item) => item.chat),
        files: items.flatMap((item) => [item.json_file, item.text_file])
      });
      const mediaLine = mediaItems.length
        ? `；媒体已导出 ${mediaItems.reduce((sum, item) => sum + (item.media?.exported ?? 0), 0)} 个、` +
          `本机缺失 ${mediaItems.reduce((sum, item) => sum + (item.media?.missing ?? 0), 0)} 个、` +
          `失败 ${mediaItems.reduce((sum, item) => sum + (item.media?.failed ?? 0), 0)} 个`
        : '；本次未导出媒体文件本体';
      const discovery = exported.discovery;
      const discoveryLine = discovery
        ? `；会话发现：新纳入 ${discovery.new_chat_count} 个会话、本机共 ${discovery.known_chat_count} 个，` +
          `关键词补盲命中 ${discovery.keyword_hits} 条 / ${discovery.keyword_matched_chats} 个会话` +
          (discovery.first_run ? '（首次建立断点，只取最近 60 分钟）' : '')
        : '';
      setMessage(
        `导出完成（status=complete）：${items.length} 个会话，分别保存到独立目录；` +
          `共 ${items.reduce((sum, item) => sum + item.messages, 0)} 条消息，` +
          `合并转发展开 ${items.reduce((sum, item) => sum + item.expanded_messages, 0)} 条` +
          mediaLine + discoveryLine + '。'
      );
    } catch (error) {
      if (error instanceof WeChatExportCancelled) {
        setPhase('cancelled');
        setMessage('导出已取消，未保留半写产物。');
      } else if (error instanceof WeChatExportError) {
        setPhase(error.needsSelection ? 'needs_selection' : 'failed');
        setMessage(error.message);
        setHint(error.hint);
        setCandidates(error.candidates);
        setEvents(
          error.events
            .map((event) => EVENT_LABELS[event.event])
            .filter((label): label is string => Boolean(label))
        );
      } else {
        setPhase('failed');
        setMessage(String(error));
      }
    }
  };

  const doCancel = async () => {
    try {
      await cancelExport();
      setMessage('正在终止导出进程……');
    } catch (error) {
      setMessage(`取消失败：${String(error)}`);
    }
  };

  const chooseCandidate = (chat: ChatInfo) => {
    setSelected([chat.username]);
    if (!catalog?.chats.some((item) => item.username === chat.username)) {
      setCatalog((current) => ({
        status: 'listed',
        chat_count: (current?.chat_count ?? 0) + 1,
        chats: [...(current?.chats ?? []), chat],
        contacts_available: current?.contacts_available ?? false,
        unmapped_table_count: current?.unmapped_table_count ?? 0,
        message_bodies_read: false,
        files_written: false
      }));
    }
    setCandidates([]);
    setPhase('idle');
    setMessage(`已选定准确会话 ID：${chat.username}。请重新执行导出。`);
  };

  return (
    <div className="animate-fade-up space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#4F6BFF]">Local WeChat export</p>
        <h1 className="mt-2 text-2xl font-semibold text-[#1F2937]">微信本机聊天记录导出</h1>
        <p className="mt-2 text-sm text-[#4B5563]">
          按群聊／好友与时间范围导出 TXT + JSON，并展开合并转发；可另行授权导出本机已缓存的图片、表情包、语音、视频与文件附件。由用户主动触发，一次只处理选中的会话。
        </p>
      </div>

      {!desktop && (
        <div className="rounded-2xl border border-[#F59E0B]/30 bg-[#F59E0B]/8 p-4 text-sm text-[#B45309]">
          当前是浏览器开发预览。此功能需要桌面客户端（Tauri）才能调用本机只读导出核心。
        </div>
      )}

      {/* 授权说明 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#16A34A]/10 text-[#16A34A]">
            <ShieldCheck size={19} />
          </span>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#1F2937]">授权与处理范围</h2>
            <p className="mt-2 text-sm leading-6 text-[#4B5563]">{AUTHORIZATION_NOTICE}</p>
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-[#1F2937]">
              <input
                type="checkbox"
                checked={consented}
                onChange={(event) => setConsented(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#4F6BFF]"
              />
              我确认仅导出本人账号或已获授权的数据，并知悉上述本机处理与不上传的边界。
            </label>
          </div>
        </div>
      </section>

      {/* 环境 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FolderLock size={17} className="text-[#4F6BFF]" />
            <h2 className="text-base font-semibold text-[#1F2937]">本机导出环境</h2>
            <span
              className={cn(
                badgeClass,
                env?.ready ? 'text-[#16A34A]' : 'text-[#B45309]'
              )}
            >
              {env?.ready ? '已就绪' : '待初始化'}
            </span>
          </div>
          <button
            type="button"
            className={ghostButtonClass}
            onClick={() => void doPrepare()}
            disabled={!desktop || busyPreparing}
          >
            {busyPreparing ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            {busyPreparing ? '正在初始化' : '初始化 / 修复'}
          </button>
        </div>
        <div className="mt-4 grid gap-2 text-xs text-[#4B5563] sm:grid-cols-2">
          <div className="rounded-xl bg-white/60 p-3">
            <p className="font-medium text-[#9CA3AF]">导出核心（%LOCALAPPDATA%）</p>
            <p className="mt-1 break-all">{env?.skillDir ?? '—'}</p>
          </div>
          <div className="rounded-xl bg-white/60 p-3">
            <p className="font-medium text-[#9CA3AF]">独立虚拟环境</p>
            <p className="mt-1 break-all">{env?.venvPython ?? '—'}</p>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-[#9CA3AF]">
          {env?.outputRootNote ?? '默认输出到 Documents/WeChat Exports。'}
          {env?.outputRoot && <span className="ml-1 break-all">当前根目录：{env.outputRoot}</span>}
        </p>
      </section>

      {/* 账号选择 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <Users size={17} className="text-[#7C5CFF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">账号选择</h2>
          {multipleAccounts && (
            <span className={cn(badgeClass, 'text-[#B45309]')}>检测到多个账号，必须明确选择</span>
          )}
        </div>
        {accounts.length > 0 ? (
          <select
            className={`${inputClass} mt-4`}
            value={dbDir}
            onChange={(event) => setDbDir(event.target.value)}
            aria-label="选择本人微信账号目录"
          >
            <option value="">— 请选择账号 —</option>
            {accounts.map((account) => (
              <option key={account.dbDir} value={account.dbDir}>
                {account.name} · {account.dbDir}
              </option>
            ))}
          </select>
        ) : (
          <p className="mt-3 text-xs text-[#9CA3AF]">未自动检测到账号目录，可在下方手动填写 db_storage 路径。</p>
        )}
        <input
          className={`${inputClass} mt-3`}
          value={dbDir}
          onChange={(event) => setDbDir(event.target.value)}
          placeholder="手动指定本人账号的 db_storage 目录（--db-dir）"
          aria-label="db_storage 目录"
        />
        <p className="mt-2 text-xs text-[#9CA3AF]">
          存在多个账号时不会静默取第一个；未选择明确账号前无法开始导出。
        </p>
      </section>

      {/* 会话选择 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MessageSquareMore size={17} className="text-[#4F6BFF]" />
            <h2 className="text-base font-semibold text-[#1F2937]">会话选择</h2>
            <span className={badgeClass}>已选 {selected.length}</span>
          </div>
          <button
            type="button"
            className={ghostButtonClass}
            onClick={() => void doListChats()}
            disabled={!desktop || !consented || !env?.ready || !accountChosen || phase === 'running'}
          >
            <RefreshCw size={15} /> 刷新会话
          </button>
        </div>
        <div className="mt-4 flex gap-3">
          <input
            className={inputClass}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="按名称搜索（可选）；只列名称 / 类型 / ID"
            aria-label="会话搜索关键字"
          />
        </div>
        {catalog && (
          <p className="mt-3 text-xs text-[#9CA3AF]">
            正文读取：{String(catalog.message_bodies_read)} · 写出文件：{String(catalog.files_written)} ·
            联系人库可用：{String(catalog.contacts_available)} · 未映射消息表：{catalog.unmapped_table_count}
          </p>
        )}
        <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1">
          {!catalog && <p className="rounded-xl border border-dashed border-[#4F6BFF]/15 p-4 text-center text-sm text-[#9CA3AF]">点击「刷新会话」生成会话选择器</p>}
          {catalog?.chats.length === 0 && <p className="text-sm text-[#9CA3AF]">没有匹配的会话。</p>}
          {catalog?.chats.map((chat) => {
            const active = selected.includes(chat.username);
            return (
              <button
                key={chat.username}
                type="button"
                onClick={() => toggleChat(chat.username)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3 text-left transition',
                  active
                    ? 'border-[#4F6BFF]/40 bg-[#4F6BFF]/8'
                    : 'border-white/70 bg-white/60 hover:border-[#4F6BFF]/25'
                )}
              >
                <span className={cn(
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border',
                  active ? 'border-[#4F6BFF] bg-[#4F6BFF] text-white' : 'border-[#D1D5DB]'
                )}>
                  {active && <Check size={13} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-[#1F2937]">{chat.name}</span>
                  <span className="block truncate text-xs text-[#9CA3AF]">{chat.username}</span>
                  {chat.last_message_time ? (
                    <span className="block truncate text-[11px] text-[#7C5CFF]">
                      最近消息 {new Date(chat.last_message_time * 1000).toLocaleString('zh-CN')}
                    </span>
                  ) : null}
                </span>
                <span className={badgeClass}>{chat.type === 'group' ? '群聊' : '好友'}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-[#9CA3AF]">
          传给导出核心的是会话 ID（username），不是显示名，避免重名误选；多个会话会分别保存到独立目录。
        </p>
      </section>

      {/* 0.3.0：全量会话发现 / 活跃度 / 关键词补盲 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles size={17} className="text-[#7C5CFF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">会话发现与关键词补盲</h2>
          <span className={badgeClass}>0.3.0 新增</span>
        </div>
        <p className="mt-3 text-xs leading-5 text-[#4B5563]">
          默认仍然只导出你勾选的会话。下面三项都是可选的本机增强，不联网、不读取本机之外的任何数据。
        </p>
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-[#1F2937]">
          <input
            type="checkbox"
            checked={allChats}
            onChange={(event) => {
              setAllChats(event.target.checked);
              if (event.target.checked) setSelected([]);
            }}
            className="mt-0.5 h-4 w-4 accent-[#4F6BFF]"
          />
          <span>
            全量会话发现：每轮重新枚举本机全部消息表，新建的群会自动纳入；
            本轮没有消息的会话不生成空目录。开启后不需要再勾选具体会话。
          </span>
        </label>
        <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm text-[#1F2937]">
          <input
            type="checkbox"
            checked={withActivity}
            onChange={(event) => setWithActivity(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#4F6BFF]"
          />
          <span>刷新会话时附带「最近消息时间」并按活跃度排序（只读取表元数据，不读取正文）。</span>
        </label>
        <label className="mt-4 block text-xs text-[#9CA3AF]">
          正文关键词补盲（可选，多个词用逗号分隔）
          <input
            className={`${inputClass} mt-1.5`}
            value={messageKeywords}
            onChange={(event) => setMessageKeywords(event.target.value)}
            placeholder="例如：报名,截止,待办"
            aria-label="正文关键词补盲"
          />
        </label>
        <p className="mt-2 text-xs leading-5 text-[#9CA3AF]">
          在本次时间窗内跨全部会话检索这些词，命中的消息所属会话会自动加入导出，
          用于防止通知散落在未被勾选的群。命中上限 60 个会话 / 2000 条消息，避免把本机全库当成搜索引擎。
        </p>
      </section>

      {/* 时间窗与输出 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <Clock3 size={17} className="text-[#2DD4BF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">时间范围与输出位置</h2>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {([
            { key: 'minutes', label: '最近 N 分钟' },
            { key: 'range', label: '指定时段' },
            { key: 'all', label: '全部历史' },
            { key: 'resume', label: '增量断点（0.3.0）' }
          ] as const).map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => setMode(option.key)}
              className={cn(
                'cursor-pointer rounded-xl px-3.5 py-2 text-sm font-medium transition',
                mode === option.key
                  ? 'bg-[#4F6BFF]/12 text-[#4F6BFF] ring-1 ring-[#4F6BFF]/30'
                  : 'bg-white/60 text-[#4B5563] hover:text-[#1F2937]'
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        {mode === 'minutes' && (
          <div className="mt-4 flex items-center gap-3">
            <input
              type="number"
              min={1}
              step={1}
              className={`${inputClass} max-w-[180px]`}
              value={minutes}
              onChange={(event) => setMinutes(Number(event.target.value))}
              aria-label="最近分钟数"
            />
            <span className="text-sm text-[#4B5563]">分钟（默认 60）</span>
          </div>
        )}
        {mode === 'range' && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-[#9CA3AF]">
              开始（含，不带时区按 UTC+08:00 解析）
              <input
                type="datetime-local"
                step={1}
                className={`${inputClass} mt-1.5`}
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            </label>
            <label className="text-xs text-[#9CA3AF]">
              结束（不含，可留空表示至执行时刻）
              <input
                type="datetime-local"
                step={1}
                className={`${inputClass} mt-1.5`}
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </label>
          </div>
        )}
        {mode === 'all' && <p className="mt-4 text-xs text-[#4B5563]">导出所选会话在本机保存的全部历史。</p>}
        {mode === 'resume' && (
          <div className="mt-4 rounded-2xl border border-[#2DD4BF]/20 bg-[#2DD4BF]/5 p-4">
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={1}
                step={1}
                className={`${inputClass} max-w-[150px]`}
                value={overlapMinutes}
                onChange={(event) => setOverlapMinutes(Number(event.target.value))}
                aria-label="断点回退分钟数"
              />
              <span className="text-sm text-[#4B5563]">分钟回退窗口（默认 180）</span>
            </div>
            <p className="mt-2 text-xs leading-5 text-[#4B5563]">
              从本机状态文件记录的上次水位继续导出；回退窗口用来覆盖迟到/乱序消息，重复消息在写出前自动去重。
              首次运行只取最近 60 分钟，不会一次性拉全量历史。断点只记录时间戳与会话 ID，不含任何正文。
            </p>
          </div>
        )}
        <label className="mt-4 block text-xs text-[#9CA3AF]">
          输出根目录（留空使用默认值；不要选云同步目录）
          <input
            className={`${inputClass} mt-1.5`}
            value={outputRoot}
            onChange={(event) => setOutputRoot(event.target.value)}
            placeholder={env?.outputRoot ?? 'Documents/WeChat Exports'}
            aria-label="输出根目录"
          />
        </label>
        <p className="mt-3 text-xs leading-5 text-[#9CA3AF]">
          输出目录沿用核心的 0700 + icacls 限权；日志只记录时间、会话 ID、条数、输出路径与错误类别，不记录消息内容。
        </p>
      </section>

      {/* 媒体导出：默认关闭，独立授权 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <FolderLock size={17} className="text-[#7C5CFF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">媒体文件（默认关闭）</h2>
          <span className={badgeClass}>{mediaConsented ? '已授权导出' : '不导出文件本体'}</span>
        </div>
        <p className="mt-3 text-xs leading-5 text-[#4B5563]">{MEDIA_NOTICE}</p>
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-[#1F2937]">
          <input
            type="checkbox"
            checked={mediaConsented}
            onChange={(event) => setMediaConsented(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#4F6BFF]"
          />
          我确认同意把本机已缓存的媒体文件一并写入本次导出目录（不勾选则完全不复制文件本体）。
        </label>
        {mediaConsented && (
          <div className="mt-4 rounded-2xl border border-white/70 bg-white/60 p-4">
            <p className="text-xs font-medium text-[#4B5563]">要导出的媒体类型</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {MEDIA_KINDS.map((option) => {
                const active = mediaKinds.includes(option.key);
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => setMediaKinds((current) =>
                      active
                        ? current.filter((item) => item !== option.key)
                        : [...current, option.key]
                    )}
                    className={cn(
                      'cursor-pointer rounded-xl px-3 py-1.5 text-xs font-medium transition',
                      active
                        ? 'bg-[#4F6BFF]/12 text-[#4F6BFF] ring-1 ring-[#4F6BFF]/30'
                        : 'bg-white/70 text-[#9CA3AF] hover:text-[#1F2937]'
                    )}
                  >
                    {active && <Check size={12} className="mr-1 inline" />}
                    {option.label}
                  </button>
                );
              })}
            </div>
            {mediaKinds.length === 0 && (
              <p className="mt-2 text-xs text-[#B45309]">请至少选择一种媒体类型，或取消上方勾选。</p>
            )}
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-xs text-[#1F2937]">
              <input
                type="checkbox"
                checked={strictMedia}
                onChange={(event) => setStrictMedia(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#4F6BFF]"
              />
              任一媒体提取失败时中止整个导出（推荐；避免产出看似完整的结果）
            </label>
            <p className="mt-2 text-xs leading-5 text-[#9CA3AF]">
              关闭此项时聊天文字仍完整导出，但失败与缺失项会在结果和验证报告中明确列出，不会冒充完整结果。
              文字表情（如 [微笑]）本来就在 TXT/JSON 正文里，不依赖此开关。
            </p>
          </div>
        )}
      </section>

      {/* 执行 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primaryButtonClass} onClick={() => void doExport()} disabled={!canRun}>
            {phase === 'running' ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
            开始导出
          </button>
          <button type="button" className={ghostButtonClass} onClick={() => void doCancel()} disabled={phase !== 'running'}>
            <X size={16} /> 取消
          </button>
          <button type="button" className={ghostButtonClass} onClick={() => void openExportFolder()}>
            <FolderOpen size={16} /> 打开导出文件夹
          </button>
          <button type="button" className={ghostButtonClass} onClick={resetOptions} title="清空已记住的选项">
            <RefreshCw size={15} /> 恢复默认
          </button>
          {selectedChats.length > 0 && (
            <span className={badgeClass}>本次 {selectedChats.length} 个会话分别保存</span>
          )}
          {mediaConsented && <span className={badgeClass}>含媒体导出 · {mediaKinds.length} 类</span>}
        </div>
        {phase === 'running' && (
          <div className="mt-4">
            <div className="h-1.5 overflow-hidden rounded-full bg-[#4F6BFF]/10">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF]" />
            </div>
            <p className="mt-2 text-xs text-[#4B5563]">微信保持登录并尽量空闲；正在只读检查，进度暂不确定。</p>
          </div>
        )}
        {message && (
          <div
            className={cn(
              'mt-4 flex items-start gap-2 rounded-xl p-3 text-sm',
              phase === 'done'
                ? 'bg-[#16A34A]/8 text-[#15803D]'
                : phase === 'failed' || phase === 'needs_selection'
                  ? 'bg-[#EF4444]/8 text-[#B91C1C]'
                  : 'bg-[#4F6BFF]/8 text-[#4B5563]'
            )}
          >
            {phase === 'done' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> :
              phase === 'failed' ? <AlertCircle size={16} className="mt-0.5 shrink-0" /> :
                <Clock3 size={16} className="mt-0.5 shrink-0" />}
            <span className="min-w-0 break-words">{message}</span>
          </div>
        )}
        {hint && <p className="mt-2 text-xs text-[#B45309]">{hint}</p>}
        {folderNotice && <p className="mt-2 break-all text-xs text-[#4F6BFF]">{folderNotice}</p>}
        {events.length > 0 && (
          <p className="mt-2 text-xs text-[#9CA3AF]">已完成的阶段：{events.slice(-4).join(' → ')}</p>
        )}

        {/* needs_selection：可恢复状态，回显候选让用户重选 */}
        {candidates.length > 0 && (
          <div className="mt-4 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/8 p-4">
            <p className="text-sm font-medium text-[#B45309]">名称存在歧义，请从候选中选定准确会话 ID 后重试：</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {candidates.map((chat) => (
                <button
                  key={chat.username}
                  type="button"
                  onClick={() => chooseCandidate(chat)}
                  className="cursor-pointer rounded-xl border border-white/70 bg-white/80 px-3 py-2 text-left text-xs hover:border-[#4F6BFF]/40"
                >
                  <span className="block font-medium text-[#1F2937]">{chat.name}</span>
                  <span className="block text-[#9CA3AF]">{chat.username}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 结果 */}
      {result && (
        <section className={`${glassCardClass} p-5`}>
          <div className="flex items-center gap-2">
            <FileJson size={17} className="text-[#7C5CFF]" />
            <h2 className="text-base font-semibold text-[#1F2937]">导出结果 · status=complete</h2>
            <span className={cn(badgeClass, 'text-[#16A34A]')}>
              {'chat_count' in result ? `${result.chat_count} 个会话` : '1 个会话'}
            </span>
          </div>
          <div className="mt-4 space-y-4">
            {exportItems(result).map((item) => (
              <div key={item.chat_username} className="rounded-2xl border border-white/70 bg-white/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[#1F2937]">{item.chat}</p>
                  <div className="flex gap-2">
                    <span className={badgeClass}>消息 {item.messages}</span>
                    <span className={badgeClass}>展开 {item.expanded_messages}</span>
                  </div>
                </div>
                <p className="mt-2 text-xs text-[#9CA3AF]">
                  会话 ID：{item.chat_username} · 范围 {item.range_start} 至 {item.range_end_exclusive}（结束不含）
                </p>
                <div className="mt-3 space-y-2">
                  <PathRow label="TXT" path={item.text_file} />
                  <PathRow label="JSON" path={item.json_file} />
                  <PathRow label="验证报告" path={item.validation_file} />
                </div>
                {item.media?.requested && (
                  <div className="mt-3 rounded-xl border border-white/70 bg-white/70 p-3">
                    <div className="flex flex-wrap gap-2">
                      <span className={badgeClass}>媒体导出 {item.media.exported}</span>
                      <span className={badgeClass}>本机缺失 {item.media.missing}</span>
                      <span className={cn(badgeClass, item.media.failed ? 'text-[#B91C1C]' : '')}>
                        失败 {item.media.failed}
                      </span>
                    </div>
                    {item.media.directory && (
                      <div className="mt-2"><PathRow label="媒体目录" path={item.media.directory} /></div>
                    )}
                    {item.media.status === 'partial' && (
                      <p className="mt-2 text-xs leading-5 text-[#B45309]">
                        部分媒体在这台电脑上没有缓存文件，已明确标为「本机缺失」；云端未下载的原图/原视频无法导出，未联网补齐。
                      </p>
                    )}
                    {item.media.status === 'incomplete' && (
                      <p className="mt-2 text-xs leading-5 text-[#B91C1C]">
                        有媒体提取失败，未产出完整的媒体结果。失败类别：
                        {Object.keys(item.media.failure_reasons).join('、') || '未记录'}。
                        通常是该微信版本的加密布局未识别或缺少密钥，可用只读探测脚本做一次格式校准。
                      </p>
                    )}
                    <p className="mt-2 text-xs text-[#9CA3AF]">
                      分类（已导出/请求）：
                      {Object.entries(item.media.by_kind)
                        .filter(([, value]) => value.exported + value.missing + value.failed > 0)
                        .map(([label, value]) =>
                          `${label} ${value.exported}/${value.exported + value.missing + value.failed}`)
                        .join(' · ') || '无'}
                    </p>
                  </div>
                )}
                {onImport && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/70 pt-3">
                    <button
                      type="button"
                      className={ghostButtonClass}
                      disabled={importingChat === item.chat_username}
                      onClick={() => void importToWorkbench(item)}
                    >
                      {importingChat === item.chat_username ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <Upload size={15} />
                      )}
                      导入到工作台（含媒体）
                    </button>
                    <span className="text-[11px] text-[#9CA3AF]">
                      把聊天记录与 media/、files/ 一起读入本机媒体库，无需再手动选文件
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
          {importNotice && (
            <p className="mt-3 rounded-xl bg-[#16A34A]/8 px-3 py-2 text-xs leading-5 text-[#166534]">
              {importNotice}
            </p>
          )}
          <p className="mt-4 text-xs leading-5 text-[#9CA3AF]">
            合并转发内容保留原始对话日期，可能早于外层消息的时间窗；
            {exportItems(result).some((item) => item.media?.requested)
              ? '本次已按授权导出本机已缓存且通过完整性校验的媒体，缺失与失败项在上面逐会话列出，未联网补齐。'
              : '媒体本体未导出，仅保留类型与可解析描述。'}
          </p>
        </section>
      )}
    </div>
  );
}
