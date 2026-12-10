import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  FileAudio,
  FolderOpen,
  Loader2,
  Mic2,
  RotateCcw,
  Save,
  Trash2
} from 'lucide-react';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { glassCardClass, ghostButtonClass, inputClass, primaryButtonClass } from '@convo/ui';
import type { ImportPayload } from '../services/importService';
import {
  asrEnvironment,
  asrPrepareAudio as prepareAudio,
  asrPrepareModel,
  asrSetModelDir,
  asrSettings,
  cancelAsr,
  cleanAsrTemp,
  describeAsrError,
  formatAsrTime,
  onAsrProgress,
  openAsrModelDir,
  runAsr,
  type AsrEnvironment,
  type AsrProgress,
  type AsrSegment,
  type AsrSettings
} from '../services/asrService';
import { isDesktopRuntime } from '../services/wechatExport';

interface AudioTranscribePanelProps {
  onImport: (payload: ImportPayload) => void;
  /** 外部（「选择录音文件」按钮）每加一次就打开一次系统文件对话框；0 表示还没触发过。 */
  pickSignal?: number;
}

/** 系统文件对话框只列这些扩展名；后端 ffmpeg 负责统一转 16 kHz 单声道。 */
const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'amr', 'aac', 'wma', 'opus', 'mp4', 'mov', 'silk'];

const baseName = (value: string) => value.replace(/^.*[\\/]/, '');
const withoutExtension = (value: string) => value.replace(/\.[^.]+$/, '');

export default function AudioTranscribePanel({ onImport, pickSignal = 0 }: AudioTranscribePanelProps) {
  const [path, setPath] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [env, setEnv] = useState<AsrEnvironment | null>(null);
  const [progress, setProgress] = useState<AsrProgress | null>(null);
  const [segments, setSegments] = useState<AsrSegment[]>([]);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [settings, setSettings] = useState<AsrSettings | null>(null);
  const [dirDraft, setDirDraft] = useState('');
  const [savingDir, setSavingDir] = useState(false);
  const desktop = isDesktopRuntime();

  /** 系统原生文件对话框；用户取消时返回 null，不动已有选择。 */
  const chooseFile = async () => {
    setError('');
    setNotice('');
    setExpanded(true);
    try {
      const picked = await openFileDialog({
        multiple: false,
        directory: false,
        title: '选择录音文件',
        filters: [{ name: '录音与音频', extensions: AUDIO_EXTENSIONS }]
      });
      if (typeof picked === 'string' && picked) setPath(picked);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '打开文件选择框失败，可直接在下方粘贴路径');
    }
  };

  useEffect(() => {
    if (pickSignal > 0) void chooseFile();
    // 只响应外部点击信号；chooseFile 每次渲染都是新函数，不进依赖数组。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickSignal]);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void asrEnvironment()
      .then((value) => {
        if (alive) setEnv(value);
      })
      .catch(() => {
        // 环境探测失败不阻塞输入，点击转写时会再次给出明确错误。
      });
    void asrSettings()
      .then((value) => {
        if (!alive) return;
        setSettings(value);
        setDirDraft(value.modelDir);
      })
      .catch(() => {
        // 配置读取失败按默认目录处理，不影响转写。
      });
    let unlisten: (() => void) | undefined;
    void onAsrProgress((value) => {
      if (alive) setProgress(value);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [desktop]);

  const downloadModel = async () => {
    setDownloading(true);
    setError('');
    setNotice('');
    try {
      const result = await asrPrepareModel();
      setNotice(result.prepared ? '模型已就绪，可以开始转写。' : '模型准备完成，请重新检测环境。');
      setEnv(await asrEnvironment());
    } catch (cause) {
      setError(describeAsrError(cause));
    } finally {
      setDownloading(false);
    }
  };

  const start = async () => {
    const source = path.trim().replace(/^["']|["']$/g, '');
    if (!source) {
      setError('请先填写录音文件的完整路径');
      return;
    }
    if (!consent) {
      setError('请先确认录音已取得通话方同意');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    setSegments([]);
    setProgress(null);
    try {
      const prepared = await prepareAudio(source);
      setProgress({
        taskId: '',
        phase: 'preparing',
        percent: 0,
        processed: 0,
        total: prepared.durationSec,
        message: prepared.reused ? '复用已预处理音频' : '已统一为 16 kHz 单声道'
      });
      const result = await runAsr(prepared.path);
      setSegments(result.segments);
      setNotice(
        result.segments.length > 0
          ? `转写完成，共 ${result.segments.length} 段。说话人标签仅为停顿推测，请校对后再导入。`
          : '转写完成，但没有识别到语音内容（可能只有音乐或静音）。'
      );
    } catch (cause) {
      setError(describeAsrError(cause));
    } finally {
      setBusy(false);
      void asrEnvironment().then(setEnv).catch(() => {});
    }
  };

  const stop = async () => {
    try {
      await cancelAsr();
      setNotice('已发送取消指令。');
    } catch (cause) {
      setError(describeAsrError(cause));
    }
  };

  const applySettings = (next: AsrSettings) => {
    setSettings(next);
    setDirDraft(next.modelDir);
  };

  const saveDir = async () => {
    setSavingDir(true);
    setError('');
    setNotice('');
    try {
      const next = await asrSetModelDir(dirDraft);
      applySettings(next);
      setEnv(await asrEnvironment());
      setNotice(
        `模型目录已保存：${next.modelDir}。这个目录里没有模型的话，请点「下载模型」，或把已有模型复制过来。`
      );
    } catch (cause) {
      setError(describeAsrError(cause));
    } finally {
      setSavingDir(false);
    }
  };

  const resetDir = async () => {
    setSavingDir(true);
    setError('');
    setNotice('');
    try {
      const next = await asrSetModelDir(null);
      applySettings(next);
      setEnv(await asrEnvironment());
      setNotice(`已恢复默认模型目录：${next.modelDir}`);
    } catch (cause) {
      setError(describeAsrError(cause));
    } finally {
      setSavingDir(false);
    }
  };

  const openDir = async () => {
    setError('');
    try {
      await openAsrModelDir(settings?.modelDir ?? '');
    } catch {
      setError('这个目录还不存在，先保存目录或下载模型后再打开。');
    }
  };

  const clearCache = async () => {
    try {
      const result = await cleanAsrTemp();
      setNotice(`已清理 ${result.removed} 个预处理缓存，原始录音未受影响。`);
    } catch (cause) {
      setError(describeAsrError(cause));
    }
  };

  const updateSegment = (index: number, field: 'speaker' | 'text', value: string) => {
    setSegments((current) =>
      current.map((segment, position) =>
        position === index ? { ...segment, [field]: value } : segment
      )
    );
  };

  const importTranscript = () => {
    const usable = segments.filter((segment) => segment.text.trim());
    if (usable.length === 0) return;
    const text = usable.map((segment) => `${segment.speaker}: ${segment.text}`).join('\n');
    const fileName = baseName(path.trim());
    onImport({
      title: withoutExtension(fileName) || '录音转写',
      text,
      sourceType: 'audio-import',
      fileName
    });
    setNotice('已送入摘要流程，校对后的说话人标签会保留在正文里。');
  };

  const missing: string[] = [];
  if (env && !env.ffmpegReady) missing.push('ffmpeg');
  if (env && !env.depsReady) missing.push('Python 依赖');
  if (env && !env.modelReady) missing.push('模型');

  const sourceLabel = !settings
    ? ''
    : settings.source === 'config'
      ? '已自定义'
      : settings.source === 'env'
        ? '环境变量指定'
        : '默认位置';

  const percent = progress && progress.phase === 'transcribing'
    ? Math.max(0, Math.min(100, progress.percent))
    : busy ? 2 : 0;

  return (
    <section className={`${glassCardClass} mt-3 p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="group flex min-w-0 items-center gap-2.5 text-left"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#7C5CFF]/10 text-[#7C5CFF]">
            <Mic2 size={16} />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-[#1F2937]">录音文件转写</span>
            <span className="mt-0.5 block truncate text-xs text-[#9CA3AF]">
              {!expanded && path.trim()
                ? baseName(path.trim())
                : '选一段手机录音，本机转成文字，不上传、不联网'}
            </span>
          </span>
          <ChevronDown
            size={16}
            className={`shrink-0 text-[#9CA3AF] transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
            env?.ready
              ? 'bg-[#16A34A]/10 text-[#16A34A]'
              : 'bg-[#F59E0B]/10 text-[#B45309]'
          }`}
        >
          {env?.ready ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
          {env?.ready ? '本地环境就绪' : missing.length > 0 ? `缺少 ${missing.join('、')}` : '正在检测环境'}
        </span>
      </div>

      {expanded && (
        <>
      {env && missing.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#F59E0B]/25 bg-[#FFFBEB]/70 px-3 py-2">
          <p className="flex-1 text-[11px] leading-5 text-[#92400E]">
            模型约 1.6 GB，从 huggingface 镜像下载后只存本机。目录：{env.modelDir}
          </p>
          {!env.modelReady && (
            <button
              type="button"
              className={ghostButtonClass}
              onClick={() => void downloadModel()}
              disabled={downloading || busy}
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {downloading ? '下载中…' : '下载模型'}
            </button>
          )}
        </div>
      )}

      {settings && (
        <details className="mt-3 rounded-xl border border-[#E5E7EB] bg-white/60 px-3 py-2">
          <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#6B7280]">
            <span className="font-medium text-[#374151]">模型目录</span>
            <span className="break-all font-mono text-[10px] text-[#9CA3AF]">{settings.modelDir}</span>
            <span className="rounded-full bg-[#4F6BFF]/10 px-1.5 py-0.5 text-[10px] text-[#4F6BFF]">
              {sourceLabel}
            </span>
            {settings.exists && !settings.writable && (
              <span className="rounded-full bg-[#B91C1C]/10 px-1.5 py-0.5 text-[10px] text-[#B91C1C]">
                不可写
              </span>
            )}
          </summary>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              className={`${inputClass} flex-1 text-xs`}
              value={dirDraft}
              onChange={(event) => setDirDraft(event.target.value)}
              placeholder={settings.defaultModelDir}
              aria-label="模型存放目录"
              disabled={savingDir || busy}
            />
            <button
              type="button"
              className={ghostButtonClass}
              onClick={() => void saveDir()}
              disabled={savingDir || busy || !dirDraft.trim()}
            >
              {savingDir ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              保存并检测
            </button>
            <button
              type="button"
              className={ghostButtonClass}
              onClick={() => void resetDir()}
              disabled={savingDir || busy || settings.source !== 'config'}
              title={settings.source === 'config' ? '回到默认目录' : '当前已是默认目录'}
            >
              <RotateCcw size={14} /> 恢复默认
            </button>
            <button type="button" className={ghostButtonClass} onClick={() => void openDir()}>
              <FolderOpen size={14} /> 打开
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-5 text-[#9CA3AF]">
            目录会写进本机配置文件，重启后仍生效，不用再改环境变量。换目录后旧目录里的模型不会自动搬走：要么在新目录重新下载，要么把整个 models 文件夹复制过去。
            {settings.source === 'env' && ' 当前被环境变量 CONVO_ASR_MODEL_DIR 覆盖，保存后会以这里为准。'}
          </p>
        </details>
      )}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          className={`${inputClass} flex-1 text-xs`}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="点「选择文件」，或直接粘贴路径：D:\录音\会议记录.m4a"
          aria-label="录音文件路径"
          disabled={!desktop || busy}
        />
        <button
          type="button"
          className={ghostButtonClass}
          onClick={() => void chooseFile()}
          disabled={!desktop || busy}
        >
          <FolderOpen size={14} /> 选择文件
        </button>
        <button
          type="button"
          className={primaryButtonClass}
          onClick={() => void start()}
          disabled={!desktop || busy || !path.trim()}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <FileAudio size={15} />}
          {busy ? '转写中…' : '开始转写'}
        </button>
      </div>

      <label className="mt-2 flex items-start gap-2 text-[11px] leading-5 text-[#6B7280]">
        <input
          type="checkbox"
          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#4F6BFF]"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
          disabled={busy}
        />
        我已确认这段录音已取得通话方同意，并只在本机处理。
      </label>

      {busy && (
        <div className="mt-3 rounded-xl border border-[#4F6BFF]/20 bg-white/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs text-[#6B7280]">
            <span>{progress?.message ?? '正在准备…'}</span>
            <span>{Math.round(percent)}%</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#E5E7EB]">
            <div
              className="h-full rounded-full bg-[#4F6BFF] transition-all"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[11px] text-[#9CA3AF]">
              长音频需要几分钟，可以取消；取消后会清理临时文件。
            </p>
            <button type="button" className={ghostButtonClass} onClick={() => void stop()}>
              取消转写
            </button>
          </div>
        </div>
      )}

      {notice && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-[#16A34A]">
          <CheckCircle2 size={13} className="mt-0.5 shrink-0" /> {notice}
        </p>
      )}
      {error && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-[#B91C1C]">
          <AlertCircle size={13} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {segments.length > 0 && (
        <div className="mt-3 rounded-xl border border-[#E5E7EB] bg-white/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#1F2937]">
              转写结果 · {segments.length} 段（说话人可改成真实姓名）
            </p>
            <button type="button" className={primaryButtonClass} onClick={importTranscript}>
              <FileAudio size={14} /> 导入为会话
            </button>
          </div>
          <div className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-1">
            {segments.map((segment, index) => (
              <div
                key={segment.id}
                className="flex items-start gap-2 rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-2"
              >
                <input
                  value={segment.speaker}
                  onChange={(event) => updateSegment(index, 'speaker', event.target.value)}
                  className="w-12 shrink-0 rounded-md border border-[#E5E7EB] bg-[#F9FAFB] px-1.5 py-1 text-center text-xs text-[#4F6BFF] outline-none focus:border-[#4F6BFF]"
                  aria-label={`第 ${index + 1} 段说话人`}
                  title="启发式标注，请改成真实姓名"
                />
                <span className="mt-1 shrink-0 font-mono text-[10px] text-[#9CA3AF]">
                  {formatAsrTime(segment.start)}–{formatAsrTime(segment.end)}
                </span>
                <input
                  value={segment.text}
                  onChange={(event) => updateSegment(index, 'text', event.target.value)}
                  className="min-w-0 flex-1 border-0 bg-transparent text-xs leading-5 text-[#374151] outline-none"
                  aria-label={`第 ${index + 1} 段转写内容`}
                  title={segment.text}
                />
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-5 text-[#9CA3AF]">
            说话人按停顿自动分段，仅是辅助标注，不代表身份识别。未校对前摘要不会写入姓名。
          </p>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E7EB]/70 pt-3">
        <p className="text-[11px] leading-5 text-[#9CA3AF]">
          支持 mp3 / m4a / wav / flac / ogg / amr。微信语音不必先转换：在会话页的语音气泡上点「转文字」即可。单次上限 500 MB、2 小时。
        </p>
        <button type="button" className={ghostButtonClass} onClick={() => void clearCache()}>
          <Trash2 size={14} /> 清理转写缓存
        </button>
      </div>
        </>
      )}
    </section>
  );
}
