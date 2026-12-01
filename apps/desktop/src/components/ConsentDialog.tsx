import { FileText, Images, LockKeyhole, ShieldCheck, X } from 'lucide-react';
import { defaultConsentNotice } from '../services/privacyService';
import { ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import type { ImportPayload } from '../services/importService';

interface ConsentDialogProps {
  open: boolean;
  payload: ImportPayload | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ConsentDialog({ open, payload, onCancel, onConfirm }: ConsentDialogProps) {
  if (!open || !payload) return null;
  const mediaCount = payload.mediaFiles?.length ?? 0;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#111827]/30 p-4 backdrop-blur-sm">
      <div className={`${glassCardClass} w-full max-w-lg p-6`} role="dialog" aria-modal="true" aria-labelledby="consent-title">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white shadow-glow">
              <ShieldCheck size={20} />
            </span>
            <div>
              <h3 id="consent-title" className="text-base font-semibold text-[#1F2937]">确认内容与处理方式</h3>
              <p className="mt-0.5 text-xs text-[#9CA3AF]">开始解析前需要你的明确确认</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-5 space-y-3 rounded-2xl border border-white/70 bg-white/55 p-4">
          <div className="flex items-center gap-2 text-sm text-[#4B5563]">
            <FileText size={15} className="text-[#4F6BFF]" />
            <span className="font-medium text-[#1F2937]">{payload.title}</span>
            {payload.fileName && <span className="text-xs text-[#9CA3AF]">来自 {payload.fileName}</span>}
          </div>
          <p className="text-sm leading-6 text-[#4B5563]">{defaultConsentNotice}</p>
          <div className="flex items-center gap-2 rounded-xl bg-[#16A34A]/8 px-3 py-2 text-xs text-[#16A34A]">
            <LockKeyhole size={14} /> 处理位置：本机桌面枢纽 · 不自动上传 · 不自动发送
          </div>
          {mediaCount > 0 && (
            <div className="flex items-start gap-2 rounded-xl bg-[#4F6BFF]/8 px-3 py-2 text-xs leading-5 text-[#3730A3]">
              <Images size={14} className="mt-0.5 shrink-0" />
              <span>
                本次同时导入 {mediaCount} 个媒体附件（图片 / 表情 / 音视频 / 文件）。
                文件本体只写入本机媒体库，不进入聊天正文、同步包或文本备份，也不会上传；
                之后可在会话时间轴与摘要中查看，缺失项会明确标注。
              </span>
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={ghostButtonClass} onClick={onCancel}>取消</button>
          <button type="button" className={primaryButtonClass} onClick={onConfirm}>确认并导入</button>
        </div>
      </div>
    </div>
  );
}
