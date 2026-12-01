import { AlertCircle, CheckCircle2, Clock3, Loader2 } from 'lucide-react';
import type { Job, JobStatus } from '@convo/shared';
import { cn, glassCardClass } from '@convo/ui';

const statusStyle: Record<JobStatus, { color: string; icon: typeof Clock3; label: string }> = {
  queued: { color: 'text-[#9CA3AF]', icon: Clock3, label: '排队中' },
  running: { color: 'text-[#4F6BFF]', icon: Loader2, label: '处理中' },
  done: { color: 'text-[#16A34A]', icon: CheckCircle2, label: '已完成' },
  failed: { color: 'text-[#EF4444]', icon: AlertCircle, label: '失败' },
  cancelled: { color: 'text-[#9CA3AF]', icon: Clock3, label: '已取消' }
};

// 批量导入会同时压入「导入」与「摘要」两类任务，标签要能一眼分开。
const kindLabel: Record<Job['kind'], string> = {
  import: '导入',
  transcribe: '转写',
  summary: '摘要',
  index: '索引'
};

export default function ProcessingQueue({ jobs }: { jobs: Job[] }) {
  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">处理队列</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">导入、转写、摘要与索引全部在本机执行</p>
        </div>
        <span className="rounded-full bg-[#4F6BFF]/8 px-2.5 py-1 text-xs font-medium text-[#4F6BFF]">
          {jobs.length} 个任务
        </span>
      </div>
      <div className="mt-4 space-y-3">
        {jobs.length === 0 && (
          <div className="rounded-xl border border-dashed border-[#4F6BFF]/15 p-4 text-center text-sm text-[#9CA3AF]">
            暂无任务，导入内容后会自动开始处理
          </div>
        )}
        {jobs.map((job) => {
          const meta = statusStyle[job.status];
          const Icon = meta.icon;
          return (
            <div key={job.id} className="rounded-xl border border-white/70 bg-white/60 p-3.5">
              <div className="flex items-center gap-3">
                <Icon size={16} className={cn(meta.color, job.status === 'running' && 'animate-spin')} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#1F2937]">{job.label}</p>
                  <p className="text-xs text-[#9CA3AF]">{meta.label} · {kindLabel[job.kind]}</p>
                </div>
                <span className="text-xs font-semibold text-[#4B5563]">{job.progress}%</span>
              </div>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#4F6BFF]/8">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF] transition-all duration-500"
                  style={{ width: `${job.progress}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
