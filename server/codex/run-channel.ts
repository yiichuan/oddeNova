import { randomUUID } from 'node:crypto';
import type { Assistance, RunEvent, RunFrame, RunIds, RunReceipt, RunState } from '../../shared/codex-run';

export type RecordOfRun = {
  messageId: string;
  fingerprint: string;
  token?: string;
  confirmation?: string;
  state: RunState;
};

export function recordReceipt(record: RecordOfRun, token: string, value: RunReceipt) {
  const { accepted, receipt } = record.state;
  if (!accepted || record.token !== token || !value) throw Error('stale_receipt');
  const { status, revisionId, playback } = value;
  if (accepted.changed
    ? !['saved', 'not_applied', 'save_unknown'].includes(status)
    : status !== 'no_change') throw Error('invalid_status');
  if (status === 'saved' || status === 'save_unknown') {
    if (!revisionId || revisionId !== accepted.revisionId) throw Error('invalid_revision');
  } else if (revisionId !== undefined) throw Error('invalid_revision');
  if (status === 'saved'
    ? !['played', 'failed', 'not_attempted', 'unknown'].includes(playback)
    : playback !== 'not_attempted') throw Error('invalid_playback');
  if (receipt && !(receipt.status === 'save_unknown' && status === 'saved')
    && (receipt.status !== status || receipt.revisionId !== revisionId ||
      (receipt.playback !== playback && receipt.playback !== 'unknown'))) throw Error('conflicting_receipt');
  record.state.receipt = { status, revisionId, playback } as RunReceipt;
}

// Only this short-lived channel retains callbacks. The bounded status cache
// never keeps an editor snapshot, recording, access key or response stream.
export class RunChannel {
  readonly ids: RunIds;
  readonly signal: AbortSignal;
  readonly record: RecordOfRun;
  applyUntil = 0;
  claimed = false;
  private seq = 0;
  private readonly send: (frame: RunFrame) => void;
  private pending = new Map<string, (data: unknown, failed: boolean) => void>();
  private received?: () => void;

  constructor(ids: RunIds, signal: AbortSignal, record: RecordOfRun, send: (frame: RunFrame) => void) {
    this.ids = ids;
    this.signal = signal;
    this.record = record;
    this.send = send;
  }

  emit(event: RunEvent) {
    if (!this.signal.aborted) this.send({ ...this.ids, seq: ++this.seq, event });
  }

  assist<T>(request: Assistance): Promise<T> {
    const token = randomUUID();
    const deadline = AbortSignal.any([this.signal, AbortSignal.timeout(180_000)]);
    deadline.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const abort = () => finish(undefined, true);
      const finish = (data: unknown, failed: boolean) => {
        deadline.removeEventListener('abort', abort);
        this.pending.delete(token);
        if (failed) reject(Error('material_unavailable'));
        else resolve(data as T);
      };
      this.pending.set(token, finish);
      deadline.addEventListener('abort', abort, { once: true });
      this.emit({ type: 'assist', token, request });
    });
  }

  respond(token: string, data: unknown, failed: boolean) {
    const finish = this.pending.get(token);
    if (!finish) throw Error('stale_assistance');
    finish(data, failed);
  }

  notifyReceipt() { this.received?.(); }

  async waitForReceipt(ms: number) {
    // A claim may already be on its way to the browser when the main
    // stream closes. Keep the writer until a receipt or the original expiry.
    const timeout = AbortSignal.timeout(ms);
    const deadline = this.signal.aborted && this.claimed ? timeout : AbortSignal.any([this.signal, timeout]);
    if (!this.record.state.receipt && !deadline.aborted) {
      await new Promise<void>(resolve => {
        this.received = () => {
          deadline.removeEventListener('abort', resolveOnce);
          this.received = undefined;
          resolve();
        };
        const resolveOnce = this.received;
        deadline.addEventListener('abort', resolveOnce, { once: true });
      });
    }
    return this.record.state.receipt;
  }
}
