import { useEffect, useMemo, useRef, useState } from 'react';
import { BrainCircuit, CheckCircle2, ClipboardList, Layers3, ListChecks, ListTodo, MessagesSquare, ShieldCheck, Sparkles } from 'lucide-react';
import { summarizeConversation, TaskToolbox } from '@convo/agents';
import {
  createId,
  nowIso,
  type ConversationRecord,
  type Job,
  type JobStatus,
  type SummaryResult,
  type TaskItem,
  type TaskSource,
  type TodoItem
} from '@convo/shared';
import { glassCardClass } from '@convo/ui';
import AppShell, { type TabKey } from './components/AppShell';
import AgentWorkspace, { AgentSidebar } from './components/AgentWorkspace';
import ConsentDialog from './components/ConsentDialog';
import ConversationList, { PAGE_HEIGHT_CLASS } from './components/ConversationList';
import ConversationTimeline from './components/ConversationTimeline';
import DataBackupPanel from './components/DataBackupPanel';
import GoodsListPanel from './components/GoodsListPanel';
import GoodsListPreview from './components/GoodsListPreview';
import ImportBatchDialog from './components/ImportBatchDialog';
import ProcessingQueue from './components/ProcessingQueue';
import PrivacySettings from './components/PrivacySettings';
import ModelCloudPanel from './components/ModelCloudPanel';
import SpeakerPage from './components/SpeakerPage';
import { findExpired, loadPrivacySettings, savePrivacySettings } from './services/privacyPolicy';
import { queueSummaryChange } from './services/syncRunner';
import SourceImportPanel from './components/SourceImportPanel';
import SummaryViewer from './components/SummaryViewer';
import TaskCenter from './components/TaskCenter';
import AboutPanel from './components/AboutPanel';
import WechatBridgePanel from './components/WechatBridgePanel';
import { onBridgeEvent, sendBridgeText, startBridge } from './services/wechatBridge';
import { checkForUpdate } from './services/updateService';
import { loadUpdatePreferences, markCheckedAt } from './services/updatePreferences';
import { loadUiMode, planTabJump, saveUiMode, type UiMode } from './services/uiMode';
import {
  buildAgentTurns,
  createAgentConversation,
  loadAgentConversations,
  makeAgentEntry,
  saveAgentConversations,
  titleFromPrompt,
  type AgentConversation,
  type AgentEntry
} from './services/agentChatStore';
import { actionAvailability, buildInstantAnswer, type AgentAction, type AgentContext } from './services/agentActions';
import {
  REMOTE_HELP,
  formatConversationReply,
  formatStatusReply,
  formatTaskReply,
  parseRemoteCommand
} from './services/wechatRemote';
import WeChatExportPanel from './components/WeChatExportPanel';
import WeChatFetchDialog, { type FetchImportSummary } from './components/WeChatFetchDialog';
import { askWithLocalModel, formatCreateTaskAnswer, parseCreateTaskCommand, processRecord } from './services/hubService';
import { generateSummary } from './services/summaryEngine';
import { findExactMessages, formatExactMessageAnswer } from './services/messageLocator';
import { answerSpeakerQuestion } from './services/speakerQuery';
import { resolveDeleteRecordIntent } from './services/deleteIntentResolver';
import { isExportedConversation, pathKey, resolveRecordDirectoryPath } from './services/deleteRecordAction';
import { formatTaskActionAnswer, resolveTaskAction } from './services/taskAction';
import { llmStart, llmStatus, type LlmInfo } from './services/llmService';
import { parseImportPayloads, repairLegacyRecord, disableMediaAssets, collectMediaAssets, type ImportPayload } from './services/importService';import {
  bundleToImportPayload,
  listExportDirectories,
  mergeExportDirectory,
  openExportDirectory,
  readExportBundle,
  trashExportDirectory,
  type ExportDirectoryInfo
} from './services/importBundle';
import {
  batchProgress,
  buildBatchItems,
  formatBatchSummary,
  summarizeBatch,
  type BatchItem,
  type BatchSummary
} from './services/importBatch';
import { isCancelBatchImport, looksLikeBatchImportCommand, parseBatchImportQuestion } from './services/importAction';
import { chatKeyOf, findMergeTarget, mergeRecord } from './services/mergeImport';
import { looksLikeWeChatFetchCommand } from './services/wechatFetchIntent';
import { buildGoodsLists, formatGoodsCount, goodsListCommand, type GoodsList } from './services/goodsList';
import {
  loadGoodsSelection,
  resolveGoodsSelection,
  saveGoodsSelection,
  staleSelectionCount,
  type GoodsSelection
} from './services/goodsSelection';
import { appendExportHistory, clearExportHistory, loadExportHistory, type ExportHistoryEntry } from './services/exportHistory';
import { clearExportPreferences } from './services/wechatExportPreferences';
import { isDesktopRuntime } from './services/wechatExport';import { clearMediaAssets, deleteRecordMedia, mediaStoreAvailable, putMediaAssets } from './services/mediaStore';
import { seedRecords } from './services/seedData';
import { clearEnvelopes, syncRecord } from './services/syncServer';
import { storageRepository, type Snapshot } from './services/storageRepository';
import { sharedTasksPath, syncSharedTasks, writeSharedTasks } from './services/taskStore';

const TAB_LABELS: Record<TabKey, string> = {
  workbench: '工作台',
  conversations: '会话与摘要',
  speaker: '按人查发言',
  wechat: '微信本机导出',
  tasks: '任务中心',
  settings: '隐私与智能体'
};

function initialRecords(): ConversationRecord[] {
  const snapshot = storageRepository.load();
  const source = snapshot.records.length > 0 ? snapshot.records : seedRecords;
  return source
    .map((record) => repairLegacyRecord(record))
    .map((record) => ({ ...record, schemaVersion: record.schemaVersion || 1 }));
}

function initialTasks(): TaskItem[] {
  return storageRepository.load().tasks ?? [];
}

function initialSummaries(records: ConversationRecord[], snapshot: Snapshot = storageRepository.load()): SummaryResult[] {
  const saved = snapshot.summaries.length > 0 ? snapshot.summaries : records.map(summarizeConversation);
  return records.map((record) => {
    const structuralFormat = record.sourceFormat === 'wechat-json' || record.sourceFormat === 'wechat-txt';
    const summary =
      structuralFormat
        ? summarizeConversation(record)
        : saved.find((item) => item.conversationId === record.id) ?? summarizeConversation(record);
    return { ...summary, promptVersion: summary.promptVersion || 1 };
  });
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('workbench');
  const [records, setRecords] = useState<ConversationRecord[]>(initialRecords);
  const [summaries, setSummaries] = useState<SummaryResult[]>(() => initialSummaries(records));
  const [tasks, setTasks] = useState<TaskItem[]>(initialTasks);
  const [sharedPath, setSharedPath] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>(() => records[0]?.id);
  const [focusedSegmentId, setFocusedSegmentId] = useState<string | undefined>();
  const [pendingPayload, setPendingPayload] = useState<ImportPayload | null>(null);
  /** 批量导入清单（清单式确认 + 执行队列共用）。 */
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  /** 导入后是否自动生成摘要并同步；默认开启。 */
  const [batchAutoSummary, setBatchAutoSummary] = useState(true);
  /** 货品清单：选择面板 / 打印预览。 */
  const [goodsOpen, setGoodsOpen] = useState(false);
  const [goodsFocusId, setGoodsFocusId] = useState<string | undefined>();
  const [goodsPreview, setGoodsPreview] = useState<GoodsList[] | null>(null);
  /**
   * 用户在清单面板确认过的选择（会话 ID + 备注）。
   * 打印动作只读它，绝不直接拿全部清单——否则「选 5 份」会被打成 10 份。
   */
  const [goodsSelection, setGoodsSelection] = useState<GoodsSelection>(() => loadGoodsSelection());
  const [lastBatch, setLastBatch] = useState<BatchSummary | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  /** agent 的「抓取微信聊天记录」窗口。 */
  const [fetchOpen, setFetchOpen] = useState(false);
  const [cloudEnabled, setCloudEnabled] = useState(() => loadPrivacySettings().cloudEnabled);
  const [redactEnabled, setRedactEnabled] = useState(() => loadPrivacySettings().redaction !== 'off');
  /** 两个入口共用同一份策略：旧面板的两个开关写回 privacyPolicy，云端面板读同一份。 */
  const changeCloudEnabled = (value: boolean) => {
    setCloudEnabled(value);
    savePrivacySettings({ ...loadPrivacySettings(), cloudEnabled: value });
  };
  /** 按保留策略清理：本机删除 + 云端墓碑（开启云同步时）。 */
  const purgeExpired = async (): Promise<number> => {
    const privacy = loadPrivacySettings();
    const expired = findExpired(
      records.map((record) => ({ id: record.id, createdAt: record.createdAt })),
      privacy
    );
    if (expired.length === 0) return 0;
    const deviceId = records[0]?.deviceId ?? 'desktop-local';
    if (privacy.cloudEnabled) {
      for (const id of expired) {
        queueSummaryChange(id, null, deviceId, { deleted: true });
      }
    }
    const gone = new Set(expired);
    setRecords((current) => current.filter((record) => !gone.has(record.id)));
    setSummaries((current) => current.filter((summary) => !gone.has(summary.conversationId)));
    setTasks((current) =>
      current.filter((task) => !(task.source?.conversationId && gone.has(task.source.conversationId)))
    );
    return expired.length;
  };

  const changeRedactEnabled = (value: boolean) => {
    setRedactEnabled(value);
    const current = loadPrivacySettings();
    savePrivacySettings({ ...current, redaction: value ? (current.redaction === 'off' ? 'contact' : current.redaction) : 'off' });
  };
  const [syncLabel, setSyncLabel] = useState('已就绪');
  const [exportHistory, setExportHistory] = useState<ExportHistoryEntry[]>(loadExportHistory);
  const [llmInfo, setLlmInfo] = useState<LlmInfo>({
    available: false,
    running: false,
    model: '',
    tier: '',
    tierLabel: '',
    acceleration: 'cpu',
    memoryGb: 0,
    vulkanAvailable: false,
    port: 8089,
    note: '正在检查本地模型…'
  });

  /** 操作方式：自己操作（页签） / 智能体（对话 + 右侧功能栏）。 */
  const [mode, setMode] = useState<UiMode>(loadUiMode);
  /**
   * 会话页右侧只有一栏，原文与摘要共用：三栏并排时两栏都不锁高，
   * 页面会被消息条数拉到好几屏，聊天区还比摘要区窄。
   */
  const [detailTab, setDetailTab] = useState<'timeline' | 'summary'>('timeline');
  const [conversations, setConversations] = useState<AgentConversation[]>(loadAgentConversations);
  const [activeChatId, setActiveChatId] = useState<string>(() => conversations[0]?.id ?? '');
  const [agentBusy, setAgentBusy] = useState(false);

  /** 最新的会话快照：批量导入/合并是异步串行的，不能依赖闭包里可能过期的 records。 */
  const recordsRef = useRef<ConversationRecord[]>(records);

  useEffect(() => {
    recordsRef.current = records;
    storageRepository.save({ records, summaries, tasks });
  }, [records, summaries, tasks]);

  // 启动时与本地 MCP server 共享的 tasks.json 做一次按 updatedAt 的双向合并。
  useEffect(() => {
    void (async () => {
      const merged = await syncSharedTasks(storageRepository.load().tasks ?? []);
      setTasks(merged);
      setSharedPath(await sharedTasksPath());
    })();
  }, []);

  // 启动后静默检查一次更新：不弹窗、不打断，只有确实有新版本时才在底部提示一句。
  // 延迟 4 秒是为了避开启动时的模型探测与数据加载，别让两个网络请求挤在一起。
  useEffect(() => {
    if (!loadUpdatePreferences().autoCheck) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        const response = await checkForUpdate();
        markCheckedAt(Date.now());
        if (response.available) {
          setToast(`发现新版本 v${response.version}，到「隐私与智能体 → 关于与版本」更新。`);
        }
      })();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    saveAgentConversations(conversations);
  }, [conversations]);

  useEffect(() => {
    void llmStatus().then(setLlmInfo).catch(() => undefined);
  }, []);

  const toolbox = useMemo(
    () => new TaskToolbox({
      tasks,
      onChange: (next: TaskItem[]) => {
        setTasks(next);
        void writeSharedTasks(next);
      }
    }),
    [tasks]
  );

  const selectedRecord = records.find((record) => record.id === selectedId);
  const selectedSummary = summaries.find((summary) => summary.conversationId === selectedId);
  const totalSegments = records.reduce((total, record) => total + record.segments.length, 0);
  const openTaskCount = tasks.filter((task) => task.status === 'open').length;
  const batchState = batchProgress(batchItems);

  const updateJob = (id: string, progress: number, status: JobStatus) => {
    setJobs((current) =>
      current.map((job) => (job.id === id ? { ...job, progress, status } : job))
    );
  };

  const handleImport = (payload: ImportPayload) => {
    setPendingPayload(payload);
    setConsentOpen(true);
  };

  const pushJob = (kind: Job['kind'], label: string): string => {
    const jobId = createId('job');
    setJobs((current) => [
      ...current,
      { id: jobId, kind, label, status: 'running', progress: 0, createdAt: nowIso() }
    ]);
    return jobId;
  };

  /** 统一落库步骤：把这一批会话引用到的附件写进本机媒体库。 */
  const storeMedia = async (
    parsed: ConversationRecord[],
    mediaFiles: Parameters<typeof collectMediaAssets>[1]
  ): Promise<ConversationRecord[]> => {
    const assets = collectMediaAssets(parsed, mediaFiles);
    if (assets.length === 0) return parsed;
    if (!mediaStoreAvailable()) {
      return disableMediaAssets(
        parsed,
        '当前环境不支持本机媒体库，附件无法持久化；请在桌面客户端重新导入导出目录。'
      );
    }
    try {
      await putMediaAssets(assets);
      return parsed;
    } catch {
      return disableMediaAssets(parsed, '本机媒体库写入失败：附件未保存，请重新导入导出目录。');
    }
  };

  /**
   * 导入并自动处理「同一个微信聊天对象」：
   *  - 没导入过 → 新增会话；
   *  - 导入过 → 先把新导出目录并进旧目录（JSON 按微信口径去重排序、TXT 重新生成、媒体按名补齐），
   *    再按合并后的正文重建这一条会话，名称/备注/类型一起刷新；
   *  - 没有磁盘目录可合并（选择文件导入、旧目录已被移走）时，退化为在内存里合并片段。
   *
   * 全程串行并自己维护一份最新的 records 快照，避免批量导入时读到上一次的旧状态。
   */
  const importAndMerge = async (
    payload: ImportPayload
  ): Promise<{
    added: ConversationRecord[];
    merged: Array<{ record: ConversationRecord; added: number }>;
  }> => {
    const probe = parseImportPayloads(payload);
    let current = recordsRef.current;
    const added: ConversationRecord[] = [];
    const merged: Array<{ record: ConversationRecord; added: number }> = [];
    const dirName = (path: string | undefined) => path?.split(/[\\/]/).filter(Boolean).pop();

    for (const incoming of probe) {
      const target = findMergeTarget(current, incoming);
      if (!target) {
        const [stored] = await storeMedia([incoming], payload.mediaFiles);
        added.push(stored);
        current = [stored, ...current];
        continue;
      }

      let next: ConversationRecord | undefined;
      let delta = 0;
      const canMergeOnDisk =
        isDesktopRuntime() &&
        Boolean(target.sourceDirectory) &&
        Boolean(payload.sourceDirectory) &&
        pathKey(target.sourceDirectory!) !== pathKey(payload.sourceDirectory!);

      if (canMergeOnDisk) {
        try {
          const result = await mergeExportDirectory(payload.sourceDirectory!, target.sourceDirectory!);
          // 合并后的旧目录才是完整正文：重新读一遍，按旧会话 id 重建，附件也挂在旧会话下。
          const bundle = await readExportBundle(target.sourceDirectory!);
          const mergedPayload: ImportPayload = { ...bundleToImportPayload(bundle), recordId: target.id };
          const reparsed = parseImportPayloads(mergedPayload);
          const [stored] = await storeMedia([reparsed[0]], mergedPayload.mediaFiles);
          const outcome = mergeRecord(target, stored, {
            sourceName: dirName(result.source),
            addedOverride: result.added
          });
          next = outcome.record;
          delta = outcome.added;
        } catch {
          next = undefined;
        }
      }

      if (!next) {
        // 内存合并：同一 payload 重新解析到旧会话 id 下，片段 id 加前缀避免冲突。
        const segmentPrefix = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const reparsed = parseImportPayloads({ ...payload, recordId: target.id, segmentPrefix });
        const matching =
          reparsed.find((record) => chatKeyOf(record) === chatKeyOf(target)) ?? reparsed[0] ?? incoming;
        const [stored] = await storeMedia([matching], payload.mediaFiles);
        const outcome = mergeRecord(target, stored, { sourceName: dirName(payload.sourceDirectory) });
        next = outcome.record;
        delta = outcome.added;
      }

      current = current.map((record) => (record.id === target.id ? next! : record));
      merged.push({ record: next!, added: delta });
    }

    recordsRef.current = current;
    setRecords(current);
    return { added, merged };
  };

  /**
   * 导入后的摘要与同步：withSync=true 时走完整的摘要/索引任务并写入同步队列，
   * false 时只生成结构化摘要（不占用队列、不写同步包）。失败只影响摘要，不回滚已导入的会话。
   */
  const summarizeAndSync = async (
    record: ConversationRecord,
    withSync: boolean
  ): Promise<{ synced: boolean; error?: string }> => {
    if (!withSync) {
      // 走模型引擎（未启用模型时自动回退规则摘要），失败不阻塞导入。
      const outcome = await generateSummary({ record });
      setSummaries((current) => [
        ...current.filter((item) => item.conversationId !== record.id),
        outcome.summary
      ]);
      if (outcome.warning) setToast(`摘要已生成（${outcome.warning}）`);
      return { synced: false };
    }
    const jobId = pushJob('summary', `摘要与索引：${record.title}`);
    try {
      const result = await processRecord(record, (progress) => updateJob(jobId, progress, 'running'));
      setSummaries((current) => [
        ...current.filter((item) => item.conversationId !== record.id),
        result.summary
      ]);
      updateJob(jobId, 100, 'done');
      if (result.warning) setToast(`摘要已生成（${result.warning}）`);
      await syncRecord(record, record.deviceId, 'local-demo-secret');
      setSyncLabel('已同步');
      return { synced: true };
    } catch (error) {
      updateJob(jobId, 100, 'failed');
      return { synced: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  /**
   * agent 抓取窗口的导入回调：逐个目录走「导入 + 同会话合并 + 摘要同步」，
   * 返回新增/合并统计，窗口据此显示每个聊天对象的结果。
   */
  const importPathsForFetch = async (paths: string[]): Promise<FetchImportSummary> => {
    let added = 0;
    let merged = 0;
    let mergedMessages = 0;
    let focusId: string | undefined;
    for (const path of paths) {
      const bundle = await readExportBundle(path);
      const result = await importAndMerge(bundleToImportPayload(bundle));
      added += result.added.length;
      merged += result.merged.length;
      mergedMessages += result.merged.reduce((sum, item) => sum + item.added, 0);
      focusId = focusId ?? result.added[0]?.id ?? result.merged[0]?.record.id;
      for (const record of [...result.added, ...result.merged.map((item) => item.record)]) {
        await summarizeAndSync(record, true);
      }
    }
    if (focusId) {
      setSelectedId(focusId);
      setFocusedSegmentId(undefined);
    }
    return { added, merged, mergedMessages, focusId };
  };

  const confirmImport = async () => {    if (!pendingPayload) return;
    const payload = pendingPayload;
    setConsentOpen(false);
    setPendingPayload(null);
    const { added, merged } = await importAndMerge(payload);
    const focusId = added[0]?.id ?? merged[0]?.record.id;
    if (focusId) setSelectedId(focusId);
    setFocusedSegmentId(undefined);
    openConversations();

    for (const record of added) {
      void summarizeAndSync(record, true);
    }
    for (const item of merged) {
      // 合并后正文变了：摘要必须重算，否则摘要还停留在导入前的内容。
      void summarizeAndSync(item.record, true);
    }
    if (added.length === 0 && merged.length > 0) {
      const total = merged.reduce((sum, item) => sum + item.added, 0);
      setToast(
        total > 0
          ? `已合并到已有会话：新增 ${total} 条消息，名称与备注已按最新导出更新。`
          : '已按时间去重：这次导出没有比本机更新的消息。'
      );
    }
  };

  /** 勾选的目录 → 清单项。目录列表读不到时按路径补一条，保证“勾了就一定进清单”。 */
  const buildBatchForPaths = async (paths: string[]): Promise<BatchItem[]> => {
    let directories: ExportDirectoryInfo[] = [];
    try {
      directories = await listExportDirectories();
    } catch {
      directories = [];
    }
    const wanted = new Set(paths.map(pathKey));
    const matched = directories.filter((directory) => wanted.has(pathKey(directory.path)));
    for (const path of paths) {
      if (!matched.some((directory) => pathKey(directory.path) === pathKey(path))) {
        matched.push({
          name: path.split(/[\\/]/).pop() || path,
          path,
          textFile: '',
          mediaCount: 0,
          modified: 0
        });
      }
    }
    return buildBatchItems(matched, records);
  };

  const openBatchImport = async (paths: string[]) => {
    if (paths.length === 0) return;
    const items = await buildBatchForPaths(paths);
    setBatchItems(items);
    setBatchOpen(true);
  };

  const toggleBatchItem = (id: string) => {
    setBatchItems((current) =>
      current.map((item) => (item.id === id ? { ...item, checked: !item.checked } : item))
    );
  };

  const toggleBatchAll = (checked: boolean) => {
    setBatchItems((current) =>
      current.map((item) => (item.status === 'pending' ? { ...item, checked } : item))
    );
  };

  /**
   * 串行执行队列：一条一条读目录、落库、生成摘要并同步。
   * 串行是为了不把本机磁盘与 CPU 打满，也让每一行的进度都能解释清楚。
   */
  const runBatch = async (items: BatchItem[]) => {
    const working = items.map((item) => ({ ...item }));
    const queue = working.filter(
      (item) => item.checked && (item.status === 'pending' || item.status === 'failed')
    );
    if (queue.length === 0) {
      setToast('没有勾选要导入的目录。');
      return;
    }
    setBatchRunning(true);
    setBatchOpen(true);
    setBatchItems(working.map((item) => ({ ...item })));
    const apply = () => setBatchItems(working.map((item) => ({ ...item })));
    let firstRecordId: string | undefined;

    for (const item of queue) {
      item.status = 'running';
      item.message = undefined;
      apply();

      const jobId = pushJob('import', `导入：${item.name}`);
      updateJob(jobId, 8, 'running');
      try {
        const bundle = await readExportBundle(item.path);
        updateJob(jobId, 40, 'running');
        const { added, merged } = await importAndMerge(bundleToImportPayload(bundle));
        const touched = [...added, ...merged.map((entry) => entry.record)];
        item.imported = added.length;
        item.merged = merged.length;
        item.mergedMessages = merged.reduce((sum, entry) => sum + entry.added, 0);
        firstRecordId = firstRecordId ?? added[0]?.id ?? merged[0]?.record.id;
        updateJob(jobId, 72, 'running');

        if (touched.length === 0) {
          item.status = 'failed';
          item.message = '没有解析出会话，请检查目录里的正文文件';
          updateJob(jobId, 100, 'failed');
        } else {
          item.status = 'done';
          const parts = [`新增 ${added.length} 条会话`];
          if (merged.length > 0) {
            parts.push(`合并 ${merged.length} 条已有会话（新增 ${item.mergedMessages} 条消息）`);
          }
          item.message = parts.join('，');
          updateJob(jobId, 100, 'done');
          let synced = 0;
          let summaryFailed = 0;
          for (const record of touched) {
            const result = await summarizeAndSync(record, batchAutoSummary);
            if (result.synced) synced += 1;
            if (result.error) summaryFailed += 1;
          }
          if (batchAutoSummary) {
            item.summarySynced = synced > 0;
            item.message +=
              summaryFailed > 0
                ? `，${summaryFailed} 条摘要失败（会话已保留）`
                : '，摘要与索引已同步';
          }
        }
      } catch (error) {
        item.status = 'failed';
        item.message = error instanceof Error ? error.message : String(error);
        updateJob(jobId, 100, 'failed');
      }
      apply();
    }

    const summary = summarizeBatch(working);
    setLastBatch(summary);
    setBatchRunning(false);
    setToast(formatBatchSummary(summary));
    if (firstRecordId) {
      setSelectedId(firstRecordId);
      setFocusedSegmentId(undefined);
    }
  };

  /** agent 确认后直接进入队列：清单里的范围就是它刚列出的待导入目录。 */
  const startBatchFromAgent = async (paths: string[]): Promise<number> => {
    const items = await buildBatchForPaths(paths);
    const count = items.filter((item) => item.checked).length;
    void runBatch(items);
    return count;
  };

  /**
   * 清除本地数据：与 agent 删除保持同一套规则——先把每条会话对应的导出文件夹移入回收站，
   * 成功后才清应用内会话；文件夹删不掉的会话会保留，避免「文件没了、会话还在」或反过来。
   * 返回一句可展示的摘要，界面在二次确认后展示。
   */
  const handleClear = async (): Promise<string> => {
    let directories: Awaited<ReturnType<typeof listExportDirectories>> = [];
    try {
      directories = await listExportDirectories();
    } catch {
      directories = [];
    }

    const cleared = new Set<string>();
    const trashed: string[] = [];
    const failed: string[] = [];
    for (const record of records) {
      const { directory } = resolveRecordDirectoryPath(record, directories);
      if (!directory) {
        cleared.add(record.id);
        continue;
      }
      try {
        const result = await trashExportDirectory(directory);
        if (!result.alreadyMissing) trashed.push(directory);
        cleared.add(record.id);
      } catch (error) {
        failed.push(`${record.title}：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const remaining = records.filter((record) => !cleared.has(record.id));
    if (remaining.length === 0) {
      storageRepository.clear();
      clearEnvelopes();
      clearExportHistory();
      clearExportPreferences();
      setExportHistory([]);
      void clearMediaAssets();
      void writeSharedTasks([]);
      setRecords([]);
      setSummaries([]);
      setTasks([]);
      setJobs([]);
      setSelectedId(undefined);
      setFocusedSegmentId(undefined);
      setSyncLabel('已清空');
    } else {
      // 有导出文件夹没删掉：只清成功的那部分，失败的会话原样保留。
      for (const record of records) {
        if (cleared.has(record.id)) void deleteRecordMedia(record.id);
      }
      const remainingSummaries = summaries.filter((summary) =>
        remaining.some((record) => record.id === summary.conversationId)
      );
      storageRepository.save({ records: remaining, summaries: remainingSummaries, tasks });
      setRecords(remaining);
      setSummaries(remainingSummaries);
      setSelectedId(remaining[0]?.id);
      setFocusedSegmentId(undefined);
      setSyncLabel('部分清除：有导出文件夹未能删除');
    }

    const removedCount = records.length - remaining.length;
    const lines: string[] = [
      remaining.length === 0
        ? `已清除 ${removedCount} 条会话、摘要、任务与同步队列中的本机副本。`
        : `已清除 ${removedCount} 条会话；${remaining.length} 条因导出文件夹删除失败而保留。`
    ];
    if (trashed.length > 0) lines.push(`${trashed.length} 个导出文件夹已移入系统回收站（可从回收站还原）。`);
    if (failed.length > 0) lines.push(`未能删除：${failed.join('；')}`);
    const message = lines.join(' ');
    setToast(message);
    return message;
  };

  /**
   * agent 的「删除该软件导出的所有聊天记录」：把本机所有导出文件夹移入回收站，
   * 再清掉这些文件夹对应的应用内会话；文件夹没删掉的会话保留，手动粘贴/通话转写不受影响。
   */
  const handleDeleteAllExports = async (paths: string[]): Promise<string> => {
    let targets = paths;
    if (targets.length === 0) {
      try {
        targets = (await listExportDirectories()).map((directory) => directory.path);
      } catch {
        targets = [];
      }
    }

    const trashed: string[] = [];
    const failed: string[] = [];
    const failedKeys = new Set<string>();
    for (const path of targets) {
      try {
        const result = await trashExportDirectory(path);
        if (!result.alreadyMissing) trashed.push(result.path);
      } catch (error) {
        failed.push(`${path.split(/[\\/]/).pop() || path}：${error instanceof Error ? error.message : String(error)}`);
        failedKeys.add(pathKey(path));
      }
    }

    const imported = records.filter(isExportedConversation);
    const kept = imported.filter(
      (record) => record.sourceDirectory && failedKeys.has(pathKey(record.sourceDirectory))
    );
    const removed = imported.filter((record) => !kept.includes(record));
    if (removed.length > 0) {
      const removedIds = new Set(removed.map((record) => record.id));
      for (const record of removed) void deleteRecordMedia(record.id);
      setRecords((current) => current.filter((record) => !removedIds.has(record.id)));
      setSummaries((current) => current.filter((summary) => !removedIds.has(summary.conversationId)));
      if (selectedId && removedIds.has(selectedId)) setSelectedId(undefined);
      setFocusedSegmentId(undefined);
    }
    // 文件都清干净了，导出记录也没有保留意义；有失败则留着方便排查。
    if (failed.length === 0) {
      clearExportHistory();
      setExportHistory([]);
    }

    const manual = records.length - imported.length;
    const lines = [
      `已删除 ${removed.length} 条从导出目录导入的会话（含摘要与本机媒体）。`
    ];
    if (trashed.length > 0) lines.push(`${trashed.length} 个导出文件夹已移入系统回收站（可从回收站还原）。`);
    if (kept.length > 0) lines.push(`${kept.length} 条会话因导出文件夹删除失败而保留：${failed.join('；')}`);
    else if (failed.length > 0) lines.push(`有 ${failed.length} 个文件夹未能删除：${failed.join('；')}`);
    if (manual > 0) lines.push(`手动粘贴与通话转写的 ${manual} 条会话未被删除。`);
    const message = lines.join('\n');
    const first = message.split('\n')[0] ?? '';
    setToast(first.length > 80 ? `${first.slice(0, 78)}…` : first);
    setSyncLabel('已删除导出内容');
    return message;
  };

  const handleDeleteConversation = (id: string) => {
    void deleteRecordMedia(id);
    const remaining = records.filter((record) => record.id !== id);
    setRecords(remaining);
    setSummaries((current) => current.filter((summary) => summary.conversationId !== id));
    if (selectedId === id) setSelectedId(remaining[0]?.id);
    setFocusedSegmentId(undefined);
    setSyncLabel('已删除会话');
  };

  /**
   * agent 专用：先删实际导出目录（回收站），成功后再清应用内会话。
   * 会话列表的删除键仍走 handleDeleteConversation，只删应用内记录。
   */
  const handleDeleteConversationWithFiles = async (id: string, sourceDirectory: string) => {
    const trashed = await trashExportDirectory(sourceDirectory);
    handleDeleteConversation(id);
    return trashed;
  };

  const handleRestoreBackup = (snapshot: Snapshot) => {
    const restored = snapshot.records
      .map((record) => repairLegacyRecord(record))
      .map((record) => ({ ...record, schemaVersion: record.schemaVersion || 1 }));
    setRecords(restored);
    setSummaries(initialSummaries(restored, snapshot));
    const restoredTasks = snapshot.tasks ?? [];
    setTasks(restoredTasks);
    void writeSharedTasks(restoredTasks);
    setSelectedId(restored[0]?.id);
    setFocusedSegmentId(undefined);
    setSyncLabel('已恢复备份（文本备份不含媒体附件，需重新导入导出目录）');
  };

  const handleAddTodo = (todo: TodoItem) => {
    const segment = todo.segmentId
      ? selectedRecord?.segments.find((item) => item.id === todo.segmentId)
      : undefined;
    const source: TaskSource = {
      conversationId: selectedSummary?.conversationId ?? 'manual',
      quote: segment?.text ?? todo.text
    };
    if (selectedRecord?.title) source.conversationTitle = selectedRecord.title;
    if (todo.segmentId) source.segmentId = todo.segmentId;
    const speaker = segment?.speaker ?? todo.owner;
    if (speaker) source.speaker = speaker;
    if (segment?.startedAt) source.occurredAt = segment.startedAt;
    const result = toolbox.createTask({
      title: todo.text,
      dueAt: todo.dueAt,
      owner: todo.owner,
      project: selectedSummary?.conversationId ?? 'inbox',
      source
    });
    setToast(result.duplicate
      ? `「${result.task.title}」已在任务中心，未重复创建。`
      : `已加入任务中心：${result.task.title}`);
  };

  // 智能体问答：动作命令（创建待办、精准定位发言）确定性执行，普通问题才走 RAG + 本地模型。
  /** 三处入口共用：从会话页带入当前会话，其它入口从全部会话里选。 */
  const openGoodsPanel = (recordId?: string) => {
    setGoodsFocusId(recordId);
    setGoodsOpen(true);
  };

  /**
   * 微信遥控。
   *
   * 只接受只读查询，以及「本来就还需要在本机点一下确认」的动作；删除/清空一律拒绝
   * （判定见 `parseRemoteCommand`）。回复也受「一个窗口 10 条」的限制，所以每个答案
   * 都收敛成一条短消息，不做多段寒暄。
   *
   * 会话和待办用 ref 取最新值：订阅只建立一次，否则数据一变就重新订阅，
   * 同一条入站消息可能被多个监听器重复执行。
   */
  const remoteSnapshot = useRef({ records, tasks });
  remoteSnapshot.current = { records, tasks };

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;

    const reply = async (text: string) => {
      try {
        await sendBridgeText(text);
      } catch (cause) {
        // 回复失败只丢这一条答案：最常见的原因是窗口 10 条用完了，用户回一句就能继续。
        console.warn('[wechat-remote] 回复失败', cause);
      }
    };

    const run = async (text: string) => {
      const command = parseRemoteCommand(text);
      const snapshot = remoteSnapshot.current;
      switch (command.kind) {
        case 'status': {
          const status = await startBridge().catch(() => null);
          await reply(
            formatStatusReply({
              conversationCount: snapshot.records.length,
              loggedIn: status?.loggedIn ?? true,
              remaining: status?.quota?.remaining ?? 0,
              lastInboundAt: status?.lastInboundAt ?? 0
            })
          );
          return;
        }
        case 'conversations':
          await reply(
            formatConversationReply(
              snapshot.records.map((record) => record.title),
              snapshot.records.length
            )
          );
          return;
        case 'tasks':
          await reply(
            formatTaskReply(
              snapshot.tasks.filter((task) => task.status === 'open').map((task) => task.title)
            )
          );
          return;
        case 'fetch':
          setFetchOpen(true);
          await reply('已在电脑上打开「抓取微信聊天记录」窗口，请在电脑上勾选会话并确认抓取。');
          return;
        case 'goods':
          openGoodsPanel();
          await reply('已在电脑上打开货品清单面板。勾选「发到我的微信」后生成，文件会直接推给你。');
          return;
        case 'refused':
          await reply(command.reason);
          return;
        case 'help':
        default:
          await reply(REMOTE_HELP);
      }
    };

    void onBridgeEvent((event) => {
      if (event.event !== 'inbound') return;
      const inbound = event.data as { text?: string; mailbox?: boolean } | undefined;
      // 已经转给信箱执行器的那条不再在这里回：否则同一个问题会收到两个答案，
      // 还要多占一个回复窗口的额度。
      if (inbound?.mailbox === true) return;
      const text = (inbound?.text ?? '').trim();
      if (text === '') return;
      void run(text);
    }).then((off) => {
      if (disposed) off();
      else unlisten = off;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleAsk = async (
    question: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>
  ) => {
    const command = parseCreateTaskCommand(question);
    if (command) {
      const result = toolbox.createTask({
        title: command.title,
        dueAt: command.dueAt,
        owner: command.owner,
        project: 'inbox',
        source: { conversationId: 'manual', quote: command.quote }
      });
      const answer = formatCreateTaskAnswer(command.title, result.duplicate, command.dueAt, command.owner);
      setToast(result.duplicate ? `「${command.title}」已在任务中心，未重复创建。` : `已创建待办：${command.title}`);
      return { answer, confidence: 1, citations: [] };
    }

    // 货品清单同样走确定性路径：先扫真实会话，再打开选择面板，不让模型凭空编清单。
    if (goodsListCommand(question)) {
      const lists = goodsLists;
      openGoodsPanel();
      return {
        answer:
          lists.length > 0
            ? `${formatGoodsCount(lists)}\n已打开清单面板：勾选会话后可调整纸张、字号、分栏，最后生成 .docx 或 .pdf。`
            : '当前已导入的会话里还没有识别到「货品 + 数量」。导入带订货数量的聊天记录后再试。',
        confidence: 1,
        citations: []
      };
    }

    // 待办状态动作必须真的写回任务中心：模型只能“生成一句已完成”，不能当执行结果。
    if (/^(?:取消修改|不修改)$/.test(question.trim())) {
      return { answer: '已取消，没有修改任何待办。', confidence: 1, citations: [] };
    }
    const taskPlan = resolveTaskAction(question, tasks);
    if (taskPlan) {
      if (!taskPlan.taskId) {
        return {
          answer: taskPlan.answer,
          confidence: 1,
          citations: [],
          ...(taskPlan.clarificationOptions?.length
            ? { clarificationOptions: taskPlan.clarificationOptions }
            : {})
        };
      }
      let updated: TaskItem | null = null;
      if (taskPlan.kind === 'complete') {
        updated = toolbox.completeTask(taskPlan.taskId);
      } else if (taskPlan.kind === 'void') {
        updated = toolbox.voidTask(taskPlan.taskId, '用户通过知识库问答标记作废');
      } else if (taskPlan.dueAt) {
        updated = toolbox.rescheduleTask(taskPlan.taskId, taskPlan.dueAt);
      }
      // 只读回写后的真实状态，绝不把模型生成的话当成执行结果。
      const verified = updated
        ? toolbox.searchTasks(updated.title).find((task) => task.id === updated!.id)
        : undefined;
      const answer = formatTaskActionAnswer(taskPlan, verified);
      setToast(verified ? `已更新待办：${verified.title}` : '待办更新失败，状态未改变');
      return { answer, confidence: 1, citations: [] };
    }

    // 「抓取微信聊天记录」要真的读本机数据库：先开专用窗口，由用户选分类、勾会话、
    // 选时间范围，最后一步才导出并导入；模型不参与，也不臆造抓取结果。
    if (looksLikeWeChatFetchCommand(question)) {
      setFetchOpen(true);
      return {
        answer: [
          '已打开「抓取微信聊天记录」窗口。',
          '步骤：① 扫描本机会话 → ② 按你的分类勾选要保留的聊天对象 → ③ 选时间范围 → ④ 一键抓取并导入。',
          '已经在软件里的会话会自动合并到原会话（按时间去重），不会出现两条同名会话。'
        ].join('\n'),
        confidence: 1,
        citations: []
      };
    }

    // 批量导入也要走确定性路径：先读真实目录、算出「哪些还没导入」，确认后才进队列。
    if (looksLikeBatchImportCommand(question)) {
      if (isCancelBatchImport(question)) {
        return { answer: '已取消批量导入，没有读取任何目录。', confidence: 1, citations: [] };
      }
      let directories: ExportDirectoryInfo[] = [];
      try {
        directories = await listExportDirectories();
      } catch {
        directories = [];
      }
      const intent = parseBatchImportQuestion(question, directories, records, lastBatch);
      if (intent) {
        if (intent.kind === 'confirm' && intent.paths.length > 0) {
          const count = await startBatchFromAgent(intent.paths);
          return {
            answer: [
              `已把 ${count} 个导出目录加入执行队列，正在逐个读取正文与附件${batchAutoSummary ? '，并自动生成摘要、同步到本机知识库' : ''}。`,
              '工作台的「处理队列」能看到实时进度；跑完后可以问我「导入进度」核对结果。'
            ].join('\n'),
            confidence: 1,
            citations: []
          };
        }
        return {
          answer: intent.answer,
          confidence: 1,
          citations: [],
          ...(intent.clarificationOptions?.length
            ? { clarificationOptions: intent.clarificationOptions }
            : {})
        };
      }
    }

    // agent 删除比会话列表的删除更彻底：先查磁盘上到底有没有这个导出目录与聊天记录，
    // 再反问确认；用户点「确认删除」后先移入回收站，最后才清应用内会话。
    // 应用内会话已经删过、但导出文件夹还在时，也能只删文件夹（mode=directory）。
    const deletion = await resolveDeleteRecordIntent(question, records);
    if (deletion) {
      // 「删除该软件导出的所有聊天记录」：全部导出文件夹 + 对应会话，范围在确认文案里列清。
      if (deletion.kind === 'confirm' && deletion.mode === 'all') {
        const message = await handleDeleteAllExports(deletion.paths ?? []);
        return { answer: message, confidence: 1, citations: [] };
      }
      if (deletion.kind === 'confirm' && (deletion.recordId || deletion.sourceDirectory)) {
        const label = deletion.title ?? deletion.target ?? '该会话';
        let fileNote = '该会话没有记录导出目录，本次只清理了应用内会话。';
        if (deletion.sourceDirectory) {
          try {
            const trashed = deletion.recordId
              ? await handleDeleteConversationWithFiles(deletion.recordId, deletion.sourceDirectory)
              : await trashExportDirectory(deletion.sourceDirectory);
            fileNote = trashed.alreadyMissing
              ? '导出文件夹已经不存在，没有可删除的磁盘文件。'
              : `导出文件夹已移入系统回收站（可从回收站还原）：\n${trashed.path}`;
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return {
              answer: `删除导出文件夹失败：${detail}\n为避免只删一半，未做任何其他删除。`,
              confidence: 1,
              citations: []
            };
          }
        } else if (deletion.recordId) {
          handleDeleteConversation(deletion.recordId);
        }
        const scope = deletion.recordId
          ? `已删除与「${label}」的应用内会话、摘要与本机媒体。`
          : `应用内本来就没有「${label}」的会话，本次只处理磁盘文件。`;
        return {
          answer: `${scope}\n${fileNote}`,
          confidence: 1,
          citations: []
        };
      }
      return {
        answer: deletion.answer,
        confidence: 1,
        citations: [],
        ...(deletion.clarificationOptions?.length ? { clarificationOptions: deletion.clarificationOptions } : {})
      };
    }

    // 「某人在某会话某时刻说了什么」按时间戳精确匹配，不交给模糊检索。
    const located = findExactMessages(question, records);
    if (located.query && located.hits.length > 0) {
      return {
        answer: formatExactMessageAnswer(located.hits),
        confidence: 1,
        citations: located.hits.slice(0, 8).map(({ segment }) => ({
          segmentId: segment.id,
          quote: `${segment.speaker}：${segment.text.trim()}`.slice(0, 76)
        }))
      };
    }

    // 「某某说过什么」按说话人精确列举；代词（我/他/对方）先反问让用户确认是谁。
    const speakerAnswer = answerSpeakerQuestion(question, records);
    if (speakerAnswer) return speakerAnswer;

    return askWithLocalModel(question, records, summaries, tasks, history);
  };

  const handleLocateTask = (conversationId: string, segmentId?: string) => {
    openConversations(conversationId, segmentId);
  };

  const handleSyncTasks = () => {
    void (async () => {
      const merged = await syncSharedTasks(tasks);
      setTasks(merged);
      setToast('已与本地 MCP 任务文件同步。');
    })();
  };

  const handleExportRecorded = (entry: Omit<ExportHistoryEntry, 'id' | 'at'>) => {
    setExportHistory(appendExportHistory(entry));
  };

  const handleOpenExportPath = (path: string) => {
    void (async () => {
      try {
        const result = await openExportDirectory(path);
        // 目录已被删（例如用 agent 删除过该会话）时，Rust 侧会退到上级目录并说明原因。
        if (result.fallback) setToast(result.message);
      } catch (error) {
        setToast(`打开导出目录失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  };

  const handleReimportLatest = () => {
    const latest = exportHistory[0];
    if (!latest?.directories.length) {
      setToast('尚无导出目录可重新导入。');
      return;
    }
    void (async () => {
      try {
        const bundle = await readExportBundle(latest.directories[0]);
        handleImport(bundleToImportPayload(bundle));
      } catch (error) {
        setToast(`重新导入失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  };

  /** 全局计数：所有能生成清单的会话，工作台卡片与问答共用同一份结果。 */
  const goodsLists = useMemo(() => buildGoodsLists(records), [records]);

  /**
   * 智能体界面。
   *
   * 三条路径刻意不同：
   * - 右侧功能按钮：注入一句提示词 + 立刻执行 + 当场给结论（不走模型，所以快）；
   * - 输入框自由提问：走 handleAsk，该确定性的分支仍然确定性执行；
   * - 回复里的「打开 X」：切回自己操作并停在该页，不自动跳走。
   */
  const agentRef = useRef({ list: conversations, active: activeChatId });
  agentRef.current = { list: conversations, active: activeChatId };

  /** 同步拿到（必要时新建）当前对话 id；同一 tick 内连续调用返回同一个。 */
  const resolveChat = (): string => {
    const { list, active } = agentRef.current;
    if (list.length === 0) {
      const conversation = createAgentConversation();
      agentRef.current = { list: [conversation], active: conversation.id };
      setConversations([conversation]);
      setActiveChatId(conversation.id);
      return conversation.id;
    }
    const id = list.some((item) => item.id === active) ? active : list[0].id;
    if (id !== active) {
      agentRef.current = { ...agentRef.current, active: id };
      setActiveChatId(id);
    }
    return id;
  };

  const appendChat = (id: string, entries: AgentEntry[]) => {
    setConversations((current) =>
      current.map((conversation) => {
        if (conversation.id !== id) return conversation;
        const hadUser = conversation.messages.some((entry) => entry.role === 'user');
        const firstPrompt = entries.find((entry) => entry.role === 'user')?.text ?? conversation.title;
        return {
          ...conversation,
          at: Date.now(),
          title: hadUser ? conversation.title : titleFromPrompt(firstPrompt),
          messages: [...conversation.messages, ...entries]
        };
      })
    );
  };

  const agentContext = (extra: Partial<AgentContext> = {}): AgentContext => {
    // 选择按当前清单现算：会话被删后自动失效，不会把不存在的会话算进份数。
    const selected = resolveGoodsSelection(goodsLists, goodsSelection);
    return {
      conversationCount: records.length,
      recentTitles: [...records]
        .slice(-5)
        .reverse()
        .map((record) => record.title),
      openTasks: tasks
        .filter((task) => task.status === 'open')
        .map((task) => ({ title: task.title, dueAt: task.dueAt })),
      goodsSessionCount: goodsLists.length,
      goodsItemCount: goodsLists.reduce((sum, list) => sum + list.items.length, 0),
      selectedGoodsCount: selected.length,
      selectedGoodsItemCount: selected.reduce((sum, list) => sum + list.items.length, 0),
      bridge: null,
      batchCandidateCount: 0,
      ...extra
    };
  };

  const askAgent = async (text: string) => {
    const id = resolveChat();
    const conversation = agentRef.current.list.find((item) => item.id === id);
    appendChat(id, [makeAgentEntry('user', text)]);
    setAgentBusy(true);
    try {
      const answer = await handleAsk(text, buildAgentTurns(conversation));
      appendChat(id, [
        makeAgentEntry('assistant', answer.answer, { choices: answer.clarificationOptions })
      ]);
    } catch (error) {
      appendChat(id, [
        makeAgentEntry('assistant', `这次没跑通：${error instanceof Error ? error.message : String(error)}`)
      ]);
    } finally {
      setAgentBusy(false);
    }
  };

  /** 回复落地：切回自己操作并停在该页；左侧「功能页面」也复用它。 */
  const openTab = (next: TabKey) => {
    setTab(next);
    setMode('manual');
    saveUiMode('manual');
    setToast(`已切换到「自己操作」· ${TAB_LABELS[next]}`);
  };

  /**
   * 跳到会话页并选中一条会话（可带片段）。
   *
   * 抓取窗口、任务卡、导入确认都从这里走。智能体模式下页签是隐藏的，只 setTab
   * 用户看到的是「点了没反应」，所以统一按 planTabJump 一并切回「自己操作」。
   */
  const openConversations = (recordId?: string, segmentId?: string) => {
    if (recordId) {
      setSelectedId(recordId);
      setFocusedSegmentId(segmentId);
    }
    // 跳过来是要看结果的，落在原文页；摘要仍在旁边一键可达。
    if (segmentId || recordId) setDetailTab('timeline');
    setTab('conversations');
    const jump = planTabJump(mode);
    if (!jump.switched) return;
    setMode(jump.mode);
    saveUiMode(jump.mode);
    setToast(`已切换到「自己操作」· ${TAB_LABELS.conversations}`);
  };

  const runAgentAction = async (action: AgentAction) => {
    const id = resolveChat();
    const extra: Partial<AgentContext> = {};

    if (action.run === 'fetch') setFetchOpen(true);
    if (action.run === 'goods') openGoodsPanel();
    if (action.run === 'print') {
      // 只打用户勾过的那几条：以前这里直接用了全量 goodsLists，
      // 结果面板里选 5 份，从智能体侧打印却变成全部 10 份。
      const selected = resolveGoodsSelection(goodsLists, goodsSelection);
      if (selected.length > 0) {
        setGoodsPreview(selected);
      } else {
        const stale = staleSelectionCount(goodsLists, goodsSelection);
        if (stale > 0) setToast(`之前选中的 ${stale} 份清单已不在，请重新勾选要打印的会话`);
        else if (goodsLists.length > 0) setToast('先勾选要打印的清单，再进预览');
        openGoodsPanel();
      }
    }
    if (action.id === 'bridge') {
      const status = await startBridge().catch(() => null);
      extra.bridge = status
        ? { loggedIn: status.loggedIn, remaining: status.quota?.remaining ?? 0 }
        : null;
    }
    if (action.run === 'batch') {
      let candidates = 0;
      try {
        const directories = await listExportDirectories();
        candidates = directories.length;
        if (candidates > 0) await openBatchImport(directories.map((item) => item.path));
      } catch {
        candidates = 0;
      }
      extra.batchCandidateCount = candidates;
    }

    const answer = buildInstantAnswer(action, agentContext(extra));
    appendChat(id, [
      makeAgentEntry('user', action.prompt),
      makeAgentEntry('assistant', answer.text, { action: answer.action })
    ]);

    // 纯跳转类动作不再在聊天里留「打开 X」按钮：回车后直接落地到目标页。
    // 需要弹面板/对话框的动作（抓取、货品、打印、批量导入）已经打开了自己的界面，不再切模式。
    if (action.tab && !action.run) openTab(action.tab);
  };

  const switchMode = (next: UiMode) => {
    setMode(next);
    saveUiMode(next);
    if (next === 'agent' && conversations.length === 0) {
      const conversation = createAgentConversation();
      agentRef.current = { list: [conversation], active: conversation.id };
      setConversations([conversation]);
      setActiveChatId(conversation.id);
    }
  };

  const newAgentChat = () => {
    const conversation = createAgentConversation();
    const next = [conversation, ...agentRef.current.list];
    agentRef.current = { list: next, active: conversation.id };
    setConversations(next);
    setActiveChatId(conversation.id);
  };

  const selectAgentChat = (id: string) => {
    agentRef.current = { ...agentRef.current, active: id };
    setActiveChatId(id);
  };

  const deleteAgentChat = (id: string) => {
    const remaining = agentRef.current.list.filter((item) => item.id !== id);
    const nextActive = agentRef.current.active === id ? remaining[0]?.id ?? '' : agentRef.current.active;
    agentRef.current = { list: remaining, active: nextActive };
    setConversations(remaining);
    setActiveChatId(nextActive);
  };

  const activeConversation =
    conversations.find((item) => item.id === activeChatId) ?? conversations[0];

  const stats = [
    { label: '会话总数', value: records.length, icon: MessagesSquare, accent: '#4F6BFF' },
    { label: '内容片段', value: totalSegments, icon: Layers3, accent: '#7C5CFF' },
    { label: '未完成任务', value: openTaskCount, icon: ListTodo, accent: '#2DD4BF' },
    { label: '本地处理率', value: '100%', icon: ShieldCheck, accent: '#16A34A' }
  ];

  return (
    <AppShell
      tab={tab}
      onTabChange={setTab}
      cloudEnabled={cloudEnabled}
      syncLabel={syncLabel}
      mode={mode}
      onModeChange={switchMode}
      agentNav={
        <AgentSidebar
          conversations={conversations}
          activeId={activeChatId}
          onNew={newAgentChat}
          onSelect={selectAgentChat}
          onDelete={deleteAgentChat}
          onOpenTab={openTab}
        />
      }
    >
      <div className="mx-auto max-w-[1600px] p-5 lg:p-7">
        {mode === 'agent' ? (
          <AgentWorkspace
            conversation={activeConversation}
            busy={agentBusy}
            llmRunning={llmInfo.running}
            onStartLlm={() => {
              void llmStart()
                .then(setLlmInfo)
                .catch(() => setToast('本地模型启动失败'));
            }}
            onAsk={(text) => void askAgent(text)}
            onAction={(action) => void runAgentAction(action)}
            unavailable={actionAvailability(agentContext())}
          />
        ) : (
          <>
        {tab === 'workbench' && (
          <div className="animate-fade-up space-y-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#4F6BFF]">Local-first workspace</p>
              <h1 className="mt-2 text-2xl font-semibold text-[#1F2937]">把聊天与通话，变成可检索的知识</h1>
              <p className="mt-2 text-sm text-[#4B5563]">手机只负责采集与查看，转写、摘要和问答都在你的桌面枢纽完成。</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {stats.map((stat) => {
                const Icon = stat.icon;
                return (
                  <div key={stat.label} className={`${glassCardClass} flex items-center gap-4 p-4`}>
                    <span
                      className="flex h-11 w-11 items-center justify-center rounded-2xl"
                      style={{ background: `${stat.accent}18`, color: stat.accent }}
                    >
                      <Icon size={19} />
                    </span>
                    <div>
                      <p className="text-2xl font-semibold text-[#1F2937]">{stat.value}</p>
                      <p className="text-xs text-[#9CA3AF]">{stat.label}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grid gap-5 xl:grid-cols-[1.35fr_0.9fr]">
              <SourceImportPanel
                onImport={handleImport}
                onBatchImport={(paths) => void openBatchImport(paths)}
              />
              <div className="space-y-5">
                {batchItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBatchOpen(true)}
                    className={`${glassCardClass} flex w-full items-center gap-3 p-4 text-left transition hover:border-[#4F6BFF]/40`}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
                      <ListChecks size={17} className={batchRunning ? 'animate-pulse' : undefined} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-[#1F2937]">
                        导入清单 · {batchState.done + batchState.failed}/{batchState.total} 项已处理
                      </span>
                      <span className="block truncate text-xs text-[#9CA3AF]">
                        {batchRunning
                          ? `执行中，完成 ${batchState.percent}% · 点击查看逐项进度`
                          : `成功 ${batchState.done} 项${batchState.failed > 0 ? ` · 失败 ${batchState.failed} 项` : ''} · 点击查看`}
                      </span>
                    </span>
                  </button>
                )}
                <ProcessingQueue jobs={jobs} />
                <button
                  type="button"
                  onClick={() => openGoodsPanel()}
                  className={`${glassCardClass} flex w-full items-center gap-3 p-4 text-left transition hover:border-[#2DD4BF]/50`}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2DD4BF]/12 text-[#0F766E]">
                    <ClipboardList size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-[#1F2937]">
                      货品清单 · {goodsLists.length} 条会话可生成
                    </span>
                    <span className="block truncate text-xs text-[#9CA3AF]">
                      合计 {goodsLists.reduce((sum, list) => sum + list.items.length, 0)} 项货品 · 可合并打印，导出 Word / PDF
                    </span>
                  </span>
                </button>
                <div className={`${glassCardClass} p-5`}>
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#1F2937]">
                    <BrainCircuit size={16} className="text-[#7C5CFF]" /> 智能体工作流
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-[#4B5563]">
                    {['采集导入', '本地转写', '结构化摘要', '切片索引', '带引用问答'].map((step, index) => (
                      <span key={step} className="flex items-center gap-2">
                        <span className="rounded-full bg-gradient-to-r from-[#4F6BFF]/10 to-[#2DD4BF]/10 px-3 py-1.5">
                          {index + 1}. {step}
                        </span>
                        {index < 4 && <span className="text-[#D1D5DB]">→</span>}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'conversations' && (
          <div className="animate-fade-up grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
            <ConversationList
              records={records}
              selectedId={selectedId}
              onSelect={(id) => {
                setSelectedId(id);
                setFocusedSegmentId(undefined);
              }}
              onDelete={handleDeleteConversation}
            />
            {/*
              原文与摘要共用一栏、按需切换：三栏并排时中间与右侧都不锁高，
              页面会被消息条数拉到好几屏，聊天区还比摘要区窄。
              这里锁成视口高度，只让内容区自己滚，页面本身不再变长。
            */}
            <section
              className={`${glassCardClass} flex ${PAGE_HEIGHT_CLASS} min-h-[420px] flex-col overflow-hidden p-0`}
            >
              <header className="flex items-center gap-2 border-b border-[#4F6BFF]/8 px-3 py-2">
                <div className="flex items-center gap-0.5 rounded-xl bg-[#F1F3F9] p-0.5">
                  {([
                    { key: 'timeline', label: '原文', icon: MessagesSquare },
                    { key: 'summary', label: '摘要', icon: Sparkles }
                  ] as const).map((item) => {
                    const Icon = item.icon;
                    const active = detailTab === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setDetailTab(item.key)}
                        aria-pressed={active}
                        className={`flex cursor-pointer items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-xs font-medium transition ${
                          active
                            ? 'bg-white text-[#4F46E5] shadow-sm'
                            : 'text-[#6B7280] hover:text-[#374151]'
                        }`}
                      >
                        <Icon size={13} /> {item.label}
                      </button>
                    );
                  })}
                </div>
                <span className="ml-auto hidden text-[11px] text-[#9CA3AF] sm:block">
                  {detailTab === 'timeline'
                    ? `${selectedRecord?.segments.length ?? 0} 条消息 · 按日期分段`
                    : '结构化摘要与原文引用'}
                </span>
              </header>
              <div className="min-h-0 flex-1 overflow-hidden">
                {detailTab === 'timeline' ? (
                  <ConversationTimeline
                    embedded
                    record={selectedRecord}
                    redactEnabled={redactEnabled}
                    focusedSegmentId={focusedSegmentId}
                    onOpenGoodsList={() => openGoodsPanel(selectedRecord?.id)}
                  />
                ) : (
                  <SummaryViewer
                    embedded
                    record={selectedRecord}
                    summary={selectedSummary}
                    redactEnabled={redactEnabled}
                    onCitationClick={(segmentId) => {
                      // 摘要里的引用要能落到原文：切回原文页并定位到那一条。
                      setFocusedSegmentId(segmentId);
                      setDetailTab('timeline');
                    }}
                    onAddTodo={handleAddTodo}
                  />
                )}
              </div>
            </section>
          </div>
        )}

        {tab === 'speaker' && (
          <SpeakerPage
            records={records}
            redactEnabled={redactEnabled}
            onLocate={(conversationId, segmentId) => {
              setSelectedId(conversationId);
              setFocusedSegmentId(segmentId);
              setDetailTab('timeline');
              setTab('conversations');
            }}
            onToast={setToast}
          />
        )}

        {tab === 'tasks' && (
          <div className="animate-fade-up">
            <TaskCenter
              toolbox={toolbox}
              tasks={tasks}
              records={records}
              summaries={summaries}
              sharedPath={sharedPath}
              redactEnabled={redactEnabled}
              onRefresh={handleSyncTasks}
              onLocate={handleLocateTask}
            />
          </div>
        )}

        {tab === 'wechat' && (
          <div className="animate-fade-up">
            <WeChatExportPanel
              onImport={handleImport}
              onExported={handleExportRecorded}
              lastExportPath={exportHistory[0]?.directories[0]}
            />
          </div>
        )}

        {tab === 'settings' && (
          <div className="animate-fade-up space-y-5">
            <div>
              <h1 className="text-2xl font-semibold text-[#1F2937]">隐私与智能体设置</h1>
              <p className="mt-2 text-sm text-[#4B5563]">数据入口、处理位置、云端授权与脱敏规则集中管理</p>
            </div>
            <AboutPanel />
            <WechatBridgePanel />
            <DataBackupPanel
              records={records}
              summaries={summaries}
              tasks={tasks}
              onRestore={handleRestoreBackup}
            />
            <ModelCloudPanel
              deviceId={records[0]?.deviceId ?? 'desktop-local'}
              onToast={setToast}
              onPurgeExpired={purgeExpired}
              onSyncComplete={(result) => {
                if (result.conflicts > 0) {
                  setToast(`同步完成，${result.conflicts} 条冲突已按规则自动裁决`);
                } else if (result.pushed + result.pulled > 0) {
                  setToast(`同步完成：推送 ${result.pushed} 条，拉取 ${result.pulled} 条`);
                }
              }}
            />
            <PrivacySettings
              records={records}
              cloudEnabled={cloudEnabled}
              onCloudChange={changeCloudEnabled}
              redactEnabled={redactEnabled}
              onRedactChange={changeRedactEnabled}
              onClear={handleClear}
              exportHistory={exportHistory}
              onOpenWeChatExport={() => setTab('wechat')}
              onOpenExportPath={handleOpenExportPath}
              onReimportLatest={handleReimportLatest}
            />
          </div>
        )}
          </>
        )}
      </div>
      <ConsentDialog
        open={consentOpen}
        payload={pendingPayload}
        onCancel={() => { setConsentOpen(false); setPendingPayload(null); }}
        onConfirm={() => void confirmImport()}
      />
      <GoodsListPanel
        open={goodsOpen}
        records={records}
        focusRecordId={goodsFocusId}
        initialSelection={goodsSelection}
        onClose={() => setGoodsOpen(false)}
        onPreview={(lists, remarks) => {
          // 确认过就记住：之后从智能体侧点「生成打印文件」只复现这几份，
          // 不会退化成「全部会话」，也不会因为本轮预览关掉就丢失选择。
          // 备注只留仍被选中、且填过内容的会话，取消勾选即视为放弃其备注。
          const kept: Record<string, string> = {};
          for (const list of lists) {
            const text = remarks[list.recordId] ?? list.remark;
            if (text.trim() !== '') kept[list.recordId] = text;
          }
          const selection: GoodsSelection = { recordIds: lists.map((list) => list.recordId), remarks: kept };
          setGoodsSelection(selection);
          saveGoodsSelection(selection);
          setGoodsOpen(false);
          setGoodsPreview(lists);
        }}
      />

      <GoodsListPreview
        open={Boolean(goodsPreview)}
        lists={goodsPreview ?? []}
        onClose={() => setGoodsPreview(null)}
      />

      <ImportBatchDialog
        open={batchOpen}
        items={batchItems}
        running={batchRunning}
        autoSummary={batchAutoSummary}
        onToggleAutoSummary={setBatchAutoSummary}
        onToggle={toggleBatchItem}
        onToggleAll={toggleBatchAll}
        onConfirm={() => void runBatch(batchItems)}
        onClose={() => setBatchOpen(false)}
        onOpenGoodsList={() => {
          setBatchOpen(false);
          openGoodsPanel();
        }}
      />

      <WeChatFetchDialog
        open={fetchOpen}
        records={records}
        onClose={() => setFetchOpen(false)}
        onImportPaths={importPathsForFetch}
        onOpenConversations={(recordId) => {
          setFetchOpen(false);
          openConversations(recordId);
        }}
      />
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-2 rounded-xl border border-white/70 bg-white/95 px-4 py-2.5 text-sm text-[#1F2937] shadow-lg">
          <CheckCircle2 size={16} className="shrink-0 text-[#16A34A]" /> {toast}
        </div>
      )}
    </AppShell>
  );
}
