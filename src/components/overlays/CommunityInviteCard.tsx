import { useMemo } from 'react';
import { useLanguage } from '../../hooks/useLanguage';
import { createCommunityQrSvg, getDiscordInviteUrl } from '../../lib/community-invite';
import { getCommunityInviteText } from './apiKeyModalUtils';
import qrCode from '../../assets/oddeNova音乐制作社区二维码.png';

export interface CommunityInviteCardProps {
  /** Standalone window below a dialog (default), or inline strip inside ApiKeyModal. */
  variant?: 'card' | 'inline';
  /** Optional Discord invite URL override; defaults to the single source in external-links.ts. */
  discordInviteUrl?: string | null;
}

/**
 * A window of its own rather than a strip inside the one above: the invitation
 * is not part of signing in, and standing it apart is what says so. Sits as the
 * second child of a `flex-col gap-3` stack alongside the window it follows.
 *
 * In Chinese UI, keeps the existing WeChat group QR code unchanged.
 * In English UI (and non-Chinese fallback), switches to a clickable Discord
 * invite card whose href and locally generated SVG QR code share one source
 * URL, and omits the card safely when no real invite URL is configured yet.
 */
export default function CommunityInviteCard({
  variant = 'card',
  discordInviteUrl,
}: CommunityInviteCardProps = {}) {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const communityInvite = getCommunityInviteText(language);
  const resolvedDiscordUrl = isZh ? null : getDiscordInviteUrl(discordInviteUrl);
  const discordQr = useMemo(
    () => (resolvedDiscordUrl ? createCommunityQrSvg(resolvedDiscordUrl) : null),
    [resolvedDiscordUrl],
  );

  if (isZh) {
    if (variant === 'inline') {
      return (
        <div className="flex items-center gap-3 mt-5 pt-5 border-t border-border">
          <img src={qrCode} alt={communityInvite.alt} className="qr-plate w-16 h-16 rounded-lg p-1 shrink-0 object-contain" />
          <div>
            <p className="text-sm font-medium text-text-secondary">{communityInvite.title}</p>
          </div>
        </div>
      );
    }

    return (
      // Centred as a pair rather than pinned left: the line is far shorter than
      // the window is wide, and left-aligning it leaves all the slack stacked up
      // on one side.
      <div className="flex items-center justify-center gap-4 rounded-dialog border border-border bg-conversation-surface px-6 py-4 shadow-dialog-overlay">
        {/* The source is black on white and the white is baked into the pixels,
            so the way to grey it is to scale the whole tile down: `brightness`
            leaves black where it is and takes white to #B8B8B8. The code keeps
            its polarity, so it still scans. */}
        <img
          src={qrCode}
          alt={communityInvite.alt}
          className="qr-plate size-16 shrink-0 rounded-lg p-1 object-contain"
        />
        {/* Centred in what the code leaves rather than pushed up against it, so
            the slack sits on both sides of the line instead of all of it on the
            right. */}
        <p className="flex-1 text-center text-sm font-medium text-text-secondary">
          {communityInvite.title}
        </p>
      </div>
    );
  }

  if (!resolvedDiscordUrl || !discordQr) return null;

  const qrSizeClass = variant === 'inline'
    ? 'size-11 min-[390px]:size-12 min-[460px]:size-16'
    : 'size-12 min-[460px]:size-16';

  const qrMark = (
    <svg
      role="img"
      aria-label={communityInvite.alt}
      viewBox={`0 0 ${discordQr.viewBoxSize} ${discordQr.viewBoxSize}`}
      shapeRendering="crispEdges"
      className={`qr-plate block ${qrSizeClass} shrink-0 overflow-hidden rounded-lg`}
    >
      <rect width={discordQr.viewBoxSize} height={discordQr.viewBoxSize} fill="#FFFFFF" />
      <path d={discordQr.pathData} fill="#000000" />
    </svg>
  );

  if (variant === 'inline') {
    return (
      <div className="mt-5 pt-5 border-t border-border">
        <a
          href={resolvedDiscordUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex items-center gap-2 min-[390px]:gap-2.5 min-[460px]:gap-3 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {qrMark}
          <div className="min-w-0 flex-1">
            <p className="whitespace-nowrap text-[11px] min-[375px]:text-[11.5px] min-[390px]:text-xs min-[460px]:text-sm font-medium text-text-secondary transition-colors group-hover:text-text-primary">
              {communityInvite.title}
            </p>
          </div>
        </a>
      </div>
    );
  }

  return (
    <a
      href={resolvedDiscordUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex items-center justify-center gap-2.5 min-[460px]:gap-4 rounded-dialog border border-border bg-conversation-surface px-3 py-3.5 min-[460px]:px-5 min-[460px]:py-4 shadow-dialog-overlay transition-colors hover:border-accent/35 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {qrMark}
      <span className="min-w-0 flex-1 whitespace-nowrap text-center text-[11.5px] min-[375px]:text-xs min-[460px]:text-sm font-medium text-text-secondary transition-colors group-hover:text-text-primary">
        {communityInvite.title}
      </span>
    </a>
  );
}
