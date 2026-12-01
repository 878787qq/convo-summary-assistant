import { describe, expect, it } from 'vitest';
import { mergeEnvelopes, openEnvelope, sealEnvelope } from '@convo/sync';

describe('加密同步协议', () => {
  it('信封可加密并解密还原内容', async () => {
    const payload = { title: '客户续约', segments: 3 };
    const envelope = await sealEnvelope(payload, 'device-a', 'test-secret');
    const restored = await openEnvelope<typeof payload>(envelope, 'test-secret');

    expect(envelope.payloadType).toBe('capture');
    expect(envelope.ciphertext).not.toContain('客户续约');
    expect(restored).toEqual(payload);
  });

  it('合并信封时按 envelopeId 去重', () => {
    const a = {
      envelopeId: 'env_1',
      deviceId: 'd1',
      payloadType: 'capture' as const,
      ciphertext: 'x',
      signature: 's',
      createdAt: '2026-01-01T00:00:00Z',
      protocolVersion: 2
    };
    const b = { ...a, ciphertext: 'y', createdAt: '2026-01-02T00:00:00Z' };

    const merged = mergeEnvelopes([a], [b]);
    expect(merged).toHaveLength(1);
    expect(merged[0].ciphertext).toBe('y');
  });
});
