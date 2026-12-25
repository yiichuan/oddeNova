// @vitest-environment happy-dom

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

function captureDownload() {
  const blobs: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob as Blob);
    return 'blob:agent-trace';
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return async () => {
    const latest = blobs.at(-1);
    if (!latest) throw new Error('No trace was downloaded');
    return JSON.parse(await latest.text());
  };
}

describe('local Agent trace export', () => {
  it('persists every current-session turn across reload, separates owners, and strips credentials and media', async () => {
    const getReport = captureDownload();
    const { beginLocalAgentTrace, exportLocalAgentTrace } = await import('../local-agent-trace');
    const first = beginLocalAgentTrace('owner-a', 'session-a', 'configured-key');
    first.trace({
      from: 'router',
      to: 'model',
      label: 'request',
      data: { content: 'Lower the kick. configured-key', headers: { authorization: 'private-header' }, image_url: 'private-image-url' },
    });
    first.finish();
    const second = beginLocalAgentTrace('owner-a', 'session-a', '');
    second.trace({ from: 'session', label: 'scope rejection', failed: true, data: { baseline: 's("bd")', candidate: 's("hh")' } });
    const otherAccount = beginLocalAgentTrace('owner-b', 'session-a', '');
    otherAccount.trace({ from: 'client', label: 'another account' });
    otherAccount.finish();
    const otherSession = beginLocalAgentTrace('owner-a', 'session-b', '');
    otherSession.trace({ from: 'client', label: 'another session' });
    otherSession.finish();

    expect(await exportLocalAgentTrace('owner-a', 'session-a', () => false)).toBe(false);
    expect(await exportLocalAgentTrace('owner-a', 'session-a', () => true)).toBe(true);
    expect((await getReport()).active).toBe(true);
    expect((await getReport()).turns).toContainEqual(expect.objectContaining({ finishedAt: null }));
    second.finish();
    expect(await exportLocalAgentTrace('owner-a', 'session-a', () => true)).toBe(true);

    vi.resetModules();
    const reloaded = await import('../local-agent-trace');
    expect(await reloaded.exportLocalAgentTrace('owner-a', 'session-a', () => true)).toBe(true);
    const report = await getReport();
    expect(report.active).toBeUndefined();
    expect(report.turns).toHaveLength(2);
    expect((await reloaded.readLocalAgentTrace('owner-a', 'session-a', () => true))?.turns).toEqual(report.turns);
    for (const turn of report.turns) expect(turn.finishedAt).toEqual(expect.any(Number));
    expect(JSON.stringify(report)).toContain('Lower the kick. [redacted]');
    expect(JSON.stringify(report)).toContain('scope rejection');
    expect(JSON.stringify(report)).not.toMatch(/configured-key|private-header|private-image-url|another account|another session/);
  });

  it('expires turns at seven days and reports the deletion with the surviving coverage', async () => {
    const getReport = captureDownload();
    const { beginLocalAgentTrace, exportLocalAgentTrace } = await import('../local-agent-trace');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const expired = beginLocalAgentTrace('owner', 'retention-test', '');
    expired.trace({ from: 'client', label: 'expired' });
    expired.finish();
    expect(await exportLocalAgentTrace('owner', 'retention-test', () => true)).toBe(true);
    clock.mockReturnValue(now + 7 * 24 * 60 * 60 * 1000);
    const fresh = beginLocalAgentTrace('owner', 'retention-test', '');
    fresh.trace({ from: 'client', label: 'fresh' });
    fresh.finish();
    expect(await exportLocalAgentTrace('owner', 'retention-test', () => true)).toBe(true);
    const report = await getReport();
    expect(report.recordedFrom).toBe(Date.now());
    expect(report.lastRecordsRemovedAt).toBe(Date.now());
    expect(report.turns).toHaveLength(1);
    expect(report.turns[0].events[0].label).toBe('fresh');
  });
});
