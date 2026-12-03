/**
 * 「按人查发言」独立页面。
 *
 * 布局：左边选人（含发言条数与最近发言），右边按天列出这个人的原话。
 * 为什么不做成聊天里的一句回答——用户要的是能翻、能筛、能回跳的浏览体验，
 * 一句模型回答既不能翻页也不能定位到原文。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarRange,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  MessagesSquare,
  Search,
  UserRound
} from 'lucide-react';
import type { ConversationRecord } from '@convo/shared';
import { cn, glassCardClass, inputClass } from '@convo/ui';
import { redactText } from '../services/privacyService';
import {
  collectSpeakers,
  collectStatements,
  conversationOptionsFor,
  groupByDate,
  statementsToText,
  SPEAKER_RANGE_OPTIONS,
  type SpeakerRange
} from '../services/speakerCatalog';
import { paginate, pageOfIndex } from '../services/paginate';
import Pagination from './Pagination';

/** 说话人每页 20 位：左栏能一屏看完，又不会长到需要滚很久。 */
const SPEAKER_PAGE_SIZE = 20;
/** 原话默认每页 30 条，可按用户习惯放大。 */
const STATEMENT_PAGE_SIZE = 30;
const STATEMENT_PAGE_OPTIONS = [30, 50, 100];

interface SpeakerPageProps {
  records: ConversationRecord[];
  redactEnabled: boolean;
  /** 跳到该会话并定位到这条消息。 */
  onLocate: (conversationId: string, segmentId: string) => void;
  onToast: (message: string) => void;
}

const selectClass =
  'cursor-pointer rounded-xl border border-[#4F6BFF]/18 bg-white/80 px-2.5 py-2 text-xs text-[#4B5563] outline-none transition hover:border-[#4F6BFF]/35 focus:border-[#4F6BFF]/55';

function avatarOf(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') return '?';
  return trimmed.slice(0, 1);
}

export default function SpeakerPage({ records, redactEnabled, onLocate, onToast }: SpeakerPageProps) {
  const speakers = useMemo(() => collectSpeakers(records), [records]);
  const [active, setActive] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [range, setRange] = useState<SpeakerRange>('all');
  const [conversationId, setConversationId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** 左栏说话人分页。 */
  const [speakerPage, setSpeakerPage] = useState(1);
  /** 右栏原话分页：条数可变，翻页按当前页显示，日期分组只覆盖本页。 */
  const [statementPage, setStatementPage] = useState(1);
  const [statementSize, setStatementSize] = useState(STATEMENT_PAGE_SIZE);
  const speakerListRef = useRef<HTMLDivElement | null>(null);
  const statementListRef = useRef<HTMLDivElement | null>(null);

  // 记录变化后原选中的人可能不存在了（删了会话），退回第一人。
  useEffect(() => {
    if (speakers.length === 0) {
      if (active !== null) setActive(null);
      return;
    }
    if (!active || !speakers.some((item) => item.name === active)) {
      setActive(speakers[0].name);
      setConversationId('');
      setKeyword('');
    }
  }, [speakers, active]);

  const visibleSpeakers = useMemo(() => {
    const key = search.trim().toLowerCase();
    if (key === '') return speakers;
    return speakers.filter((item) => item.name.toLowerCase().includes(key));
  }, [speakers, search]);

  const speakerPaging = useMemo(
    () => paginate(visibleSpeakers, speakerPage, SPEAKER_PAGE_SIZE),
    [visibleSpeakers, speakerPage]
  );

  const conversationOptions = useMemo(
    () => (active ? conversationOptionsFor(records, active) : []),
    [records, active]
  );

  const statements = useMemo(
    () =>
      active
        ? collectStatements(records, active, { range, keyword, conversationId: conversationId || undefined })
        : [],
    [records, active, range, keyword, conversationId]
  );

  const statementPaging = useMemo(
    () => paginate(statements, statementPage, statementSize),
    [statements, statementPage, statementSize]
  );

  // 只对本页语句分组：跨页继续保留「某天 · N 条」的抬头，但不会因为整月数据把页面拉长。
  const groups = useMemo(() => groupByDate(statementPaging.items), [statementPaging.items]);
  const totalStatements = useMemo(
    () => speakers.reduce((sum, item) => sum + item.count, 0),
    [speakers]
  );

  // 搜索后页码可能越界，回到最后一页；选中的说话人被筛掉了也一样。
  useEffect(() => {
    if (speakerPaging.info.page !== speakerPage) setSpeakerPage(speakerPaging.info.page);
  }, [speakerPaging.info.page, speakerPage]);

  // 选中的人不在当前页时（从别处切人、搜索后跳页），自动翻到他所在的页。
  useEffect(() => {
    if (!active) return;
    const index = visibleSpeakers.findIndex((item) => item.name === active);
    if (index < 0) return;
    const target = pageOfIndex(index, SPEAKER_PAGE_SIZE);
    setSpeakerPage((current) => (current === target ? current : target));
  }, [active, visibleSpeakers]);

  // 换人、换筛选条件、改每页条数：原话列表都回到第 1 页，否则会停在半截。
  useEffect(() => {
    setStatementPage(1);
  }, [active, range, keyword, conversationId, statementSize]);

  useEffect(() => {
    if (statementPaging.info.page !== statementPage) setStatementPage(statementPaging.info.page);
  }, [statementPaging.info.page, statementPage]);

  const changeSpeakerPage = (next: number) => {
    setSpeakerPage(next);
    if (speakerListRef.current) speakerListRef.current.scrollTop = 0;
  };

  const changeStatementPage = (next: number) => {
    setStatementPage(next);
    if (statementListRef.current) statementListRef.current.scrollTop = 0;
  };

  const copyAll = async () => {
    if (!active || statements.length === 0) return;
    const text = statementsToText(active, statements);
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制 ${active} 的 ${statements.length} 条发言`);
    } catch {
      onToast('复制失败：系统剪贴板不可用');
    }
  };

  if (records.length === 0 || speakers.length === 0) {
    return (
      <div className={`${glassCardClass} animate-fade-up p-10 text-center`}>
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
          <UserRound size={22} />
        </span>
        <p className="mt-3 text-sm font-semibold text-[#1F2937]">还没有可以按人查的发言</p>
        <p className="mt-1 text-xs leading-5 text-[#9CA3AF]">
          先去「工作台」导入聊天记录，或到「微信本机导出」抓一段对话；导入后这里会自动按发言人归类。
        </p>
      </div>
    );
  }

  return (
    <div className="animate-fade-up grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
      <aside className={`${glassCardClass} flex h-[calc(100vh-6.5rem)] min-h-[360px] flex-col overflow-hidden lg:h-[calc(100vh-7.5rem)]`}>
        <div className="border-b border-[#4F6BFF]/8 px-4 py-3">
          <div className="flex items-center gap-2">
            <UserRound size={15} className="text-[#4F6BFF]" />
            <p className="text-sm font-semibold text-[#1F2937]">说话人</p>
            <span className="ml-auto text-[11px] text-[#9CA3AF]">{speakers.length} 位</span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#9CA3AF]">
            共 {totalStatements} 条发言，按条数排序
          </p>
          <div className="relative mt-2">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              className={`${inputClass} pl-8 text-xs`}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setSpeakerPage(1);
              }}
              placeholder="搜名字"
              aria-label="搜索说话人"
            />
          </div>
        </div>

        <div ref={speakerListRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {visibleSpeakers.length === 0 && (
            <p className="px-2 py-3 text-xs text-[#9CA3AF]">没有匹配的名字。</p>
          )}
          {speakerPaging.items.map((item) => {
            const selected = item.name === active;
            return (
              <button
                key={item.name}
                type="button"
                onClick={() => {
                  setActive(item.name);
                  setConversationId('');
                }}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 text-left transition',
                  selected ? 'bg-[#4F6BFF]/10' : 'hover:bg-white/70'
                )}
              >
                <span
                  className={cn(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-semibold',
                    selected ? 'bg-[#4F6BFF] text-white' : 'bg-[#4F6BFF]/10 text-[#4F6BFF]'
                  )}
                >
                  {avatarOf(item.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-[#1F2937]">{item.name}</span>
                  <span className="block text-[11px] text-[#9CA3AF]">
                    {item.count} 条 · {item.conversations} 个会话
                  </span>
                </span>
                <span className="shrink-0 text-[10.5px] text-[#9CA3AF]">{item.lastLabel}</span>
              </button>
            );
          })}
        </div>
        <div className="px-2 pb-2">
          <Pagination
            total={speakerPaging.info.total}
            page={speakerPaging.info.page}
            pageCount={speakerPaging.info.pageCount}
            onPageChange={changeSpeakerPage}
            unit="位"
            compact
          />
        </div>
      </aside>

      <section className={`${glassCardClass} flex h-[calc(100vh-6.5rem)] min-h-[360px] flex-col overflow-hidden lg:h-[calc(100vh-7.5rem)]`}>
        <header className="flex flex-wrap items-center gap-2 border-b border-[#4F6BFF]/8 px-5 py-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-xs font-semibold text-white">
            {avatarOf(active ?? '')}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[#1F2937]">{active} 的发言</p>
            <p className="text-[11px] text-[#9CA3AF]">
              当前 {statements.length} 条{statements.length !== (speakers.find((item) => item.name === active)?.count ?? 0) ? '（已筛选）' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyAll()}
            disabled={statements.length === 0}
            title={`复制当前筛选下的全部 ${statements.length} 条（不只是本页）`}
            className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#4F6BFF]/20 bg-white px-2.5 py-1.5 text-xs font-medium text-[#4F6BFF] transition hover:border-[#4F6BFF]/45 hover:bg-[#4F6BFF]/5 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Copy size={13} /> 复制这些原话
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-[#4F6BFF]/8 px-5 py-2.5">
          <span className="inline-flex items-center gap-1 text-[11px] text-[#9CA3AF]">
            <CalendarRange size={12} /> 时间
          </span>
          <select
            className={selectClass}
            value={range}
            onChange={(event) => setRange(event.target.value as SpeakerRange)}
            aria-label="时间范围"
          >
            {SPEAKER_RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          <span className="inline-flex items-center gap-1 text-[11px] text-[#9CA3AF]">
            <MessagesSquare size={12} /> 会话
          </span>
          <select
            className={selectClass}
            value={conversationId}
            onChange={(event) => setConversationId(event.target.value)}
            aria-label="限定会话"
          >
            <option value="">全部会话</option>
            {conversationOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.title}（{option.count}）
              </option>
            ))}
          </select>

          <div className="relative min-w-[150px] flex-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              className={`${inputClass} pl-8 text-xs`}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="在这人的原话里搜关键词"
              aria-label="在原话里搜索"
            />
          </div>
          {(range !== 'all' || conversationId || keyword) && (
            <button
              type="button"
              onClick={() => {
                setRange('all');
                setConversationId('');
                setKeyword('');
              }}
              className="cursor-pointer rounded-lg px-2 py-1 text-[11px] text-[#6B7280] transition hover:bg-[#4F6BFF]/6 hover:text-[#4F6BFF]"
            >
              清空筛选
            </button>
          )}
        </div>

        <div ref={statementListRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {statements.length === 0 && (
            <p className="rounded-xl border border-dashed border-[#4F6BFF]/15 p-6 text-center text-xs leading-5 text-[#9CA3AF]">
              {keyword || conversationId || range !== 'all'
                ? '这个条件下没有找到发言。放宽时间范围或清空关键词再试。'
                : '这个人还没有可展示的原话。'}
            </p>
          )}

          {groups.map((group) => (
            <div key={group.date} className="mb-4 last:mb-0">
              <p className="sticky top-0 z-10 -mx-1 mb-2 bg-[#F7F8FC]/85 px-1 py-1 text-[11px] font-semibold text-[#9CA3AF] backdrop-blur">
                {group.date} · {group.items.length} 条
              </p>
              <div className="space-y-2">
                {group.items.map((item) => {
                  const isLong = item.text.length > 160;
                  const open = expanded[item.key] === true;
                  const text = redactText(item.text, redactEnabled);
                  return (
                    <article
                      key={item.key}
                      className="rounded-2xl border border-white/70 bg-white/75 px-4 py-2.5 transition hover:border-[#4F6BFF]/25"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9CA3AF]">
                        <span className="font-medium text-[#6B7280]">{item.clock || '时间未知'}</span>
                        <span className="rounded-full bg-[#4F6BFF]/8 px-2 py-0.5 text-[#4F6BFF]">
                          {item.conversationTitle}
                        </span>
                        {item.mediaCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[#0F766E]">
                            <ImageIcon size={11} /> {item.mediaCount}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => onLocate(item.conversationId, item.segmentId)}
                          className="ml-auto cursor-pointer rounded-lg px-1.5 py-0.5 text-[11px] text-[#4F6BFF] transition hover:bg-[#4F6BFF]/8"
                        >
                          在会话中查看 →
                        </button>
                      </div>
                      <p
                        className={cn(
                          'mt-1 whitespace-pre-wrap text-sm leading-6 text-[#4B5563]',
                          !open && isLong && 'line-clamp-3'
                        )}
                      >
                        {text}
                      </p>
                      {isLong && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpanded((current) => ({ ...current, [item.key]: !open }))
                          }
                          className="mt-1 inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-[#4F6BFF]"
                        >
                          <ChevronDown size={12} className={cn('transition-transform', open && 'rotate-180')} />
                          {open ? '收起' : '展开全文'}
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="border-t border-[#4F6BFF]/8 px-5 py-2.5">
          <Pagination
            total={statements.length}
            page={statementPaging.info.page}
            pageCount={statementPaging.info.pageCount}
            onPageChange={changeStatementPage}
            unit="条"
            pageSize={statementSize}
            pageSizeOptions={STATEMENT_PAGE_OPTIONS}
            onPageSizeChange={setStatementSize}
          />
        </div>
      </section>
    </div>
  );
}
