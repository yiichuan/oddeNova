import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { uploadShare, type UploadShareInput } from '../../services/share';
import { shareUrl } from '../../services/share-target';
import { paperangPrinter, PrinterConnectionError, PrinterProtocolError } from '../../services/printing/paperang-printer';
import { nextReceiptNumber, recordReceiptPrinted } from '../../services/printing/receipt-counter';
import { renderShareReceipt } from '../../services/printing/share-receipt';
import { trackShareCompleted, trackSharePrintFinished } from '../../lib/analytics';
import { t, zh } from '../../lib/i18n';
import { XIcon } from '../icons';

export interface ShareDialogProps {
  snapshot: UploadShareInput;
  onClose: () => void;
}
const buttonClass = 'rounded-lg border border-border px-3 py-2 text-xs transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text-primary disabled:cursor-not-allowed disabled:opacity-40';
// Event previews share creations through the production site.
const SHARE_ORIGIN = 'https://oddenova.com';

export default function ShareDialog({ snapshot, onClose }: ShareDialogProps) {
  const title = snapshot.title !== t('newSessionTitle') ? snapshot.title : t('sharedMusicCreation');
  const [cardTitle, setCardTitle] = useState(title);
  const receiptTitle = cardTitle.replace(/\s+/g, ' ').trim() || title;
  const [printOpen, setPrintOpen] = useState(false);
  const renderGeneration = useRef(0);
  const [receiptDetails] = useState(() => ({
    code: snapshot.code,
    title,
    createdAt: snapshot.messages.find(message => message.role === 'user')?.timestamp
      ?? snapshot.revisions?.[0]?.createdAt
      ?? Date.now(),
    locale: snapshot.locale,
    messages: snapshot.messages,
  }));
  const [url, setUrl] = useState('');
  const [uploading, setUploading] = useState(true);
  const [uploadError, setUploadError] = useState(false);
  // The preview carries the number the next print will use; each print moves it on.
  const [receiptNumber, setReceiptNumber] = useState(() => nextReceiptNumber());
  const [receipt, setReceipt] = useState<(Awaited<ReturnType<typeof renderShareReceipt>> & { number: number; title: string }) | null>(null);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [renderError, setRenderError] = useState(false);
  const receiptReady = !!receipt && !renderError && receipt.title === receiptTitle;
  const [notice, setNotice] = useState('');
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareBusy = useRef(false);
  const printBusy = useRef(false);
  const request = useRef<Promise<string> | null>(null);
  const retryBusy = useRef(false);
  const alive = useRef(true);
  const dialog = useRef<HTMLDivElement>(null);
  const state = useSyncExternalStore(paperangPrinter.subscribe, paperangPrinter.getSnapshot);
  const supported = paperangPrinter.supported();

  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      alive.current = false;
      if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let active = true;
    // Reuse the same upload during StrictMode effect replay.
    request.current ??= uploadShare(snapshot);
    void request.current.then(id => {
      if (active) setUrl(`${SHARE_ORIGIN}/s/${id}`);
    }).catch(() => { if (active) setUploadError(true); })
      .finally(() => { if (active) setUploading(false); });
    return () => { active = false; };
  }, [snapshot]);

  const renderReceipt = useCallback(async (number: number) => {
    const result = await renderShareReceipt(
      url,
      t('shareScanQrToListen'),
      { ...receiptDetails, title: receiptTitle, number },
    );
    return { ...result, number, title: receiptTitle };
  }, [url, receiptDetails, receiptTitle]);

  useEffect(() => {
    if (!url) return;
    let active = true;
    const generation = ++renderGeneration.current;
    void renderReceipt(receiptNumber).then(result => {
      if (active && generation === renderGeneration.current) setReceipt(result);
    }).catch(() => { if (active && generation === renderGeneration.current) setRenderError(true); });
    return () => { active = false; };
  }, [url, renderAttempt, receiptNumber, renderReceipt]);

  async function retryUpload() {
    if (retryBusy.current) return;
    retryBusy.current = true;
    setUploadError(false);
    setUploading(true);
    try {
      const id = await uploadShare(snapshot);
      if (alive.current) setUrl(`${SHARE_ORIGIN}/s/${id}`);
    } catch { if (alive.current) setUploadError(true); }
    finally {
      retryBusy.current = false;
      if (alive.current) setUploading(false);
    }
  }

  function saveImage() {
    if (!receipt || !receiptReady) return;
    const link = document.createElement('a');
    link.href = receipt.preview;
    link.download = 'oddeNova-card.png';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function share() {
    if (shareBusy.current || !url) return;
    shareBusy.current = true;
    setSharing(true);
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
    setCopied(false);
    setNotice('');
    try {
      const brandedTitle = zh ? `【oddeNova】${title}` : `[oddeNova] ${title}`;
      const result = await shareUrl(url, brandedTitle, true);
      if (result === 'cancelled') return;
      trackShareCompleted({ share_method: result === 'shared' ? 'native' : result === 'shown' ? 'prompt' : 'clipboard' });
      if (alive.current) {
        if (result === 'copied') {
          setCopied(true);
          copiedTimer.current = setTimeout(() => {
            copiedTimer.current = null;
            setCopied(false);
          }, 2000);
        } else {
          setNotice(result === 'shared' ? t('shared') : t('shareCopyPromptNotice'));
        }
      }
    } catch { if (alive.current) setNotice(t('shareFailedRetry')); }
    finally {
      shareBusy.current = false;
      if (alive.current) setSharing(false);
    }
  }

  async function connect() {
    setNotice('');
    try {
      await paperangPrinter.connect();
      if (alive.current && paperangPrinter.getProtocol() === 'unknown') setNotice(t('sharePrinterProtocolUnsupported'));
    }
    catch (error) {
      const stage = error instanceof PrinterConnectionError ? error.stage : 'connection';
      const cause = error instanceof PrinterConnectionError ? error.cause : error;
      const browserError = cause instanceof Error ? cause : undefined;
      console.warn('[share-print] printer connection failed', { stage, name: browserError?.name, message: browserError?.message, error });
      let noticeKey = 'sharePrinterConnectFailed';
      if (stage === 'connection' && browserError?.name === 'NetworkError' && browserError.message === 'Unsupported device.') {
        noticeKey = 'sharePrinterUnsupportedDevice';
      } else if (browserError?.name === 'NotFoundError' && stage === 'service') {
        noticeKey = 'sharePrinterServiceMissing';
      } else if (browserError?.name === 'NotFoundError' && stage === 'characteristic') {
        noticeKey = 'sharePrinterChannelMissing';
      } else if (browserError?.name === 'SecurityError' || browserError?.name === 'NotAllowedError') {
        noticeKey = 'sharePrinterPermissionDenied';
      }
      if (alive.current) setNotice(t(noticeKey));
    }
  }
  async function print() {
    if (printBusy.current || !receipt || !receiptReady || paperangPrinter.getSnapshot() !== 'connected') return;
    printBusy.current = true;
    setNotice('');
    try {
      // Another tab may have printed, or the day may have turned, since the preview was drawn.
      const generation = renderGeneration.current;
      const number = nextReceiptNumber();
      let job = receipt;
      if (job.number !== number) {
        try { job = await renderReceipt(number); } catch {
          if (alive.current) setRenderError(true);
          return;
        }
      }
      if (!alive.current || generation !== renderGeneration.current) return;
      await printReceipt(job);
    } finally { printBusy.current = false; }
  }
  async function printReceipt(job: NonNullable<typeof receipt>) {
    try {
      const result = await paperangPrinter.print(job.raster);
      recordReceiptPrinted(job.number);
      if (alive.current) setReceiptNumber(nextReceiptNumber());
      if (result === 'sent') trackSharePrintFinished({ outcome: 'sent' });
      if (result === 'unconfirmed') {
        console.warn('[share-print] printer did not confirm job', { reply: paperangPrinter.getLastDeviceReply() });
      }
      if (alive.current) setNotice(t(result === 'unconfirmed' ? 'sharePrinterUnconfirmed' : 'sharePrinterSent'));
    } catch (error) {
      if (error instanceof PrinterProtocolError) {
        if (alive.current) setNotice(t('sharePrinterProtocolUnsupported'));
        return;
      }
      console.warn('[share-print] print transmission interrupted', error);
      trackSharePrintFinished({ outcome: 'failed' });
      if (alive.current) setNotice(t('sharePrinterInterrupted'));
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--color-overlay-backdrop)] p-4 backdrop-blur-sm" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="share-dialog-title" tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-[400px] flex-col overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-[20px] border border-border bg-conversation-surface p-6 text-text-primary shadow-dialog-overlay"
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') { event.preventDefault(); onClose(); }
          if (event.key !== 'Tab') return;
          const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]') ?? []);
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first?.focus(); }
        }}>
        <div className="flex shrink-0 items-center justify-between gap-3">
          <h2 id="share-dialog-title" className="text-base font-medium">{t('shareDialogTitle')}</h2>
          <div className="flex items-center">
            <button type="button" aria-label={t('shareDialogClose')} className="-mr-2 grid size-9 shrink-0 place-items-center rounded-full text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text-primary" onClick={onClose}><XIcon size={18} /></button>
          </div>
        </div>
        {uploading ? <p role="status" className="my-6 text-sm">{t('sharing')}</p> : uploadError ? (
          <div className="my-6"><p role="alert">{t('shareFailedRetry')}</p><button className={buttonClass} onClick={() => void retryUpload()}>{t('shareRetryLink')}</button></div>
        ) : (
          <>
            <div className="mt-4 min-h-0 max-h-[50dvh] overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <figure>
                {receipt ? <div className="relative mx-auto w-48 max-w-full [container-type:inline-size]">
                    <img src={receipt.preview} width={384} alt={t('shareQrPreviewAlt')} className="block h-auto w-full bg-white" />
                    <input type="text" aria-label={t('shareReceiptTitleLabel')} value={cardTitle}
                      className="absolute left-[3.645833%] w-[92.708334%] truncate rounded border border-[#d1d1d6] bg-white px-1 py-[2.083333cqw] text-center font-semibold text-black outline-none focus:border-[#777] focus:text-clip focus:ring-1 focus:ring-[#777]"
                      style={{ top: `${receipt.titleField.top}%`, height: `${receipt.titleField.height}%`, fontFamily: '"PingFang SC", sans-serif', fontSize: '6.25cqw', lineHeight: '7.8125cqw' }}
                      onChange={event => { setCardTitle(event.target.value); setRenderError(false); }}
                      onBlur={event => { setCardTitle(receiptTitle); event.currentTarget.scrollLeft = 0; }}
                      onKeyDown={event => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); }
                      }} />
                  </div>
                  : !renderError && <div className="py-6 text-center">
                    <p role="status" className="text-sm text-text-secondary">{t('shareGeneratingPreview')}</p>
                  </div>}
                {renderError && <div className="py-6 text-center">
                    <p role="alert" className="text-sm text-text-secondary">{t('sharePreviewFailed')}</p>
                    <button className={`${buttonClass} mt-3`} onClick={() => { setRenderError(false); setRenderAttempt(value => value + 1); }}>{t('shareRetryPreview')}</button>
                  </div>}
                <figcaption className="mt-2 text-center text-xs text-text-muted">{t('shareReceiptCaption')}</figcaption>
              </figure>
            </div>
            <div className="mt-5 grid shrink-0 grid-cols-3 gap-2">
              <button className={`${buttonClass} min-w-0 border-transparent bg-text-primary font-medium text-bg-primary hover:bg-text-primary hover:opacity-80`} disabled={sharing} onClick={() => void share()}><span aria-live="polite">{sharing ? t('sharing') : copied ? t('shareCopiedCheck') : t('shareCopyLink')}</span></button>
              <button className={buttonClass} disabled={!receiptReady} onClick={saveImage}>{t('shareSaveImage')}</button>
              <button className={buttonClass} aria-expanded={printOpen} aria-controls="share-printer" onClick={() => setPrintOpen(value => !value)}>{t('sharePrintReceipt')}</button>
            </div>
            {printOpen && <div id="share-printer" className="mt-4 shrink-0 space-y-3 border-t border-border pt-4">
              <p role="status" className="text-xs text-text-muted [overflow-wrap:anywhere]">{paperangPrinter.getDeviceName() || t('sharePrinterGeneric')} · {state === 'disconnected' ? t('sharePrinterDisconnected') : state === 'connecting' ? t('sharePrinterConnecting') : state === 'printing' ? t('sharePrinterSending') : t('sharePrinterConnected')}</p>
              {!supported ? <p className="w-full text-xs leading-relaxed text-text-secondary">{t('sharePrinterUnsupported')}</p>
                : state === 'disconnected' || state === 'connecting' ? <>
                  <button className={`${buttonClass} w-full`} disabled={state === 'connecting'} onClick={() => void connect()}>{t('sharePrinterConnect')}</button>
                </> : <div className="grid grid-cols-2 gap-2">
                  <button className={buttonClass} disabled={!receiptReady || state === 'printing'} onClick={() => void print()}>{state === 'printing' ? t('sharePrinterSendingEllipsis') : t('sharePrintReceipt')}</button>
                  <button className={buttonClass} disabled={state === 'printing'} onClick={() => paperangPrinter.disconnect()}>{t('sharePrinterDisconnect')}</button>
                </div>}
            </div>}
          </>
        )}
        <p role="status" aria-live="polite" className={notice ? 'mt-3 shrink-0 break-words text-xs leading-relaxed text-text-secondary' : 'sr-only'}>{notice}</p>
      </div>
    </div>, document.body,
  );
}
