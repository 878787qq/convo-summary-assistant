import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Cloud, Database, EyeOff, FolderOpen, RotateCcw, Trash2 } from 'lucide-react';
import type { ConversationRecord } from '@convo/shared';
import { cn, glassCardClass } from '@convo/ui';
import { sourceLabel } from '../services/privacyService';
import { paginate } from '../services/paginate';
import Pagination from './Pagination';
import type { ExportHistoryEntry } from '../services/exportHistory';

/** 授权来源每条信息量较大，一页 8 条；可按需放大。 */
const SOURCE_PAGE_SIZE = 8;
const SOURCE_PAGE_OPTIONS = [8, 12, 20];

interface PrivacySettingsProps {
  records: ConversationRecord[];
  cloudEnabled: boolean;
  onCloudChange: (enabled: boolean) => void;
  redactEnabled: boolean;
  onRedactChange: (enabled: boolean) => void;
  /** 与 agent 删除同规则：先移导出文件夹进回收站，再清应用内数据；返回摘要文案。 */
  onClear: () => void | Promise<string | void>;
  /** 本次更新：真实 connecting 到本机微信导出记录。 */
  exportHistory: ExportHistoryEntry[];
  onOpenWeChatExport: () => void;
  onOpenExportPath: (path: string) => void;
  onReimportLatest: () => void;
}

function Toggle({ enabled, onChange, label }: { enabled: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      onClick={() => onChange(!enabled)}
      className={cn(
        'relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors',
        enabled ? 'bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF]' : 'bg-[#D1D5DB]'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
          enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
        )}
      />
    </button>
  );
}

export default function PrivacySettings({
  records,
  cloudEnabled,
  onCloudChange,
  redactEnabled,
  onRedactChange,
  onClear,
  exportHistory,
  onOpenWeChatExport,
  onOpenExportPath,
  onReimportLatest
}: PrivacySettingsProps) {
  const latest = exportHistory[0];
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearResult, setClearResult] = useState('');
  const [sourcePage, setSourcePage] = useState(1);
  const [sourceSize, setSourceSize] = useState(SOURCE_PAGE_SIZE);

  const sourcePaging = useMemo(
    () => paginate(records, sourcePage, sourceSize),
    [records, sourcePage, sourceSize]
  );

  // 删除会话或清除数据后，当前页可能已经不存在，退回最后一页。
  useEffect(() => {
    if (sourcePaging.info.page !== sourcePage) setSourcePage(sourcePaging.info.page);
  }, [sourcePaging.info.page, sourcePage]);
  /** 已记录来源目录的会话数：只用于确认文案，真实匹配在点击后由 Rust 侧完成。 */
  const knownFolderCount = new Set(
    records
      .map((record) => record.sourceDirectory)
      .filter((value): value is string => Boolean(value))
  ).size;
  const runClear = () => {
    void (async () => {
      setClearing(true);
      try {
        const result = await onClear();
        setConfirmingClear(false);
        if (typeof result === 'string') setClearResult(result);
      } catch (error) {
        setClearResult(`清除失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setClearing(false);
      }
    })();
  };
  const importedCount = records.filter((record) => {
    const source = record.consent?.source ?? '';
    return record.sourceType === 'chat-import' && /\.(json|txt)$/i.test(source);
  }).length;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <section className={`${glassCardClass} p-5`}>
        <h2 className="text-base font-semibold text-[#1F2937]">隐私与处理位置</h2>
        <p className="mt-1 text-xs text-[#9CA3AF]">敏感内容默认留在本机，云端调用需单独授权</p>
        <div className="mt-5 space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-white/70 bg-white/60 p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#16A34A]/10 text-[#16A34A]">
                <Database size={18} />
              </span>
              <div>
                <p className="text-sm font-medium text-[#1F2937]">本地处理</p>
                <p className="text-xs text-[#9CA3AF]">ASR、摘要、索引与问答均在桌面枢纽执行</p>
              </div>
            </div>
            <span className="rounded-full bg-[#16A34A]/10 px-2.5 py-1 text-xs font-medium text-[#16A34A]">默认开启</span>
          </div>
          <div className="flex items-center justify-between rounded-xl border border-white/70 bg-white/60 p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F59E0B]/10 text-[#F59E0B]">
                <Cloud size={18} />
              </span>
              <div>
                <p className="text-sm font-medium text-[#1F2937]">云端模型降级</p>
                <p className="text-xs text-[#9CA3AF]">仅在本地能力不足且用户确认后使用</p>
              </div>
            </div>
            <Toggle enabled={cloudEnabled} onChange={onCloudChange} label="云端模型授权" />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-white/70 bg-white/60 p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
                <EyeOff size={18} />
              </span>
              <div>
                <p className="text-sm font-medium text-[#1F2937]">脱敏预览</p>
                <p className="text-xs text-[#9CA3AF]">展示时隐藏手机号、身份证号与卡号</p>
              </div>
            </div>
            <Toggle enabled={redactEnabled} onChange={onRedactChange} label="脱敏预览" />
          </div>
        </div>
      </section>

      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#1F2937]">数据来源与授权</h2>
          <span className="text-xs text-[#9CA3AF]">{records.length} 条记录</span>
        </div>
        {/* 本次更新：把授权页与真正的微信导出数据连起来，而不是只列静态说明。 */}
        <div className="mt-4 rounded-2xl border border-[#4F6BFF]/20 bg-[#4F6BFF]/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderOpen size={16} className="text-[#4F6BFF]" />
              <p className="text-sm font-medium text-[#1F2937]">微信本机导出</p>
            </div>
            <span className="rounded-full bg-[#4F6BFF]/10 px-2.5 py-1 text-[11px] text-[#4F6BFF]">
              {exportHistory.length} 次导出 · 工作台已导入 {importedCount} 个会话
            </span>
          </div>
          {latest ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: '最近导出', value: new Date(latest.at).toLocaleString('zh-CN') },
                  { label: '会话', value: `${latest.chatCount} 个` },
                  { label: '消息', value: `${latest.messages} 条` },
                  { label: '媒体文件', value: `${latest.mediaExported} 个` }
                ].map((item) => (
                  <div key={item.label} className="rounded-xl bg-white/70 p-2.5">
                    <p className="text-[11px] text-[#9CA3AF]">{item.label}</p>
                    <p className="mt-0.5 truncate text-xs font-medium text-[#1F2937]" title={item.value}>{item.value}</p>
                  </div>
                ))}
              </div>
              <p className="mt-2 break-all text-[11px] text-[#6B7280]">
                目录：{latest.directories[0] || '未记录'} · 文件：{latest.files.length} 个
              </p>
            </>
          ) : (
            <p className="mt-3 text-xs leading-5 text-[#6B7280]">
              尚未从微信本机导出数据。导出后这里会显示真实的会话、消息与媒体统计，可直接打开目录或重新导入。
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenWeChatExport}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#4F6BFF] px-3 py-2 text-xs font-medium text-white transition hover:bg-[#3F5BEF]"
            >
              前往微信导出 <ArrowRight size={13} />
            </button>
            {latest?.directories[0] && (
              <button
                type="button"
                onClick={() => onOpenExportPath(latest.directories[0])}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#4F6BFF]/25 bg-white px-3 py-2 text-xs font-medium text-[#4F6BFF] hover:bg-[#4F6BFF]/5"
              >
                <FolderOpen size={13} /> 打开导出目录
              </button>
            )}
            {latest?.files.length ? (
              <button
                type="button"
                onClick={onReimportLatest}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#2DD4BF]/30 bg-white px-3 py-2 text-xs font-medium text-[#0F766E] hover:bg-[#2DD4BF]/5"
              >
                <RotateCcw size={13} /> 重新导入最近导出
              </button>
            ) : null}
          </div>
          {exportHistory.length > 1 && (
            <div className="mt-3 space-y-1 border-t border-white/70 pt-2">
              {exportHistory.slice(1, 4).map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-2 text-[11px] text-[#6B7280]">
                  <span className="min-w-0 truncate">
                    {new Date(entry.at).toLocaleString('zh-CN')} · {entry.chatCount} 个会话 / {entry.messages} 条
                  </span>
                  {entry.directories[0] && (
                    <button
                      type="button"
                      onClick={() => onOpenExportPath(entry.directories[0])}
                      className="shrink-0 cursor-pointer text-[#4F6BFF] hover:underline"
                    >
                      打开
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="mt-4 mb-2 text-xs font-medium text-[#6B7280]">工作台中已记录的授权来源</p>
        <div className="space-y-2.5">
          {sourcePaging.items.map((record) => (
            <div key={record.id} className="rounded-xl border border-white/70 bg-white/60 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <p className="truncate text-sm font-medium text-[#1F2937]">{record.title}</p>
                <span className="shrink-0 rounded-full bg-[#4F6BFF]/8 px-2 py-0.5 text-[11px] text-[#4F6BFF]">
                  {sourceLabel(record.sourceType)}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-5 text-[#9CA3AF]">{record.consent.notice}</p>
              <div className="mt-2 flex items-center gap-3 text-[11px] text-[#4B5563]">
                <span>授权：{record.consent.granted ? '已确认' : '未确认'}</span>
                <span>处理位置：{record.processingMode === 'local' ? '本机' : '授权云端'}</span>
                <span>来源：{record.consent.source}</span>
              </div>
            </div>
          ))}
        </div>
        <Pagination
          className="mt-3"
          total={sourcePaging.info.total}
          page={sourcePaging.info.page}
          pageCount={sourcePaging.info.pageCount}
          onPageChange={setSourcePage}
          unit="条"
          pageSize={sourceSize}
          pageSizeOptions={SOURCE_PAGE_OPTIONS}
          onPageSizeChange={(size) => {
            setSourceSize(size);
            setSourcePage(1);
          }}
        />
        <div className="mt-5 rounded-xl border border-[#EF4444]/15 bg-[#EF4444]/5 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-[#B91C1C]">清除本地数据</p>
              <p className="mt-1 text-xs text-[#9CA3AF]">
                删除会话、摘要与同步队列中的本机副本；会话对应的导出文件夹一并移入回收站
              </p>
            </div>
            {!confirmingClear && (
              <button
                type="button"
                onClick={() => { setConfirmingClear(true); setClearResult(''); }}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[#EF4444]/25 bg-white px-3 py-2 text-xs font-medium text-[#EF4444] transition hover:bg-[#EF4444]/10"
              >
                <Trash2 size={14} /> 清除
              </button>
            )}
          </div>
          {confirmingClear && (
            <div className="mt-3 rounded-xl border border-[#EF4444]/25 bg-white/85 p-3">
              <p className="text-xs leading-5 text-[#7F1D1D]">
                将删除 {records.length} 条会话与摘要，以及任务中心、同步队列中的本机副本。
              </p>
              <p className="mt-1 text-xs leading-5 text-[#7F1D1D]">
                {knownFolderCount > 0
                  ? `其中 ${knownFolderCount} 个已记录的导出文件夹会被移入系统回收站（可还原），其余会话也会按名称匹配真实存在的导出目录。`
                  : '每条会话会按名称匹配真实存在的导出目录，命中后移入系统回收站（可还原）。'}
                {' '}若某个导出文件夹删不掉，对应会话会保留，避免只删一半。
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={runClear}
                  disabled={clearing}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#EF4444] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#DC2626] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Trash2 size={13} /> {clearing ? '正在清除…' : '确认清除'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingClear(false)}
                  disabled={clearing}
                  className="inline-flex cursor-pointer items-center rounded-xl border border-[#D1D5DB] bg-white px-3 py-1.5 text-xs font-medium text-[#4B5563] hover:bg-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  取消
                </button>
              </div>
            </div>
          )}
          {clearResult && (
            <p className="mt-2 rounded-lg bg-white/80 px-2.5 py-2 text-[11px] leading-5 text-[#7F1D1D]">
              {clearResult}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
