// @vitest-environment happy-dom

import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import jsQR from 'jsqr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DISCORD_INVITE_URL } from '../../../lib/external-links';
import {
  createCommunityQrSvg,
  getDiscordInviteUrl,
  normalizeDiscordInviteUrl,
} from '../../../lib/community-invite';
import { setLanguagePreference } from '../../../lib/language-preferences';
import AccountModal from '../AccountModal';
import ApiKeyModal from '../ApiKeyModal';
import CommunityInviteCard from '../CommunityInviteCard';
import WelcomeModal from '../WelcomeModal';

vi.mock('../../../services/auth-service', () => ({
  resetPasswordForEmail: vi.fn(async () => undefined),
  signInWithGoogle: vi.fn(async () => undefined),
  signInWithPassword: vi.fn(async () => ({ id: 'user-1', email: 'listener@example.com' })),
  signOut: vi.fn(async () => undefined),
  signUpWithPassword: vi.fn(async () => undefined),
  updatePassword: vi.fn(async () => undefined),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const EXPECTED_DISCORD_URL = 'https://discord.gg/JyVK4anEV7';
const EXPECTED_DISCORD_TITLE = 'Join our music community on Discord';
const EXPECTED_DISCORD_ALT = 'Join our music community on Discord QR code';
const OVERRIDE_DISCORD_URL = 'https://discord.example.test/invite/custom';

/**
 * Rasterize the rendered `<svg>` QR path directly from the DOM and decode it
 * independently with jsQR, proving the rendered QR encodes the exact URL.
 */
function decodeRenderedQrSvg(svg: SVGSVGElement): string | null {
  const viewBox = svg.getAttribute('viewBox');
  const pathData = svg.querySelector('path')?.getAttribute('d') ?? '';
  if (!viewBox || !pathData) return null;

  const parts = viewBox.trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts[2] !== parts[3] || !Number.isInteger(parts[2])) return null;
  const modules = parts[2];
  const scale = 4;
  const size = modules * scale;
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);

  const segmentPattern = /M(\d+),(\d+)h(\d+)v1h-\d+z/g;
  for (const match of pathData.matchAll(segmentPattern)) {
    const startX = Number(match[1]);
    const row = Number(match[2]);
    const run = Number(match[3]);
    for (let dx = 0; dx < run; dx++) {
      for (let py = 0; py < scale; py++) {
        for (let px = 0; px < scale; px++) {
          const offset = ((row * scale + py) * size + (startX + dx) * scale + px) * 4;
          rgba[offset] = 0;
          rgba[offset + 1] = 0;
          rgba[offset + 2] = 0;
        }
      }
    }
  }

  return jsQR(rgba, size, size)?.data ?? null;
}

describe('community-invite helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the official Discord invite URL as the single default source of truth', () => {
    expect(DISCORD_INVITE_URL).toBe(EXPECTED_DISCORD_URL);
    expect(getDiscordInviteUrl()).toBe(EXPECTED_DISCORD_URL);
  });

  it('validates HTTPS invite URLs and rejects empty or unsafe inputs', () => {
    expect(normalizeDiscordInviteUrl('')).toBeNull();
    expect(normalizeDiscordInviteUrl('   ')).toBeNull();
    expect(normalizeDiscordInviteUrl(null)).toBeNull();
    expect(normalizeDiscordInviteUrl(undefined)).toBeNull();
    expect(normalizeDiscordInviteUrl('not-a-url')).toBeNull();
    expect(normalizeDiscordInviteUrl('http://discord.gg/JyVK4anEV7')).toBeNull();
    expect(normalizeDiscordInviteUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeDiscordInviteUrl('data:text/html,hi')).toBeNull();
    expect(normalizeDiscordInviteUrl(`  ${EXPECTED_DISCORD_URL}  `)).toBe(EXPECTED_DISCORD_URL);
  });

  it('supports optional VITE_DISCORD_INVITE_URL override and generates an offline QR model', () => {
    vi.stubEnv('VITE_DISCORD_INVITE_URL', OVERRIDE_DISCORD_URL);
    expect(getDiscordInviteUrl()).toBe(OVERRIDE_DISCORD_URL);
    expect(getDiscordInviteUrl('')).toBeNull();

    const qr = createCommunityQrSvg(EXPECTED_DISCORD_URL);
    expect(qr).not.toBeNull();
    expect(qr!.viewBoxSize).toBe(qr!.moduleCount + qr!.quietZone * 2);
    expect(qr!.pathData.length).toBeGreaterThan(0);
    expect(createCommunityQrSvg('')).toBeNull();
  });
});

describe('CommunityInviteCard', () => {
  const roots: Root[] = [];

  function mount(element: ReactElement) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    act(() => {
      root.render(element);
    });
    return container;
  }

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    setLanguagePreference('system');
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('preserves the WeChat QR code and Chinese copy verbatim in Chinese UI', () => {
    setLanguagePreference('zh');
    const container = mount(<CommunityInviteCard />);

    const card = container.firstElementChild;
    expect(card?.className).toContain('px-6');
    expect(card?.className).toContain('py-4');
    expect(card?.className).toContain('gap-4');

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.className).toContain('size-16');
    expect(img?.getAttribute('alt')).toBe('欢迎加入 oddeNova 音乐制作社群');
    expect(container.textContent).toContain('欢迎加入我们的音乐制作社群');
    expect(container.textContent).not.toContain(EXPECTED_DISCORD_TITLE);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  it.each(['card', 'inline'] as const)(
    'renders Join our music community on Discord with a clickable local QR encoding https://discord.gg/JyVK4anEV7 (%s variant)',
    (variant) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      setLanguagePreference('en');
      const container = mount(<CommunityInviteCard variant={variant} />);

      expect(container.textContent).toBe(EXPECTED_DISCORD_TITLE);
      expect(container.textContent).not.toContain('欢迎加入');
      expect(container.querySelector('img')).toBeNull();

      const link = container.querySelector('a');
      expect(link).toBeInstanceOf(HTMLAnchorElement);
      expect(link?.getAttribute('href')).toBe(EXPECTED_DISCORD_URL);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');

      if (variant === 'card') {
        expect(link?.className).toContain('px-6');
        expect(link?.className).toContain('py-4');
        expect(link?.className).toContain('gap-4');
        expect(link?.className).not.toContain('px-3');
        expect(link?.className).not.toContain('px-5');
        expect(link?.className).not.toContain('py-3.5');
      } else {
        expect(link?.className).toContain('gap-3');
        expect(link?.className).not.toContain('gap-2');
      }

      const labelEl = link?.querySelector('span, p');
      expect(labelEl?.className).toContain('text-sm');
      expect(labelEl?.className).toContain('leading-snug');
      expect(labelEl?.className).toContain('text-balance');
      expect(labelEl?.className).not.toContain('whitespace-nowrap');
      expect(labelEl?.className).not.toContain('truncate');
      if (variant === 'card') {
        expect(labelEl?.className).toContain('flex-1');
        expect(labelEl?.className).toContain('text-center');
      }

      const svg = link?.querySelector('svg[role="img"]');
      expect(svg).not.toBeNull();
      const svgClass = svg?.getAttribute('class') ?? '';
      expect(svgClass).toContain('size-16');
      expect(svgClass).not.toContain('size-11');
      expect(svgClass).not.toContain('size-12');
      expect(svg?.getAttribute('aria-label')).toBe(EXPECTED_DISCORD_ALT);
      const decoded = decodeRenderedQrSvg(svg as SVGSVGElement);
      expect(decoded).toBe(EXPECTED_DISCORD_URL);
      expect(decoded).toBe(link?.getAttribute('href'));
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('switches live between Chinese WeChat QR and English Discord QR without leftovers', () => {
    setLanguagePreference('zh');
    const container = mount(<CommunityInviteCard />);

    expect(container.querySelector('img')?.getAttribute('alt')).toBe('欢迎加入 oddeNova 音乐制作社群');
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();

    act(() => {
      setLanguagePreference('en');
    });

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(EXPECTED_DISCORD_TITLE);
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe(EXPECTED_DISCORD_URL);
    const svg = link?.querySelector('svg[role="img"]') as SVGSVGElement;
    expect(decodeRenderedQrSvg(svg)).toBe(EXPECTED_DISCORD_URL);

    act(() => {
      setLanguagePreference('zh');
    });

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('欢迎加入 oddeNova 音乐制作社群');
    expect(container.textContent).toBe('欢迎加入我们的音乐制作社群');
  });

  it('falls back to English Discord invite for non-Chinese system locales', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('ja-JP');
    setLanguagePreference('system');
    const container = mount(<CommunityInviteCard />);

    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe(EXPECTED_DISCORD_URL);
    expect(container.textContent).toBe(EXPECTED_DISCORD_TITLE);
    expect(container.querySelector('img')).toBeNull();
    const svg = link?.querySelector('svg[role="img"]') as SVGSVGElement;
    expect(decodeRenderedQrSvg(svg)).toBe(EXPECTED_DISCORD_URL);
  });

  it('omits the English card safely with no broken or unsafe links when invite URL is cleared or invalid', () => {
    setLanguagePreference('en');

    for (const candidate of ['', '   ', 'javascript:alert(1)', 'http://discord.gg/JyVK4anEV7', 'not-a-url']) {
      const container = mount(<CommunityInviteCard discordInviteUrl={candidate} />);
      expect(container.innerHTML).toBe('');
      expect(container.querySelector('a')).toBeNull();
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('svg')).toBeNull();
    }

    // Switching back to Chinese still shows the WeChat QR even if Discord URL is empty.
    const switchable = mount(<CommunityInviteCard discordInviteUrl="" />);
    expect(switchable.innerHTML).toBe('');
    act(() => {
      setLanguagePreference('zh');
    });
    expect(switchable.querySelector('img')?.getAttribute('alt')).toBe('欢迎加入 oddeNova 音乐制作社群');
  });

  it('renders the official Discord link and matching offline QR across WelcomeModal, AccountModal, and ApiKeyModal', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setLanguagePreference('en');

    const modals = [
      mount(<WelcomeModal configured onClose={vi.fn()} />),
      mount(<AccountModal user={null} configured onClose={vi.fn()} />),
      mount(<ApiKeyModal onClose={vi.fn()} />),
    ];

    for (const container of modals) {
      const discordLinks = [...container.querySelectorAll('a')].filter(
        (anchor) => anchor.getAttribute('href') === EXPECTED_DISCORD_URL,
      );
      expect(discordLinks).toHaveLength(1);
      const [link] = discordLinks;
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      expect(link.textContent).toContain(EXPECTED_DISCORD_TITLE);
      const svg = link.querySelector('svg[role="img"]') as SVGSVGElement;
      expect(decodeRenderedQrSvg(svg)).toBe(EXPECTED_DISCORD_URL);
      expect(container.querySelector('img')).toBeNull();
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Switching live to Chinese restores the WeChat QR across all three modals.
    act(() => {
      setLanguagePreference('zh');
    });
    for (const container of modals) {
      expect(container.querySelector(`a[href="${EXPECTED_DISCORD_URL}"]`)).toBeNull();
      expect(container.textContent).not.toContain(EXPECTED_DISCORD_TITLE);
      expect(container.querySelector('img')?.getAttribute('alt')).toBe('欢迎加入 oddeNova 音乐制作社群');
      expect(container.textContent).toContain('欢迎加入我们的音乐制作社群');
    }
  });
});
