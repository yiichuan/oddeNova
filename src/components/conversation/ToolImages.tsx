import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { RouterProgress } from '../../agent/progress';
import { zh } from '../../lib/i18n';
import { useIsMobile } from '../../hooks/useIsMobile';

export type ToolImage = NonNullable<RouterProgress['images']>[number];

/** Pages drawn in the stack; the rest are reached by opening it. */
const STACK_LAYERS = 3;

// Images come from other sites: sending no referrer gets past most hotlink checks.
const remote = { referrerPolicy: 'no-referrer' as const, decoding: 'async' as const };

const thumbFrame = 'h-8 w-8 shrink-0 overflow-hidden rounded-[5px] border bg-white';
const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current';

/** One thumbnail: a click shows its image under the row, a second click puts it away. */
function Thumbnail({ image, index, selected, onSelect, onBroken, style }: {
  image: ToolImage;
  index: number;
  selected: boolean;
  onSelect: (index: number) => void;
  onBroken: (url: string) => void;
  style?: React.CSSProperties;
}) {
  return (
    <button type="button" onClick={() => onSelect(index)} style={style}
      aria-label={`${zh ? '查看图片' : 'View image'} ${image.title ?? index + 1}`} aria-pressed={selected}
      title={image.title}
      className={`relative cursor-zoom-in transition-transform duration-150 ease-out hover:z-10 hover:scale-110 focus-visible:scale-110 ${thumbFrame} ${focusRing} ${selected ? 'border-text-secondary' : 'border-border/70'}`}>
      <img src={image.url} alt="" loading="lazy" {...remote} onError={() => onBroken(image.url)}
        className="h-full w-full object-cover object-top" />
    </button>
  );
}

/**
 * The score images a step found or read, at the right end of its title row: one image as
 * its thumbnail, several as a stack that fans a little under the pointer and, clicked,
 * lays every thumbnail out under the row (see ToolThumbnailList).
 */
export function ToolThumbnails({ images, expanded, selected, onToggle, onSelect, onBroken }: {
  images: ToolImage[];
  expanded: boolean;
  selected: number | null;
  onToggle: () => void;
  onSelect: (index: number) => void;
  /** An image the site would not serve; the row leaves it out. */
  onBroken: (url: string) => void;
}) {
  if (images.length === 1) {
    return (
      <span data-router-tool-images className="ml-auto flex shrink-0 pl-2">
        <Thumbnail image={images[0]} index={0} selected={selected === 0} onSelect={onSelect} onBroken={onBroken} />
      </span>
    );
  }
  const layers = images.slice(0, STACK_LAYERS);
  // Each layer behind the first sits --spread further left and --tilt further round;
  // the stack's width leaves room for the fanned spread so the row never shifts.
  const fanned = '[--spread:7px] [--tilt:6deg]';
  return (
    <span data-router-tool-images className="ml-auto flex shrink-0 pl-2">
      <button type="button" data-router-tool-image-stack onClick={onToggle} aria-expanded={expanded}
        aria-label={expanded
          ? (zh ? '收起图片' : 'Collapse images')
          : (zh ? `展开全部 ${images.length} 张图片` : `Show all ${images.length} images`)}
        className={`group/stack relative h-8 shrink-0 cursor-pointer rounded-[5px] ${focusRing} ${expanded
          ? fanned
          : `[--spread:2.5px] [--tilt:3deg] hover:[--spread:7px] hover:[--tilt:6deg] focus-visible:[--spread:7px] focus-visible:[--tilt:6deg]`}`}
        style={{ width: 32 + 7 * (layers.length - 1) + 3 }}>
        {layers.map((image, layer) => (
          <span key={image.url} aria-hidden
            className={`absolute right-0 top-0 origin-bottom shadow-[0_1px_3px_rgba(0,0,0,0.18)] transition-transform duration-200 ease-out ${thumbFrame} border-border/70`}
            style={{
              zIndex: layers.length - layer,
              transform: `translateX(calc(var(--spread) * -${layer})) rotate(calc(var(--tilt) * -${layer}))`,
            }}>
            <img src={image.url} alt="" loading="lazy" {...remote} onError={() => onBroken(image.url)}
              className="h-full w-full object-cover object-top" />
          </span>
        ))}
        <span aria-hidden data-router-tool-image-count
          className="absolute -bottom-1 -right-1 z-10 min-w-4 rounded-full border border-border bg-conversation-surface px-1 text-center text-[10px] leading-[14px] tabular-nums text-text-secondary">
          {images.length}
        </span>
      </button>
    </span>
  );
}

/** Every thumbnail of an opened stack, laid out under the title row from the left. */
export function ToolThumbnailList({ images, selected, onSelect, onBroken }: {
  images: ToolImage[];
  selected: number | null;
  onSelect: (index: number) => void;
  onBroken: (url: string) => void;
}) {
  return (
    <div data-router-tool-image-list className="mt-1.5 flex flex-wrap gap-1">
      {images.map((image, index) => (
        <Thumbnail key={image.url} image={image} index={index} selected={selected === index}
          onSelect={onSelect} onBroken={onBroken}
          style={{ animation: `toolThumbIn 0.22s ease-out ${index * 30}ms backwards` }} />
      ))}
    </div>
  );
}

/** One image at the width of the text, under the row; a click opens it full screen. */
export function ToolImagePreview({ image, onOpen }: { image: ToolImage; onOpen: () => void }) {
  return (
    <button type="button" data-router-tool-image-preview onClick={onOpen}
      aria-label={`${zh ? '全屏查看' : 'View full screen'} ${image.title ?? ''}`.trim()} aria-haspopup="dialog"
      className="mt-2 block w-full cursor-zoom-in overflow-hidden rounded-md border border-border/70 bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">
      <img src={image.url} alt={image.title ?? ''} {...remote} className="block h-auto w-full" />
    </button>
  );
}

/** The images full screen, one at a time, with the arrows and keys to move between them. */
export function ToolImageViewer({ images, initialIndex, onClose }: {
  images: ToolImage[];
  initialIndex: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(initialIndex);
  const isMobile = useIsMobile();
  const image = images[index];
  useEffect(() => {
    const element = dialog.current;
    const previousOverflow = document.body.style.overflow;
    element?.showModal?.();
    element?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      element?.close?.();
      document.body.style.overflow = previousOverflow;
    };
  }, []);
  if (!image) return null;
  const move = (direction: number) => setIndex(current => (current + direction + images.length) % images.length);
  const controlClass = 'flex size-10 shrink-0 items-center justify-center rounded-full border border-black/10 bg-white/85 text-neutral-800 shadow-sm transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-700';
  const closeOnBackdrop = (event: React.MouseEvent) => { if (event.target === event.currentTarget) onClose(); };
  return createPortal(
    <dialog ref={dialog} tabIndex={-1} aria-label={zh ? '图片预览' : 'Image preview'} data-router-tool-image-viewer
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-neutral-800 outline-none backdrop:bg-white/25 backdrop:backdrop-blur-[3px]"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (images.length > 1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      <div className="flex h-full flex-col" onClick={closeOnBackdrop}>
        <header className="flex shrink-0 items-center justify-end gap-3 px-4 py-3 sm:px-6">
          {image.title && <span className="mr-auto min-w-0 truncate text-xs text-neutral-600">{image.title}</span>}
          {images.length > 1 && <span className="text-xs tabular-nums text-neutral-500" aria-live="polite">{index + 1} / {images.length}</span>}
          <button type="button" onClick={onClose} aria-label={zh ? '关闭预览' : 'Close preview'} className={controlClass}><X size={20} /></button>
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 px-3 pb-6 sm:gap-5 sm:px-6" onClick={closeOnBackdrop}>
          {images.length > 1 && !isMobile && <button type="button" onClick={() => move(-1)} aria-label={zh ? '上一张图片' : 'Previous image'} className={controlClass}><ChevronLeft size={22} /></button>}
          <div className="flex h-full min-w-0 flex-1 items-center justify-center" onClick={closeOnBackdrop}>
            <img key={image.url} src={image.url} alt={image.title ?? ''} {...remote}
              className="max-h-full max-w-full rounded-sm bg-white object-contain shadow-[0_12px_48px_rgba(0,0,0,0.18)]" />
          </div>
          {images.length > 1 && !isMobile && <button type="button" onClick={() => move(1)} aria-label={zh ? '下一张图片' : 'Next image'} className={controlClass}><ChevronRight size={22} /></button>}
        </div>
        {images.length > 1 && isMobile && (
          <div className="flex shrink-0 justify-center gap-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <button type="button" onClick={() => move(-1)} aria-label={zh ? '上一张图片' : 'Previous image'} className={controlClass}><ChevronLeft size={22} /></button>
            <button type="button" onClick={() => move(1)} aria-label={zh ? '下一张图片' : 'Next image'} className={controlClass}><ChevronRight size={22} /></button>
          </div>
        )}
      </div>
    </dialog>, document.body,
  );
}
