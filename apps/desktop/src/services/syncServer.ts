import type { ConversationRecord, SyncEnvelope } from '@convo/shared';
import { sealEnvelope } from '@convo/sync';

const SYNC_KEY = 'convo-sync-envelopes-v1';
let memoryEnvelopes: SyncEnvelope[] = [];

function storageAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean(window.localStorage);
}

export function listEnvelopes(): SyncEnvelope[] {
  if (!storageAvailable()) return memoryEnvelopes;
  const raw = window.localStorage.getItem(SYNC_KEY);
  if (!raw) return [];
  return JSON.parse(raw) as SyncEnvelope[];
}

export function pushEnvelope(envelope: SyncEnvelope): SyncEnvelope {
  const next = [...listEnvelopes(), envelope];
  memoryEnvelopes = next;
  if (storageAvailable()) window.localStorage.setItem(SYNC_KEY, JSON.stringify(next));
  return envelope;
}

export function clearEnvelopes(): void {
  memoryEnvelopes = [];
  if (storageAvailable()) window.localStorage.removeItem(SYNC_KEY);
}

export async function syncRecord(
  record: ConversationRecord,
  deviceId: string,
  secret: string
): Promise<SyncEnvelope> {
  const envelope = await sealEnvelope(record, deviceId, secret, 'capture');
  return pushEnvelope(envelope);
}
