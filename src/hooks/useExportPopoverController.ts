import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import type { ExportStem } from '../lib/export-tracks';

export interface ExportParams {
  filename: string;
  /** Optional explicit Strudel code to export (used by chat cards so historical versions never read the current editor buffer). */
  code?: string;
  /** Exact millisecond range (0..totalMs for whole-piece Export v2). */
  startMs?: number;
  endMs?: number;
  /** Legacy cycle range, retained for backward-compatible callers and tests. */
  beginCycle?: number;
  endCycle?: number;
  sampleRate: number;
  format?: 'wav' | 'mp3' | 'm4a';
  /** The files to export; omitted for the whole piece in one. */
  stems?: ExportStem[];
  /** Optional active-track subset for mix export (e.g. solo/mute overrides). */
  activeTracks?: string[];
  signal?: AbortSignal;
}

export function useExportPopoverController(
  onExport: (params: ExportParams) => Promise<boolean>,
  onResetExportState: () => void,
) {
  const [exportOpen, updateExportOpen] = useState(false);
  const active = useRef<AbortController | null>(null);
  const setExportOpen = useCallback((value: SetStateAction<boolean>) => {
    // Closing the popover aborts any in-flight export cleanly.
    const open = typeof value === 'function' ? value(exportOpen) : value;
    if (!open) active.current?.abort();
    if (!active.current) onResetExportState();
    updateExportOpen(open);
  }, [exportOpen, onResetExportState]);

  const cancelExport = useCallback(() => {
    if (active.current) {
      active.current.abort();
    } else {
      onResetExportState();
    }
  }, [onResetExportState]);

  useEffect(() => () => {
    active.current?.abort();
  }, []);

  const handleExport = useCallback(async (params: ExportParams) => {
    if (active.current) return false;
    const controller = new AbortController();
    active.current = controller;
    try {
      const ok = await onExport({ ...params, signal: controller.signal });
      if (ok && !controller.signal.aborted) {
        // Keep the Export v2 popover open so the user sees the receipt/manifest
        // and can immediately export stems or another format without reopening.
        onResetExportState();
      }
      return ok && !controller.signal.aborted;
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, [onExport, onResetExportState]);

  return { exportOpen, setExportOpen, handleExport, cancelExport };
}
