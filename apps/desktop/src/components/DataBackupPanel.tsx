import { useRef, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, Download, FolderOpen, Loader2, Upload, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import type { ConversationRecord, SummaryResult, TaskItem } from '@convo/shared';
import { ghostButtonClass, glassCardClass, inputClass, primaryButtonClass } from '@convo/ui';
import { createBackupPayload, readBackupPayload, type Snapshot } from '../services/storageRepository';
import { isDesktopRuntime } from '../services/wechatExport';

interface DataBackupPanelProps {
  records: ConversationRecord[];
  summaries: SummaryResult[];
  tasks: TaskItem[];
  onRestore: (snapshot: Snapshot) => void;
}

interface BackupFileInfo {
  name: string;
  path: string;
  size: number;
  modified: number;
}

function fileStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export default function DataBackupPanel({ records, summaries, tasks, onRestore }: DataBackupPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const desktop = isDesktopRuntime();
  const [pending, setPending] = useState<{ snapshot: Snapshot; name: string } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const [backupPath, setBackupPath] = useState('');

  const handleExport = () => {
    const payload = createBackupPayload({ records, summaries, tasks });
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `convo-summary-backup-${fileStamp()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setError('');
    setMessage(`已导出 ${records.length} 条会话、${summaries.length} 条摘要与 ${tasks.length} 条任务；媒体文件本体留在本机媒体库，不随 JSON 备份。`);
  };

  const applyBackupText = (text: string, name: string) => {
    if (text.length > 20 * 1024 * 1024) throw new Error('备份文件超过 20 MB 上限');
    const snapshot = readBackupPayload(text);
    setPending({ snapshot, name });
    setMessage(`已读取 ${name}：${snapshot.records.length} 条会话、${snapshot.summaries.length} 条摘要、${snapshot.tasks?.length ?? 0} 条任务。`);
  };

  const handleFile = async (file?: File) => {
    if (!file) return;
    setError('');
    setMessage('');
    try {
      applyBackupText(await file.text(), file.name);
    } catch (cause) {
      setPending(null);
      setError(cause instanceof Error ? cause.message : '读取备份文件失败');
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  /**
   * 桌面端不打开 WebView2 的原生文件对话框：系统「文档」重定向到别的盘时，
   * 记住的上次目录会被解析成不存在的路径，Windows 会反复弹「位置不可用」。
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
      const list = await invoke<BackupFileInfo[]>('list_backup_files');
      setBackups(list);
      if (list.length === 0) {
        setPickerError('没有找到备份文件。可先在上方「导出当前数据」，或在下方粘贴完整路径。');
      }
    } catch (cause) {
      setPickerError(cause instanceof Error ? cause.message : '读取备份文件列表失败');
    } finally {
      setPickerBusy(false);
    }
  };

  const loadFromPath = async (path: string, name?: string) => {
    const target = path.trim().replace(/^["']|["']$/g, '');
    if (!target) {
      setError('请填写备份文件路径');
      return;
    }
    setError('');
    setMessage('');
    try {
      const text = await invoke<string>('read_backup_file', { path: target });
      applyBackupText(text, name ?? target.split(/[\\/]/).pop() ?? target);
      setPickerOpen(false);
    } catch (cause) {
      setPending(null);
      setError(cause instanceof Error ? cause.message : '读取备份文件失败');
    }
  };

  const confirmRestore = () => {
    if (!pending) return;
    onRestore(pending.snapshot);
    setMessage('备份已恢复，会话与摘要已更新。');
    setPending(null);
  };

  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">数据备份与回退</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">备份包含会话正文、附件清单与摘要，请妥善保管</p>
        </div>
        <span className="rounded-full bg-[#4F6BFF]/8 px-2.5 py-1 text-xs font-medium text-[#4F6BFF]">
          {records.length} 条会话 · {summaries.length} 条摘要 · {tasks.length} 条任务
        </span>
      </div>

      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" className={primaryButtonClass} onClick={handleExport}>
          <Download size={16} /> 导出当前数据
        </button>
        {desktop ? (
          <button type="button" className={ghostButtonClass} onClick={() => void togglePicker()}>
            {pickerOpen ? <X size={16} /> : <Upload size={16} />} 选择备份文件
          </button>
        ) : (
          <>
            <button type="button" className={ghostButtonClass} onClick={() => inputRef.current?.click()}>
              <Upload size={16} /> 选择备份文件
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(event) => void handleFile(event.target.files?.[0])}
              aria-label="选择本地数据备份文件"
            />
          </>
        )}
      </div>

      {desktop && pickerOpen && (
        <div className="mt-3 rounded-2xl border border-[#4F6BFF]/20 bg-white/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#1F2937]">本机备份文件（最近在前）</p>
            <button
              type="button"
              className="rounded-lg p-1 text-[#9CA3AF] hover:bg-[#4F6BFF]/10 hover:text-[#4F6BFF]"
              onClick={() => setPickerOpen(false)}
              aria-label="关闭备份文件列表"
            >
              <X size={14} />
            </button>
          </div>
          {pickerBusy && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-[#6B7280]">
              <Loader2 size={13} className="animate-spin" /> 正在查找本机备份文件…
            </p>
          )}
          {!pickerBusy && (
            <div className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1">
              {backups.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-left transition hover:border-[#4F6BFF]/50 hover:bg-[#4F6BFF]/5"
                  onClick={() => void loadFromPath(item.path, item.name)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-[#1F2937]">{item.name}</span>
                    <span className="shrink-0 text-[11px] text-[#6B7280]">{(item.size / 1024).toFixed(1)} KB</span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#9CA3AF]">{item.path}</p>
                </button>
              ))}
              {pickerError && (
                <p className="flex items-start gap-1.5 text-xs text-[#B91C1C]">
                  <AlertCircle size={13} className="mt-0.5 shrink-0" /> {pickerError}
                </p>
              )}
            </div>
          )}
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              className={`${inputClass} flex-1 text-xs`}
              value={backupPath}
              onChange={(event) => setBackupPath(event.target.value)}
              placeholder="或粘贴备份 JSON 的完整路径"
              aria-label="备份文件路径"
            />
            <button
              type="button"
              className={ghostButtonClass}
              onClick={() => void loadFromPath(backupPath)}
              disabled={!backupPath.trim()}
            >
              <FolderOpen size={16} /> 读取
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-5 text-[#9CA3AF]">
            这里直接列出本机备份或按路径读取，不打开系统文件对话框，因此不会触发「位置不可用」。
            媒体文件本体留在本机媒体库，不随 JSON 备份；换机后需重新导入导出目录。
          </p>
        </div>
      )}

      {pending && (
        <div className="mt-4 rounded-2xl border border-[#F59E0B]/20 bg-[#F59E0B]/8 p-4">
          <p className="text-sm font-medium text-[#92400E]">确认用该备份覆盖当前数据？</p>
          <p className="mt-1 text-xs text-[#B45309]">
            {pending.name} · {pending.snapshot.records.length} 条会话 · {pending.snapshot.summaries.length} 条摘要 · {pending.snapshot.tasks?.length ?? 0} 条任务
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPending(null)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-medium text-[#4B5563] transition hover:bg-white/70"
            >
              <X size={14} /> 取消
            </button>
            <button
              type="button"
              onClick={confirmRestore}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#F59E0B] px-3 py-2 text-xs font-medium text-white transition hover:bg-[#D97706]"
            >
              <Check size={14} /> 确认导入
            </button>
          </div>
        </div>
      )}

      {message && (
        <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#16A34A]/8 px-3 py-2.5 text-sm text-[#15803D]">
          <CheckCircle2 size={16} /> {message}
        </div>
      )}
      {error && (
        <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#EF4444]/8 px-3 py-2.5 text-sm text-[#B91C1C]">
          <AlertCircle size={16} /> {error}
        </div>
      )}

      <p className="mt-4 text-xs leading-5 text-[#9CA3AF]">
        导入会覆盖当前会话与摘要。建议先“导出当前数据”留一份副本，再切换安装包版本。
      </p>
    </section>
  );
}
