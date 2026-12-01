import { SYNC_PROTOCOL_VERSION, createId, nowIso, simpleHash, type SyncEnvelope } from '@convo/shared';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function asArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
}

function normalizeSecret(secret: string): Uint8Array {
  const padded = secret.padEnd(32, '0').slice(0, 32);
  return encoder.encode(padded);
}

async function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', asArrayBuffer(normalizeSecret(secret)), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt'
  ]);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function sealEnvelope<T>(
  payload: T,
  deviceId: string,
  secret: string,
  payloadType: SyncEnvelope['payloadType'] = 'capture'
): Promise<SyncEnvelope> {
  const key = await importKey(secret);
  const ivBuffer = asArrayBuffer(crypto.getRandomValues(new Uint8Array(12)));
  const dataBuffer = asArrayBuffer(encoder.encode(JSON.stringify(payload)));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBuffer }, key, dataBuffer);
  const packed = new Uint8Array(ivBuffer.byteLength + encrypted.byteLength);
  packed.set(new Uint8Array(ivBuffer), 0);
  packed.set(new Uint8Array(encrypted), ivBuffer.byteLength);
  const ciphertext = bytesToBase64(packed);
  return {
    envelopeId: createId('env'),
    deviceId,
    payloadType,
    ciphertext,
    createdAt: nowIso(),
    signature: simpleHash(`${ciphertext}:${deviceId}`),
    protocolVersion: SYNC_PROTOCOL_VERSION
  };
}

export async function openEnvelope<T>(envelope: SyncEnvelope, secret: string): Promise<T> {
  const expected = simpleHash(`${envelope.ciphertext}:${envelope.deviceId}`);
  if (expected !== envelope.signature) {
    console.error('同步信封签名校验失败');
    throw new Error('签名校验失败');
  }
  if (envelope.protocolVersion > SYNC_PROTOCOL_VERSION) {
    console.error('同步信封协议版本过新');
    throw new Error('协议版本不兼容，请升级应用');
  }
  const key = await importKey(secret);
  const packed = base64ToBytes(envelope.ciphertext);
  const ivBuffer = asArrayBuffer(packed.subarray(0, 12));
  const encryptedBuffer = asArrayBuffer(packed.subarray(12));
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBuffer }, key, encryptedBuffer);
  return JSON.parse(decoder.decode(decrypted)) as T;
}

export function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function mergeEnvelopes<T extends SyncEnvelope>(current: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  [...current, ...incoming].forEach((item) => {
    const existing = map.get(item.envelopeId);
    if (!existing || item.createdAt > existing.createdAt) map.set(item.envelopeId, item);
  });
  return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
