/**
 * 让 agent 能「删除与某人的聊天记录」。删除不可逆，因此分两步：
 * 1) 解析出目标（应用内会话 + 磁盘上的导出目录），核验目录里真有聊天记录，再返回确认选项；
 * 2) 用户点「确认删除」后，才真正把导出文件夹移入回收站 / 删除应用内会话。
 *
 * 两种目标要分开处理：
 * - record：应用内还有这条会话，按会话标题匹配，顺带找到它的导出目录；
 * - directory：应用内会话已经删过，但磁盘上的导出目录还在（本次新增的能力），
 *   只删文件、不再动会话。没有真正核验过目录内容时不会声称“找到了记录”。
 *
 * 绝不根据一句模糊的话直接删除；什么都没找到时只说明检查结果，不做任何删除。
 */
import type { ConversationRecord } from '@convo/shared';
import type { ExportDirectoryInspection } from './importBundle';

/** 目录最小信息：来自 list_export_directories，或测试里手写的同名对象。 */
export interface ExportDirectoryEntry {
  name: string;
  path: string;
  textFile?: string;
  mediaCount?: number;
  modified?: number;
}

// 微信客户端里常写作「删除与某人的微信聊天记录」；「再次/重新/帮我」这类前缀
// 以前没被识别，真实删除命令会漏给本地模型，答成“知识库中没有相关信息”。
const PREFIX = '(?:请|帮我|麻烦|帮忙|再帮我|再麻烦|再次|重新|又一次|再)*\\s*(?:你|您)?\\s*';
const RECORD_NOUN = '(?:微信|wechat|vx)?\\s*(?:聊天记录|对话记录|会话记录|聊天|会话|记录)';
const NAME = '[\\u4e00-\\u9fa5A-Za-z0-9_~·（）()\\s]{1,40}?';

const DELETE_RE = new RegExp(
  `^${PREFIX}(?:删除|移除|删掉|清除|清掉|干掉)\\s*(?:与|和|跟)?\\s*(${NAME})\\s*的\\s*${RECORD_NOUN}\\s*[吧。.!！]?\\s*[?？]?$`,
  'i'
);
// 另一种常见说法：“把与某人的微信聊天记录删了”。
const DELETE_LOOSE_RE = new RegExp(
  `^${PREFIX}(?:把|将)\\s*(?:与|和|跟)?\\s*(${NAME})\\s*的\\s*${RECORD_NOUN}\\s*(?:删掉|删除|删了|清掉|清了|清除|移除)\\s*[吧。.!！]?\\s*[?？]?$`,
  'i'
);
const CONFIRM_RE = new RegExp(
  `^确认删除\\s*([\\s\\S]{1,60}?)\\s*的?\\s*${RECORD_NOUN}?\\s*[?？]?$`,
  'i'
);
// 目录确认用独立句式，避免和会话确认混在一起；选项值由本文件生成。
const CONFIRM_DIRECTORY_RE = /^确认删除导出文件夹\s*(.{1,120}?)\s*[?？]?$/;
const CANCEL_RE = /^(?:取消|不删|算了|取消删除)/;

/**
 * 「删除该软件导出的所有聊天记录」这类全量命令：既没点名某个人，也不符合
 * 「删除与 X 的聊天记录」的单条句式，以前直接漏进本地检索，答成“知识库中没有相关信息”。
 * 全量删除不可逆，因此每一句都必须带「所有/全部/该软件/导出目录」这类明确范围词才认，
 * 且确认后按 会话 + 磁盘导出文件夹 一起清。
 */
const ALL_OBJECT =
  '(?:聊天记录|对话记录|会话记录|导出记录|导出内容|导出文件|导出文件夹|导出目录|记录|内容|数据|会话)';
const ALL_VERB = '删掉|删除|删了|清空|清掉|清除|移除|干掉';
const ALL_DELETE_RES = [
  // 删除该软件导出的所有聊天记录 / 删除本软件所有导出的聊天记录 / 删除你导出的所有记录
  new RegExp(
    `^${PREFIX}(?:${ALL_VERB})\\s*(?:把|将)?\\s*(?:该|这个|本|这款)?\\s*(?:软件|应用|程序|客户端|系统|你|您)\\s*(?:里|中|上)?\\s*(?:的)?\\s*(?:所有|全部|全)?\\s*(?:已)?\\s*(?:导出|生成|保存)的?\\s*(?:所有|全部|全)?\\s*${ALL_OBJECT}\\s*(?:都|全部|一律)?\\s*(?:${ALL_VERB})?\\s*[吧。.!！]?\\s*[?？]?$`,
    'i'
  ),
  // 删除所有导出的聊天记录 / 清空全部已导出的内容
  new RegExp(
    `^${PREFIX}(?:${ALL_VERB})\\s*(?:把|将)?\\s*(?:所有|全部|全)\\s*(?:已)?\\s*(?:导出|生成|保存)的?\\s*(?:所有|全部)?\\s*${ALL_OBJECT}\\s*(?:都|全部)?\\s*[吧。.!！]?\\s*[?？]?$`,
    'i'
  ),
  // 清空所有导出文件夹 / 删除本机导出目录 / 删除本机所有导出记录
  new RegExp(
    `^${PREFIX}(?:清空|清除|清掉|删除|移除|干掉)\\s*(?:(?:本机|本地|软件|应用)?\\s*(?:所有|全部|全)\\s*|(?:本机|本地|软件|应用)\\s*)\\s*(?:的)?\\s*(?:导出目录|导出文件夹|导出记录|导出内容|导出文件|导出数据)\\s*(?:都|全部)?\\s*[吧。.!！]?\\s*[?？]?$`,
    'i'
  ),
  // 清空导出目录 / 清除全部导出（省略“本机/所有”的口语说法）
  new RegExp(
    `^${PREFIX}(?:清空|清除|清掉)\\s*(?:所有|全部|全)?\\s*(?:的)?\\s*(?:导出目录|导出文件夹|导出记录|导出内容|导出文件|导出数据|导出)\\s*(?:都|全部)?\\s*[吧。.!！]?\\s*[?？]?$`,
    'i'
  ),
  // 删除所有聊天记录 / 清空本机全部记录（范围词必须显式出现）
  new RegExp(
    `^${PREFIX}(?:删除|清空|清除|清掉|移除|干掉)\\s*(?:本机|本地)?\\s*(?:所有|全部|全)\\s*(?:的)?\\s*(?:聊天记录|对话记录|会话记录|记录|内容|数据)\\s*(?:都|全部)?\\s*[吧。.!！]?\\s*[?？]?$`,
    'i'
  ),
  // 把导出的记录全删了 / 把本机导出的内容都清掉
  new RegExp(
    `^${PREFIX}(?:把|将)\\s*(?:本机|本地|所有|全部)?\\s*(?:已)?\\s*(?:导出|生成)的?\\s*${ALL_OBJECT}\\s*(?:都|全部|全)?\\s*(?:${ALL_VERB})\\s*(?:了|吧)?\\s*[。.!！]?\\s*[?？]?$`,
    'i'
  )
];
// 全量删除的确认句式；选项值由本文件生成，用户手动输入同样的句子也认。
const CONFIRM_ALL_RE =
  /^确认删除(?:该软件导出的)?(?:全部|所有)(?:导出)?(?:内容|聊天记录|对话记录|记录|导出记录|导出文件夹|导出目录|数据)?\s*[。.!！]?\s*[?？]?$/i;
// 单条句式里一旦出现这些范围词，说明指的不是某个人（例如「删除本软件所有导出的聊天记录」
// 会被单条规则误读成人名「本软件所有导出」），应退回全量确认而不是回「没有同名文件夹」。
const ALL_SCOPE_RE = /(所有|全部|全|导出|该软件|本软件|这个软件|本应用|应用|软件|本机|本地)/;

export interface DeleteRecordIntent {
  kind: 'ask' | 'confirm' | 'cancel';
  /** record：应用内还有会话；directory：只剩磁盘导出目录；all：全部导出内容。 */
  mode?: 'record' | 'directory' | 'all';
  recordId?: string;
  title?: string;
  /** 用户说的目标名（如「赵欣瑜」），用于在正文里统计出现次数。 */
  target?: string;
  /** 该会话对应的实际导出目录；只有存在时才允许把文件一起移入回收站。 */
  sourceDirectory?: string;
  /** 同名导出目录多于一个时列出来让用户选。 */
  directoryTargets?: ExportDirectoryEntry[];
  /** mode=all 时要一起清掉的导出目录（真实列表来自 list_export_directories）。 */
  paths?: string[];
  answer: string;
  clarificationOptions?: Array<{ label: string; value: string }>;
}

export interface DeleteRecordOptions {
  /** 本机真实存在的导出目录（list_export_directories 的结果）。 */
  directories?: ExportDirectoryEntry[];
  /** 目录内容核验结果，key 为 pathKey(path)。 */
  inspections?: Record<string, ExportDirectoryInspection>;
}

function normalize(value: string): string {
  return value.replace(/[\s（）()『』「」"'"]/g, '').toLowerCase();
}

/** 目录路径做 key 时统一大小写与分隔符，避免同一条路径核验不上。 */
export function pathKey(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/["']/g, '').toLowerCase();
}

/** 会话名宽松匹配：互相包含，容忍备注括号与群/聊后缀。 */
export function matchRecord(target: string, records: ConversationRecord[]): ConversationRecord | undefined {
  const a = normalize(target);
  if (!a) return undefined;
  return records.find((record) => {
    const title = normalize(record.title);
    const participants = record.participants.map(normalize).join('、');
    return title.includes(a) || a.includes(title) || participants.includes(a) ||
      title.replace(/群聊?$/, '').includes(a.replace(/群聊?$/, ''));
  });
}

/** 导出目录名里的时间戳：赵欣瑜_20261128_195611_1de77e。 */
function exportStamp(record: ConversationRecord): string | undefined {
  const match = record.sourceMeta?.rangeEnd?.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/
  );
  return match ? `${match[1]}${match[2]}${match[3]}_${match[4]}${match[5]}${match[6]}` : undefined;
}

/** 会话 → 可能的导出目录。同名会话导出多次时用时间戳对齐，避免删错。 */
function matchingDirectories(
  record: ConversationRecord,
  options?: DeleteRecordOptions
): ExportDirectoryEntry[] {
  const title = record.title.trim();
  const byTitle = (options?.directories ?? []).filter(
    (directory) => directory.name === title || directory.name.startsWith(`${title}_`)
  );
  const stamp = exportStamp(record);
  if (!stamp) return byTitle;
  const byStamp = byTitle.filter((directory) => directory.name.includes(`_${stamp}_`));
  return byStamp.length > 0 ? byStamp : byTitle;
}

/** 应用内没有这条会话时，直接按用户说的名字在磁盘目录里找。 */
function directoriesForTarget(
  target: string,
  options?: DeleteRecordOptions
): ExportDirectoryEntry[] {
  const a = normalize(target);
  if (!a) return [];
  return (options?.directories ?? []).filter((directory) => {
    const name = normalize(directory.name);
    return name === a || name.startsWith(a) || name.includes(a);
  });
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 用真实核验结果描述目录，而不是只凭目录名猜测。 */
function describeDirectory(
  directory: ExportDirectoryEntry,
  needle: string,
  options?: DeleteRecordOptions
): string {
  const inspection = options?.inspections?.[pathKey(directory.path)];
  if (!inspection) {
    // 只有目录列表的元数据时，也只能说“目录存在、有正文文件”。
    if (directory.textFile) {
      const media = directory.mediaCount ? `，media/ 附件 ${directory.mediaCount} 个` : '，没有附件';
      return `目录存在，正文文件 ${directory.textFile}${media}（未读取正文内容）。`;
    }
    // 只有目录列表的元数据时，只能确认目录存在，不能断言里面没有正文。
    return '目录存在（未读取正文内容）。';
  }
  if (!inspection.exists) {
    return '目录已经不存在（可能已被手动删除或移走）。';
  }
  if (!inspection.hasChatLog) {
    return '目录存在，但里面没有聊天记录.json / .txt，不算有效的导出目录。';
  }
  const mention = needle
    ? inspection.mentions > 0
      ? `，正文里「${needle}」出现 ${inspection.mentions} 次`
      : `，但正文里没有出现「${needle}」`
    : '';
  const media = inspection.mediaCount > 0 ? `，media/ 附件 ${inspection.mediaCount} 个` : '，没有附件';
  return `已读取 ${inspection.textFile}（${formatBytes(inspection.textBytes)}）${mention}${media}。`;
}

function resolveRecordDirectory(
  record: ConversationRecord,
  options?: DeleteRecordOptions
): { directory?: string; candidates: ExportDirectoryEntry[] } {
  const candidates = matchingDirectories(record, options);
  if (record.sourceDirectory) {
    const known = candidates.find(
      (entry) => pathKey(entry.path) === pathKey(record.sourceDirectory!)
    );
    return { directory: record.sourceDirectory, candidates: known ? [known] : candidates };
  }
  // 多个同名目录宁可不动文件，也不猜。
  return { directory: candidates.length === 1 ? candidates[0].path : undefined, candidates };
}

/** 供批量操作（清除本地数据）复用：会话 → 唯一导出目录；同名多份时返回 undefined，不猜。 */
export function resolveRecordDirectoryPath(
  record: ConversationRecord,
  directories: ExportDirectoryEntry[]
): { directory?: string; candidates: ExportDirectoryEntry[] } {
  return resolveRecordDirectory(record, { directories });
}

/** 应用内会话不存在、或会话没记录目录时的说明文案。 */
function directoryAsk(
  target: string,
  candidates: ExportDirectoryEntry[],
  checked: number,
  options?: DeleteRecordOptions
): DeleteRecordIntent {
  if (candidates.length === 0) {
    return {
      kind: 'ask',
      mode: 'directory',
      target,
      answer: [
        `应用内没有与「${target}」的会话，本机 ${checked} 个导出目录里也没有同名文件夹。`,
        '因此没有可删除的会话或导出文件。如果你确认导出过，请检查导出目录是否被移走或改过名。'
      ].join('\n')
    };
  }

  if (candidates.length > 1) {
    const lines = candidates.slice(0, 5).map(
      (directory, index) =>
        `${index + 1}. ${directory.name}\n   ${directory.path}\n   ${describeDirectory(directory, target, options)}`
    );
    return {
      kind: 'ask',
      mode: 'directory',
      target,
      directoryTargets: candidates,
      answer: [
        `应用内没有与「${target}」的会话，但本机有 ${candidates.length} 个同名导出目录：`,
        ...lines,
        '',
        '要删除哪一个？导出文件夹会移入系统回收站，可还原。'
      ].join('\n'),
      clarificationOptions: [
        ...candidates.slice(0, 3).map((directory) => ({
          label: `删除 ${directory.name}`,
          value: `确认删除导出文件夹 ${directory.name}`
        })),
        { label: '取消，不删除', value: '取消删除' }
      ]
    };
  }

  const directory = candidates[0];
  const inspection = options?.inspections?.[pathKey(directory.path)];
  // 目录在两次操作之间被手动删掉：直接说明，不给出“确认删除”的假选项。
  if (inspection && !inspection.exists) {
    return {
      kind: 'cancel',
      mode: 'directory',
      target,
      answer: `目录 ${directory.path} 现在已经不存在（可能已被手动删除或移走），没有可删除的磁盘文件。`
    };
  }
  // 目录里没有正文文件时不允许删：Rust 侧也会拒，这里先说明白。
  if (inspection && !inspection.hasChatLog) {
    return {
      kind: 'cancel',
      mode: 'directory',
      target,
      answer: `找到了目录 ${directory.path}，但里面没有聊天记录.json / .txt，看起来不是有效的导出目录，未删除任何内容。`
    };
  }
  return {
    kind: 'ask',
    mode: 'directory',
    target,
    title: target,
    sourceDirectory: directory.path,
    directoryTargets: [directory],
    answer: [
      `应用内已经没有与「${target}」的会话（可能之前删过），但磁盘上的导出文件夹还在：`,
      directory.path,
      describeDirectory(directory, target, options),
      '',
      '要把它移入系统回收站吗？回收站里的内容可以还原。'
    ].join('\n'),
    clarificationOptions: [
      { label: `确认删除「${directory.name}」导出文件夹`, value: `确认删除导出文件夹 ${directory.name}` },
      { label: '取消，不删除', value: '取消删除' }
    ]
  };
}

function confirmForTarget(
  target: string,
  records: ConversationRecord[],
  options?: DeleteRecordOptions
): DeleteRecordIntent {
  const record = matchRecord(target, records);
  if (record) {
    const { directory } = resolveRecordDirectory(record, options);
    return {
      kind: 'confirm',
      mode: 'record',
      recordId: record.id,
      title: record.title,
      target,
      ...(directory ? { sourceDirectory: directory } : {}),
      answer: ''
    };
  }
  const candidates = directoriesForTarget(target, options);
  if (candidates.length === 1) {
    return {
      kind: 'confirm',
      mode: 'directory',
      title: target,
      target,
      sourceDirectory: candidates[0].path,
      answer: ''
    };
  }
  return directoryAsk(target, candidates, (options?.directories ?? []).length, options);
}

/** 只认「从导出目录导入」的会话；手动粘贴、通话转写不算“软件导出的聊天记录”。 */
export function isExportedConversation(record: ConversationRecord): boolean {
  return Boolean(record.sourceDirectory) || record.sourceType === 'chat-import';
}

/** 全量删除的确认文案：先把范围、数量、目录名摊开，避免用户以为只删一条。 */
function askAllDelete(
  directories: ExportDirectoryEntry[],
  records: ConversationRecord[]
): DeleteRecordIntent {
  const imported = records.filter(isExportedConversation);
  if (directories.length === 0 && imported.length === 0) {
    return {
      kind: 'cancel',
      mode: 'all',
      answer: '本机没有导出文件夹，应用内也没有从导出目录导入的会话，没有可删除的内容。'
    };
  }
  const listed = directories.slice(0, 6).map((directory) => {
    const media = directory.mediaCount ? `，附件 ${directory.mediaCount} 个` : '';
    return `· ${directory.name}（${directory.textFile || '无正文文件'}${media}）`;
  });
  if (directories.length > 6) listed.push(`· 另有 ${directories.length - 6} 个目录…`);
  const manual = records.length - imported.length;
  return {
    kind: 'ask',
    mode: 'all',
    title: '全部导出内容',
    target: '全部导出内容',
    paths: directories.map((directory) => directory.path),
    answer: [
      '这次会删除「该软件导出的所有聊天记录」：',
      `· 应用内 ${imported.length} 条从导出目录导入的会话（含摘要与本机媒体）`,
      `· 磁盘上 ${directories.length} 个导出文件夹（移入系统回收站，可还原）`,
      ...(listed.length > 0 ? ['', ...listed] : []),
      '',
      manual > 0
        ? `手动粘贴与通话转写的 ${manual} 条会话不属于导出内容，不会被删除。`
        : '应用内没有手动粘贴或通话转写的会话。',
      '范围很大，确认后立即执行。'
    ].join('\n'),
    clarificationOptions: [
      { label: '确认删除全部导出内容', value: '确认删除全部导出内容' },
      { label: '取消，不删除', value: '取消删除' }
    ]
  };
}

/** 只判断句式，不碰磁盘：普通问答不应该触发导出目录扫描。 */
export function looksLikeDeleteCommand(question: string): boolean {
  const trimmed = question.trim();
  return (
    CANCEL_RE.test(trimmed) ||
    CONFIRM_ALL_RE.test(trimmed) ||
    CONFIRM_DIRECTORY_RE.test(trimmed) ||
    CONFIRM_RE.test(trimmed) ||
    DELETE_RE.test(trimmed) ||
    DELETE_LOOSE_RE.test(trimmed) ||
    ALL_DELETE_RES.some((pattern) => pattern.test(trimmed))
  );
}

/** 解析删除命令 / 确认 / 取消；非删除相关返回 null。 */
export function parseDeleteRecordIntent(
  question: string,
  records: ConversationRecord[],
  options?: DeleteRecordOptions
): DeleteRecordIntent | null {
  const trimmed = question.trim();

  if (CANCEL_RE.test(trimmed)) {
    return { kind: 'cancel', answer: '已取消，没有删除任何聊天记录。' };
  }

  // 全量删除先于单条删除判断：否则「删除所有导出的聊天记录」会被当成人名。
  if (CONFIRM_ALL_RE.test(trimmed)) {
    return {
      kind: 'confirm',
      mode: 'all',
      title: '全部导出内容',
      target: '全部导出内容',
      paths: (options?.directories ?? []).map((directory) => directory.path),
      answer: ''
    };
  }

  const directoryConfirm = trimmed.match(CONFIRM_DIRECTORY_RE);
  if (directoryConfirm) {
    const name = directoryConfirm[1].trim();
    const target = (options?.directories ?? []).find(
      (entry) => entry.name === name || normalize(entry.name) === normalize(name)
    );
    if (!target) {
      return { kind: 'cancel', answer: `没有找到名为「${name}」的导出目录，未删除任何内容。` };
    }
    return {
      kind: 'confirm',
      mode: 'directory',
      title: target.name,
      target: name,
      sourceDirectory: target.path,
      answer: ''
    };
  }

  const confirm = trimmed.match(CONFIRM_RE);
  if (confirm) {
    const target = confirm[1].trim();
    const intent = confirmForTarget(target, records, options);
    if (intent.kind !== 'confirm') {
      return {
        ...intent,
        answer: intent.answer || `没有找到与「${target}」匹配的会话或导出目录，未删除任何内容。`
      };
    }
    return intent;
  }

  if (ALL_DELETE_RES.some((pattern) => pattern.test(trimmed))) {
    return askAllDelete(options?.directories ?? [], records);
  }

  const match = trimmed.match(DELETE_RE) ?? trimmed.match(DELETE_LOOSE_RE);
  if (!match) return null;
  const target = match[1].trim();

  const record = matchRecord(target, records);
  if (!record) {
    const candidates = directoriesForTarget(target, options);
    // 没有同名会话、也没有同名目录，而目标里全是“所有/导出/本软件”这类范围词：
    // 这是全量删除没被前面的句式接住，不能再答成“没有同名文件夹”。
    if (candidates.length === 0 && ALL_SCOPE_RE.test(target)) {
      return askAllDelete(options?.directories ?? [], records);
    }
    return directoryAsk(target, candidates, (options?.directories ?? []).length, options);
  }

  const { directory, candidates } = resolveRecordDirectory(record, options);
  const note = (() => {
    if (directory) {
      const inspection = options?.inspections?.[pathKey(directory)];
      if (inspection && !inspection.exists) {
        return '该会话记录的导出文件夹已经不存在，本次只删除应用内会话。';
      }
      return [
        '同时会把实际导出文件夹移入系统回收站（可从回收站还原）：',
        directory,
        describeDirectory(candidates.find((entry) => pathKey(entry.path) === pathKey(directory)) ?? { name: record.title, path: directory }, target, options)
      ].join('\n');
    }
    if (candidates.length > 1) {
      return `检测到 ${candidates.length} 个同名导出目录，为避免删错，本次只删除应用内会话，不会动磁盘文件。`;
    }
    return '该会话没有记录导出目录（可能是旧版导入），本次只删除应用内会话与本机媒体，不会动磁盘文件。';
  })();

  return {
    kind: 'ask',
    mode: 'record',
    recordId: record.id,
    title: record.title,
    target,
    ...(directory ? { sourceDirectory: directory } : {}),
    answer: [
      `应用内与「${record.title}」的会话、摘要和本机媒体删除后不可恢复。`,
      note,
      '',
      '你确定要删除吗？'
    ].join('\n'),
    clarificationOptions: [
      {
        label: directory
          ? `确认删除「${record.title}」（含导出文件）`
          : `确认删除「${record.title}」（仅会话）`,
        value: `确认删除 ${record.title} 的聊天记录`
      },
      { label: '取消，不删除', value: '取消删除' }
    ]
  };
}
