import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileAudio,
  FolderOpen,
  ListChecks,
  Loader2,
  ShieldCheck,
  Upload,
  X
} from 'lucide-react';
import { glassCardClass, primaryButtonClass } from '@convo/ui';
import { MEDIA_FILE_ACCEPT, type ImportPayload } from '../services/importService';
import {
  filesToImportPayload,
  listExportDirectories,
  type ExportDirectoryInfo
} from '../services/importBundle';
import { isDesktopRuntime } from '../services/wechatExport';
import AudioTranscribePanel from './AudioTranscribePanel';

interface SourceImportPanelProps {
  onImport: (payload: ImportPayload) => void;
  /** 目录多选后统一进入「清单式确认 + 执行队列」。 */
  onBatchImport?: (paths: string[]) => void;
}

const TEXT_ACCEPT = '.txt,.json,.md,.mp3,.wav,.m4a';

export default function SourceImportPanel({ onImport, onBatchImport }: SourceImportPanelProps) {
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [directories, setDirectories] = useState<ExportDirectoryInfo[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  /** 多选：选中的导出目录路径，交给清单式确认弹窗。 */
  const [selected, setSelected] = useState<string[]>([]);
  /** 录音转写面板是否展开；与「选择导出目录」卡片同一套开关逻辑。 */
  const [audioOpen, setAudioOpen] = useState(false);
  const desktop = isDesktopRuntime();

  const toggleSelected = (path: string) => {
    setSelected((current) =>
      current.includes(path) ? current.filter((item) => item !== path) : [...current, path]
    );
  };

  const submitBatch = () => {
    if (selected.length === 0) return;
    setPickerOpen(false);
    onBatchImport?.(selected);
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = await filesToImportPayload(files);
      setFileName(payload.fileName ?? '');
      const count = payload.mediaFiles?.length ?? 0;
      setNotice(`已选择正文与 ${count} 个媒体文件，等待确认导入。`);
      onImport(payload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取所选文件失败');
    } finally {
      setBusy(false);
    }
  };

  /**
   * 桌面端不打开 WebView2 的原生文件对话框：系统「文档」被重定向到其它盘时，
   * Chromium 记住的上次目录会被解析成不存在的路径，Windows 每次都弹「位置不可用」。
   * 改为列出应用自己生成的、真实存在的导出目录，由用户点选。
   */
  const togglePicker = async () => {
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    setPickerOpen(true);
    setPickerBusy(true);
    setPickerError('');
    try {
      const list = await listExportDirectories();
      setDirectories(list);
      if (list.length === 0) {
        setPickerError('没有找到导出目录。可先在「微信本机导出」导出一次，再回来选择。');
      }
    } catch (cause) {
      setPickerError(cause instanceof Error ? cause.message : '读取导出目录列表失败');
    } finally {
      setPickerBusy(false);
    }
  };

  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">导入新内容</h2>
          <p className="mt-1 text-sm text-[#9CA3AF]">导入微信导出目录、录音文件，或本地聊天记录与媒体附件</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#16A34A]/10 px-2.5 py-1 text-xs font-medium text-[#16A34A]">
          <ShieldCheck size={13} /> 本地处理
        </span>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {desktop ? (
          <button
            type="button"
            className={`${glassCardClass} flex w-full items-center gap-3 border-dashed p-4 text-left transition hover:border-[#4F6BFF]/40 hover:bg-white`}
            onClick={() => void togglePicker()}
            disabled={busy}
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
              {busy ? <Loader2 size={18} className="animate-spin" /> : pickerOpen ? <X size={18} /> : <FolderOpen size={18} />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#1F2937]">选择导出目录（可多选，含附件）</p>
              <p className="truncate text-xs text-[#9CA3AF]">
                {selected.length > 0
                  ? `已勾选 ${selected.length} 个目录，待清单确认`
                  : fileName || '本机微信导出会话 · 自动带上 media/ 与 files/ 里的附件'}
              </p>
            </div>
          </button>
        ) : (
          <label className={`${glassCardClass} flex cursor-pointer items-center gap-3 border-dashed p-4 transition hover:border-[#4F6BFF]/40 hover:bg-white`}>
            <input
              type="file"
              multiple
              accept={`${TEXT_ACCEPT},${MEDIA_FILE_ACCEPT}`}
              className="hidden"
              onChange={(event) => {
                // 先复制 File 列表，再清空 input.value，避免异步读取时 FileList 被清空。
                const selected = [...(event.target.files ?? [])];
                void handleFiles(selected);
                event.target.value = '';
              }}
            />
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
              {busy ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#1F2937]">选择文件（可多选）</p>
              <p className="truncate text-xs text-[#9CA3AF]">
                {fileName || '聊天记录.json / .txt ＋ 图片、表情、音视频、文档'}
              </p>
            </div>
          </label>
        )}
        {desktop && (
          <button
            type="button"
            onClick={() => setAudioOpen((value) => !value)}
            className={`${glassCardClass} flex w-full items-center gap-3 border-dashed p-4 text-left transition hover:border-[#7C5CFF]/50 hover:bg-white ${
              audioOpen ? 'border-[#7C5CFF]/40' : ''
            }`}
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#7C5CFF]/10 text-[#7C5CFF]">
              {audioOpen ? <X size={18} /> : <FileAudio size={18} />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#1F2937]">录音文件转写</p>
              <p className="truncate text-xs text-[#9CA3AF]">
                mp3 / m4a / wav 等，本机转成文字，不上传
              </p>
            </div>
          </button>
        )}
      </div>

      {desktop && pickerOpen && (
        <div className="mt-3 rounded-2xl border border-[#4F6BFF]/20 bg-white/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-xs font-semibold text-[#1F2937]">本机导出会话（最近在前 · 可多选）</p>
              {selected.length > 0 && (
                <span className="rounded-full bg-[#4F6BFF]/10 px-2 py-0.5 text-[11px] font-medium text-[#4F6BFF]">
                  已选 {selected.length}
                </span>
              )}
            </div>
            <button
              type="button"
              className="rounded-lg p-1 text-[#9CA3AF] hover:bg-[#4F6BFF]/10 hover:text-[#4F6BFF]"
              onClick={() => setPickerOpen(false)}
              aria-label="关闭导出目录列表"
            >
              <X size={14} />
            </button>
          </div>
          {pickerBusy && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-[#6B7280]">
              <Loader2 size={13} className="animate-spin" /> 正在读取本机导出目录…
            </p>
          )}
          {!pickerBusy && (
            <div className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1">
              {directories.map((item) => {
                const checked = selected.includes(item.path);
                return (
                  <label
                    key={item.path}
                    className={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                      checked
                        ? 'border-[#4F6BFF]/50 bg-[#4F6BFF]/5'
                        : 'border-[#E5E7EB] bg-white hover:border-[#4F6BFF]/40'
                    } ${busy ? 'opacity-60' : ''}`}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 shrink-0 accent-[#4F6BFF]"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleSelected(item.path)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-[#1F2937]">{item.name}</span>
                        <span className="shrink-0 rounded-full bg-[#2DD4BF]/12 px-2 py-0.5 text-[11px] text-[#0F766E]">
                          {item.mediaCount} 个附件
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-[#9CA3AF]">{item.path}</span>
                      <span className="mt-0.5 block text-[11px] text-[#6B7280]">
                        {item.textFile}
                        {item.modified > 0 && ` · ${new Date(item.modified * 1000).toLocaleString('zh-CN')}`}
                      </span>
                    </span>
                  </label>
                );
              })}
              {pickerError && (
                <p className="flex items-start gap-1.5 text-xs text-[#B91C1C]">
                  <AlertCircle size={13} className="mt-0.5 shrink-0" /> {pickerError}
                </p>
              )}
            </div>
          )}
          {!pickerBusy && directories.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
                onClick={() => setSelected(directories.map((item) => item.path))}
                disabled={busy}
              >
                全选
              </button>
              <button
                type="button"
                className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
                onClick={() => setSelected([])}
                disabled={busy}
              >
                清空
              </button>
              <button
                type="button"
                className={`${primaryButtonClass} ml-auto`}
                onClick={submitBatch}
                disabled={busy || selected.length === 0}
              >
                <ListChecks size={15} /> 批量导入所选（{selected.length}）
              </button>
            </div>
          )}
          <p className="mt-2 text-[11px] leading-5 text-[#9CA3AF]">
            先勾选多个目录，再在清单里逐项核对后统一导入：已导入过的默认不勾选，导入后可自动生成摘要并同步。
            这里直接读取本机目录，不打开系统文件对话框，因此不会触发「位置不可用」。
          </p>
        </div>
      )}

      {desktop && audioOpen && <AudioTranscribePanel onImport={onImport} embedded />}

      {notice && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-[#16A34A]">
          <CheckCircle2 size={13} /> {notice}
        </p>
      )}
      {error && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-[#B91C1C]">
          <AlertCircle size={13} /> {error}
        </p>
      )}
    </section>
  );
}
