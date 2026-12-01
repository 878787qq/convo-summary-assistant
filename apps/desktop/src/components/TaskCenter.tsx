import { useMemo, useState } from 'react';
import {
  ArrowRight, CalendarDays, Check, CheckCircle2, Clock3, FileText, FolderKanban,
  HardDrive, ListTodo, Plus, RefreshCw, Search, ShieldCheck, X, XCircle
} from 'lucide-react';
import type { TaskToolbox } from '@convo/agents';
import type {
  ConversationRecord, CreateTaskInput, SummaryResult, TaskItem
} from '@convo/shared';
import { badgeClass, cn, ghostButtonClass, glassCardClass, inputClass, primaryButtonClass } from '@convo/ui';
import { redactText } from '../services/privacyService';

type Filter = 'open' | 'done' | 'void' | 'all';

interface TaskCenterProps {
  toolbox: TaskToolbox;
  tasks: TaskItem[];
  records: ConversationRecord[];
  summaries: SummaryResult[];
  sharedPath: string | null;
  redactEnabled: boolean;
  onRefresh: () => void;
  onLocate?: (conversationId: string, segmentId?: string) => void;
}

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'open', label: '未完成' },
  { key: 'done', label: '已完成' },
  { key: 'void', label: '已作废' },
  { key: 'all', label: '全部' }
];

export default function TaskCenter({
  toolbox, tasks, records, summaries, sharedPath, redactEnabled, onRefresh, onLocate
}: TaskCenterProps) {
  const [filter, setFilter] = useState<Filter>('open');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [title, setTitle] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [owner, setOwner] = useState('');
  const [newProject, setNewProject] = useState('');
  const [formError, setFormError] = useState('');
  const [rescheduleId, setRescheduleId] = useState('');
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [voidId, setVoidId] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [notice, setNotice] = useState('');
  /** 刚删掉的已作废待办，用于「撤销」，避免误点后无法找回。 */
  const [undoTask, setUndoTask] = useState<TaskItem | null>(null);

  const projects = useMemo(() => toolbox.listProjects(), [toolbox]);
  const counts = useMemo(() => ({
    open: tasks.filter((task) => task.status === 'open').length,
    done: tasks.filter((task) => task.status === 'done').length,
    void: tasks.filter((task) => task.status === 'void').length,
    projects: projects.length
  }), [tasks, projects]);

  const shown = useMemo(() => {
    const byProject = (item: TaskItem) => !project || item.project === project;
    if (query.trim()) {
      return toolbox
        .searchTasks(query, { includeVoid: true })
        .filter((item) => (filter === 'all' || item.status === filter) && byProject(item));
    }
    if (filter === 'open') return toolbox.listOpenTasks({ project: project || undefined });
    if (filter === 'done') return toolbox.listCompletedTasks({ project: project || undefined });
    return toolbox
      .all()
      .filter((item) => (filter === 'all' || item.status === filter) && byProject(item))
      .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'));
  }, [toolbox, tasks, filter, query, project]);

  const create = () => {
    if (!title.trim()) {
      setFormError('请填写任务标题');
      return;
    }
    const input: CreateTaskInput = {
      title: title.trim(),
      project: newProject.trim() || 'inbox',
      ...(dueAt ? { dueAt } : {}),
      ...(owner.trim() ? { owner: owner.trim() } : {}),
      ...(newProject.trim()
        ? { source: { conversationId: 'manual', quote: title.trim(), conversationTitle: newProject.trim() } }
        : {})
    };
    const result = toolbox.createTask(input);
    setFormError('');
    setTitle('');
    setDueAt('');
    setOwner('');
    setNotice(result.duplicate
      ? `已存在同一事项（${result.task.title}），未重复创建。`
      : '任务已创建，并已写入本机共享文件。');
  };

  const promote = () => {
    let created = 0;
    let duplicates = 0;
    for (const summary of summaries) {
      const report = toolbox.promoteFromSummary(summary, records);
      created += report.created.length;
      duplicates += report.duplicates.length;
    }
    setNotice(`已从 ${summaries.length} 份摘要提取：新建 ${created} 条，去重跳过 ${duplicates} 条。`);
  };

  const commitReschedule = (id: string) => {
    if (!rescheduleDate) return;
    const result = toolbox.rescheduleTask(id, rescheduleDate);
    setNotice(result ? '截止日期已更新（同一事项没有新建任务）。' : '改期失败：日期无法识别或任务已作废。');
    setRescheduleId('');
    setRescheduleDate('');
  };

  const commitVoid = (id: string) => {
    if (!voidReason.trim()) return;
    toolbox.voidTask(id, voidReason.trim());
    setNotice('任务已标记作废，作废原因已保留供回溯。');
    setVoidId('');
    setVoidReason('');
  };

  /** 删除已作废的待办：作废只是标记，需要能真正清掉；提供撤销。 */
  const removeVoidTask = (task: TaskItem) => {
    const removed = toolbox.deleteTask(task.id);
    if (!removed) {
      setNotice('只有已作废的待办可以删除；进行中的待办请先作废。');
      return;
    }
    setUndoTask(removed);
    setNotice(`已删除已作废待办「${removed.title}」。`);
  };

  const undoRemove = () => {
    if (!undoTask) return;
    const restored = toolbox.restoreTask(undoTask);
    setUndoTask(null);
    setNotice(restored ? `已恢复待办「${restored.title}」。` : '该待办仍在列表中，未重复恢复。');
  };

  const stats = [
    { label: '未完成', value: counts.open, icon: ListTodo, color: '#4F6BFF' },
    { label: '已完成', value: counts.done, icon: CheckCircle2, color: '#16A34A' },
    { label: '已作废', value: counts.void, icon: XCircle, color: '#9CA3AF' },
    { label: '任务清单', value: counts.projects, icon: FolderKanban, color: '#7C5CFF' }
  ];

  return (
    <div className="animate-fade-up space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold text-[#1F2937]">任务中心</h1>
          <span className={badgeClass}>0.3.0 · 本地实体</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-[#16A34A]/10 px-2.5 py-1 text-[11px] font-medium text-[#16A34A]">
            <ShieldCheck size={12} /> 全程本机 · 无网络
          </span>
        </div>
        <p className="mt-2 text-sm text-[#4B5563]">
          摘要里的待办是只读快照；这里是可勾选、可改期、可作废、状态会持久化的任务实体。
          五类工具能力（列清单 / 查未完成 / 查已完成 / 搜任务 / 新建与完成）同时供本地 MCP 智能体调用。
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className={`${glassCardClass} flex items-center gap-4 p-4`}>
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl"
                style={{ background: `${stat.color}18`, color: stat.color }}>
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

      {sharedPath && (
        <div className={`${glassCardClass} flex flex-wrap items-center gap-2 p-4 text-xs text-[#4B5563]`}>
          <HardDrive size={14} className="text-[#7C5CFF]" />
          <span className="font-medium">与 MCP 共享的任务文件：</span>
          <code className="min-w-0 flex-1 break-all rounded-lg bg-white/70 px-2 py-1">{sharedPath}</code>
          <button type="button" className={ghostButtonClass} onClick={onRefresh}>
            <RefreshCw size={14} /> 同步改动
          </button>
        </div>
      )}

      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#1F2937]">
            <Plus size={15} className="text-[#4F6BFF]" /> 新建任务
          </h2>
          <button type="button" className={ghostButtonClass} onClick={promote}>
            <FileText size={14} /> 从全部摘要批量提取
          </button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-[1.6fr_1fr_1fr_1fr_auto]">
          <input className={inputClass} value={title} onChange={(event) => setTitle(event.target.value)}
            placeholder="任务标题（必填）" aria-label="任务标题" />
          <input className={inputClass} type="date" value={dueAt}
            onChange={(event) => setDueAt(event.target.value)} aria-label="截止日期" />
          <input className={inputClass} value={owner} onChange={(event) => setOwner(event.target.value)}
            placeholder="负责人（可选）" aria-label="负责人" />
          <input className={inputClass} value={newProject} onChange={(event) => setNewProject(event.target.value)}
            placeholder="清单（默认 inbox）" aria-label="任务清单" />
          <button type="button" className={primaryButtonClass} onClick={create}>
            <Plus size={15} /> 添加
          </button>
        </div>
        {formError && <p className="mt-2 text-xs text-[#B91C1C]">{formError}</p>}
        <p className="mt-2 text-xs leading-5 text-[#9CA3AF]">
          创建时自动做「指纹 → 关键词 → 已完成」三查去重；相对日期会转成 YYYY-MM-DD，识别不了宁可留空。
          已完成的同一事项不会重建，作废项可以重新建。
        </p>
      </section>

      <section className={`${glassCardClass} p-5`}>
        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map((option) => (
            <button key={option.key} type="button" onClick={() => setFilter(option.key)}
              className={cn('cursor-pointer rounded-xl px-3.5 py-2 text-sm font-medium transition',
                filter === option.key
                  ? 'bg-[#4F6BFF]/12 text-[#4F6BFF] ring-1 ring-[#4F6BFF]/30'
                  : 'bg-white/60 text-[#4B5563] hover:text-[#1F2937]')}>
              {option.label}
            </button>
          ))}
          <label className="relative ml-auto flex w-full max-w-xs items-center sm:w-auto">
            <Search size={15} className="absolute left-3 text-[#9CA3AF]" />
            <input className={`${inputClass} pl-9`} value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题 / 备注 / 通知原文" aria-label="搜索任务" />
          </label>
          <select className={`${inputClass} max-w-[190px]`} value={project}
            onChange={(event) => setProject(event.target.value)} aria-label="按清单筛选">
            <option value="">全部清单</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>{item.title}（{item.openCount}）</option>
            ))}
          </select>
        </div>

        {notice && (
          <div className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[#4F6BFF]/8 px-3 py-2 text-xs text-[#4F6BFF]">
            <span className="flex items-center gap-1.5"><Check size={13} /> {notice}</span>
            <span className="flex items-center gap-1">
              {undoTask && (
                <button type="button" onClick={undoRemove}
                  className="cursor-pointer rounded-md px-2 py-0.5 font-medium text-[#B45309] hover:bg-white/70">
                  撤销删除
                </button>
              )}
              <button type="button" onClick={() => { setNotice(''); setUndoTask(null); }} aria-label="关闭提示"
                className="cursor-pointer rounded p-0.5 hover:bg-white/60"><X size={12} /></button>
            </span>
          </div>
        )}

        <div className="mt-4 space-y-2.5">
          {shown.length === 0 && (
            <p className="rounded-xl border border-dashed border-[#4F6BFF]/15 p-6 text-center text-sm text-[#9CA3AF]">
              当前筛选下没有任务。可以在上方新建，或点「从全部摘要批量提取」。
            </p>
          )}
          {shown.map((task) => (
            <div key={task.id} className={cn(
              'rounded-2xl border p-3.5 transition',
              task.status === 'void' ? 'border-[#E5E7EB] bg-white/40 opacity-75'
                : 'border-white/70 bg-white/65'
            )}>
              <div className="flex items-start gap-3">
                {task.status === 'open' ? (
                  <button type="button" onClick={() => toolbox.completeTask(task.id)}
                    title="标记完成" aria-label={`完成 ${task.title}`}
                    className="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[#D1D5DB] bg-white text-white transition hover:border-[#16A34A] hover:bg-[#16A34A]/10" />
                ) : task.status === 'void' ? (
                  <button type="button" onClick={() => removeVoidTask(task)}
                    title="删除这条已作废的待办" aria-label={`删除已作废待办 ${task.title}`}
                    className="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md bg-[#9CA3AF] text-white transition hover:bg-[#B91C1C]"
                    data-role="delete-void-task">
                    <X size={12} />
                  </button>
                ) : (
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#16A34A] text-white">
                    <Check size={13} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className={cn('break-words text-sm font-medium',
                    task.status === 'done' ? 'text-[#9CA3AF] line-through' : 'text-[#1F2937]')}>
                    {redactText(task.title, redactEnabled)}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#9CA3AF]">
                    {task.dueAt && (
                      <span className="inline-flex items-center gap-1 text-[#4F6BFF]">
                        <CalendarDays size={11} /> {task.dueAt}
                      </span>
                    )}
                    {task.owner && <span>负责人 {redactText(task.owner, redactEnabled)}</span>}
                    <span className="inline-flex items-center gap-1"><FolderKanban size={11} /> {task.project}</span>
                    {task.completedAt && <span>完成于 {new Date(task.completedAt).toLocaleString('zh-CN')}</span>}
                    {task.voidReason && <span className="text-[#B45309]">作废：{task.voidReason}</span>}
                  </div>
                  {task.source?.quote && (
                    <div className="mt-2 rounded-xl bg-white/70 px-2.5 py-2">
                      <p className="flex items-center gap-1 text-[11px] font-medium text-[#7C5CFF]">
                        <FileText size={11} /> 来源原文
                        {task.source.conversationTitle && <span>· {redactText(task.source.conversationTitle, redactEnabled)}</span>}
                        {task.source.speaker && <span>· {redactText(task.source.speaker, redactEnabled)}</span>}
                        {task.source.occurredAt && <span>· {task.source.occurredAt}</span>}
                      </p>
                      <p className="mt-1 break-words text-xs leading-5 text-[#4B5563]">
                        {redactText(task.source.quote, redactEnabled).slice(0, 240)}
                      </p>
                    </div>
                  )}
                  {task.notes && <p className="mt-1.5 text-xs text-[#6B7280]">{redactText(task.notes, redactEnabled)}</p>}

                  {rescheduleId === task.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input type="date" className={`${inputClass} max-w-[180px]`} value={rescheduleDate}
                        onChange={(event) => setRescheduleDate(event.target.value)} aria-label="新的截止日期" />
                      <button type="button" className={primaryButtonClass} onClick={() => commitReschedule(task.id)}>保存改期</button>
                      <button type="button" className={ghostButtonClass} onClick={() => setRescheduleId('')}>取消</button>
                    </div>
                  )}
                  {voidId === task.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input className={`${inputClass} max-w-[260px]`} value={voidReason}
                        onChange={(event) => setVoidReason(event.target.value)}
                        placeholder="作废原因（必填，例如：通知已撤回）" aria-label="作废原因" />
                      <button type="button" className={primaryButtonClass} onClick={() => commitVoid(task.id)}>确认作废</button>
                      <button type="button" className={ghostButtonClass} onClick={() => setVoidId('')}>取消</button>
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                  {task.status !== 'void' && (
                    <>
                      <button type="button" className={ghostButtonClass} onClick={() => {
                        setRescheduleId(task.id);
                        setRescheduleDate(task.dueAt ?? '');
                        setVoidId('');
                      }} title="改期"><Clock3 size={13} /> 改期</button>
                      <button type="button" className={ghostButtonClass} onClick={() => {
                        setVoidId(task.id);
                        setVoidReason('');
                        setRescheduleId('');
                      }} title="作废"><XCircle size={13} /> 作废</button>
                    </>
                  )}
                  {task.source?.conversationId && onLocate && (
                    <button type="button" className={ghostButtonClass}
                      onClick={() => onLocate(task.source!.conversationId, task.source!.segmentId)}
                      title="定位到原文消息"><ArrowRight size={13} /> 定位原文</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs leading-5 text-[#9CA3AF]">
          衔接校验：每次从摘要批量提取都按去重指纹比对，旧未完成项不会凭空消失；
          任务状态按 updatedAt 与本地 MCP server 双向对齐，两边都不会覆盖较新的改动。
        </p>
      </section>
    </div>
  );
}
