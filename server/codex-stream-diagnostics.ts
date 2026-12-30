import { channel } from 'node:diagnostics_channel';
import {
  sanitizeServerStreamTelemetry,
  type ServerStreamTelemetry,
} from '../shared/codex-stream.js';

export const codexStreamChannel = channel('oddenova.codex.stream');

export function monotonicMs(startNs: bigint): number {
  const diffNs = process.hrtime.bigint() - startNs;
  return diffNs > 0n ? Number(diffNs) / 1e6 : 0;
}

export function publishServerStreamTelemetry(
  telemetry: ServerStreamTelemetry,
): ServerStreamTelemetry {
  const sanitized = sanitizeServerStreamTelemetry(telemetry);
  if (codexStreamChannel.hasSubscribers) {
    codexStreamChannel.publish(sanitized);
  }
  return sanitized;
}
