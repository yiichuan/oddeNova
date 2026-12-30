import QRCode from 'qrcode';
import { DISCORD_INVITE_URL } from './external-links';

export interface CommunityQrSvgModel {
  viewBoxSize: number;
  moduleCount: number;
  quietZone: number;
  pathData: string;
}

/**
 * Accept only valid HTTPS invite URLs so empty, whitespace, relative, or
 * non-HTTPS strings can never produce a broken or unsafe link/QR code.
 */
export function normalizeDiscordInviteUrl(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Resolve the single source of truth for the English Discord invite URL.
 * Optional `VITE_DISCORD_INVITE_URL` overrides the static constant when set
 * (e.g. for local preview or tests); otherwise `DISCORD_INVITE_URL` in
 * `src/lib/external-links.ts` is the sole configuration point.
 */
export function getDiscordInviteUrl(override?: string | null): string | null {
  if (override !== undefined) return normalizeDiscordInviteUrl(override);
  const envUrl = typeof import.meta.env?.VITE_DISCORD_INVITE_URL === 'string'
    ? import.meta.env.VITE_DISCORD_INVITE_URL
    : '';
  return normalizeDiscordInviteUrl(envUrl.trim() ? envUrl : DISCORD_INVITE_URL);
}

/**
 * Encode a URL into a local, offline SVG QR path using the bundled `qrcode`
 * package — never calls any third-party QR image endpoint.
 */
export function createCommunityQrSvg(url: string, quietZone = 4): CommunityQrSvgModel | null {
  const normalized = normalizeDiscordInviteUrl(url);
  if (!normalized) return null;
  try {
    const modules = QRCode.create(normalized, { errorCorrectionLevel: 'M' }).modules;
    const moduleCount = modules.size;
    const viewBoxSize = moduleCount + quietZone * 2;
    const segments: string[] = [];

    for (let row = 0; row < moduleCount; row++) {
      let col = 0;
      while (col < moduleCount) {
        if (!modules.get(row, col)) {
          col += 1;
          continue;
        }
        const start = col;
        while (col < moduleCount && modules.get(row, col)) col += 1;
        const run = col - start;
        segments.push(`M${start + quietZone},${row + quietZone}h${run}v1h-${run}z`);
      }
    }

    return {
      viewBoxSize,
      moduleCount,
      quietZone,
      pathData: segments.join(''),
    };
  } catch {
    return null;
  }
}
