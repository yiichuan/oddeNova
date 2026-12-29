// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import OddeNovaBridgeNotice from '../OddeNovaBridgeNotice';
import type { BridgeNoticeReason, OddeNovaBridgeStatus } from '../../../hooks/useOddeNovaBridge';
import { setLanguagePreference } from '../../../lib/language-preferences';
import { t } from '../../../lib/i18n';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function renderNotice(status: OddeNovaBridgeStatus) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<OddeNovaBridgeNotice status={status} />);
  });
  return { container, root };
}

describe('OddeNovaBridgeNotice', () => {
  const roots: Root[] = [];

  afterEach(() => {
    setLanguagePreference('system');
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
  });

  it.each(['created', 'updated', 'unchanged'] as const)('renders nothing for a persistent %s application', (outcome) => {
    const rendered = renderNotice({ status: 'applied', revision: 2, outcome, persistent: true });
    roots.push(rendered.root);

    expect(rendered.container.textContent).toBe('');
  });

  it('keeps the persistent branched notice with a status role in zh and en', () => {
    setLanguagePreference('zh');
    const zhRendered = renderNotice({ status: 'applied', revision: 3, outcome: 'branched', persistent: true });
    roots.push(zhRendered.root);
    expect(zhRendered.container.textContent).toBe(t('bridgeBranched', 'zh'));
    expect(zhRendered.container.querySelector('[role="status"]')).not.toBeNull();

    setLanguagePreference('en');
    const enRendered = renderNotice({ status: 'applied', revision: 3, outcome: 'branched', persistent: true });
    roots.push(enRendered.root);
    expect(enRendered.container.textContent).toBe(t('bridgeBranched', 'en'));
    expect(enRendered.container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('warns about in-memory-only updates without exposing revision details', () => {
    setLanguagePreference('zh');
    const rendered = renderNotice({ status: 'applied', revision: 2, outcome: 'updated', persistent: false });
    roots.push(rendered.root);

    expect(rendered.container.textContent).toBe(t('bridgeMemoryOnly', 'zh'));
    expect(rendered.container.textContent).not.toContain('第 2 版');
    expect(rendered.container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('combines the branched outcome with the in-memory risk', () => {
    setLanguagePreference('en');
    const rendered = renderNotice({ status: 'applied', revision: 4, outcome: 'branched', persistent: false });
    roots.push(rendered.root);

    expect(rendered.container.textContent).toBe(t('bridgeBranchedMemory', 'en'));
  });

  it('keeps showing queued revisions in the active UI language', () => {
    setLanguagePreference('zh');
    const rendered = renderNotice({ status: 'queued', revision: 5 });
    roots.push(rendered.root);

    expect(rendered.container.textContent).toBe(t('bridgeQueued', 'zh'));
  });

  it('renders bilingual alerts for every BridgeNoticeReason without leaking internal jargon', () => {
    const reasons: BridgeNoticeReason[] = [
      'session_deleted',
      'credentials_expired',
      'reconnecting',
      'queue_retrying',
      'recovery_required',
      'ambiguous_session',
      'browser_lock_unsupported',
      'connection_failed',
    ];
    const forbidden = /\bskill\b|\bhelper\b|\bbridge\b|\bcheckpoint\b|\boutbox\b|previousBindingId/i;

    for (const lang of ['zh', 'en'] as const) {
      setLanguagePreference(lang);
      const statuses: OddeNovaBridgeStatus[] = [
        { status: 'occupied' },
        { status: 'owner-changed' },
        { status: 'disconnected' },
        ...reasons.map((reason): OddeNovaBridgeStatus => ({ status: 'error', reason })),
        ...reasons.map((reason): OddeNovaBridgeStatus => ({ status: 'recovery-required', reason })),
      ];
      for (const status of statuses) {
        const rendered = renderNotice(status);
        roots.push(rendered.root);
        const text = rendered.container.textContent ?? '';
        expect(text.length).toBeGreaterThan(0);
        expect(rendered.container.querySelector('[role="alert"]')).not.toBeNull();
        expect(text).not.toMatch(forbidden);
      }
    }
  });
});
