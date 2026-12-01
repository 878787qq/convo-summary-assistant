import type { ConversationRecord } from '@convo/shared';

export const RAG_INDEX_VERSION = 2;
export const EMBEDDING_MODEL_ID = 'bge-small-zh-v1.5';

export interface RagChunk {
  id: string;
  conversationId: string;
  segmentIds: string[];
  text: string;
  startedAt?: string;
  indexVersion: number;
  embeddingModelId: string;
}

export interface RagHit {
  chunk: RagChunk;
  score: number;
}

export interface RagIndex {
  chunks: RagChunk[];
  byToken: Map<string, Set<number>>;
  indexVersion: number;
  embeddingModelId: string;
}

const STOP_CHARS = new Set(
  [...'我你他她它的了和是在有吗呢吧把被给对从到与这那请问呀啊哦'].concat([
    '什', '么', '怎', '样', '哪', '些', '一', '下'
  ])
);

/** 去掉虚词后再切词：避免「我」「的」这类高频字把所有记录都判成相关。 */
export function tokenize(text: string): string[] {
  const stripped = text
    .toLowerCase()
    .split('')
    .map((char) => (STOP_CHARS.has(char) ? ' ' : char))
    .join('');
  const clean = stripped.replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ');
  const words = clean.split(/\s+/).filter((word) => word.length >= 2);
  const grams: string[] = [];
  words.forEach((word) => {
    grams.push(word);
    for (let i = 0; i < word.length - 1; i += 1) grams.push(word.slice(i, i + 2));
  });
  return grams;
}

export function chunkConversation(record: ConversationRecord, size = 3): RagChunk[] {
  const chunks: RagChunk[] = [];
  for (let i = 0; i < record.segments.length; i += size) {
    const group = record.segments.slice(i, i + size);
    chunks.push({
      id: `${record.id}_chunk_${Math.floor(i / size)}`,
      conversationId: record.id,
      segmentIds: group.map((segment) => segment.id),
      text: group.map((segment) => `${segment.speaker}：${segment.text}`).join(' '),
      startedAt: group[0]?.startedAt,
      indexVersion: RAG_INDEX_VERSION,
      embeddingModelId: EMBEDDING_MODEL_ID
    });
  }
  return chunks;
}

export function buildIndex(records: ConversationRecord[]): RagIndex {
  const chunks = records.flatMap((record) => chunkConversation(record));
  const byToken = new Map<string, Set<number>>();
  chunks.forEach((chunk, index) => {
    tokenize(chunk.text).forEach((token) => {
      const set = byToken.get(token) || new Set<number>();
      set.add(index);
      byToken.set(token, set);
    });
  });
  return {
    chunks,
    byToken,
    indexVersion: RAG_INDEX_VERSION,
    embeddingModelId: EMBEDDING_MODEL_ID
  };
}

export function searchIndex(index: RagIndex, query: string, limit = 5): RagHit[] {
  const queryTokens = tokenize(query);
  const scores = new Map<number, number>();
  queryTokens.forEach((token) => {
    const indexes = index.byToken.get(token);
    if (!indexes) return;
    indexes.forEach((idx) => scores.set(idx, (scores.get(idx) || 0) + 1));
  });
  return [...scores.entries()]
    .map(([idx, score]) => ({ chunk: index.chunks[idx], score: score / Math.max(1, queryTokens.length) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
