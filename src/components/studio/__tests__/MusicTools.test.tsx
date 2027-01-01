// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MusicTools, { type MusicControl } from '../MusicTools';
import { t } from '../../../lib/i18n';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let control: MusicControl;
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const input = () => document.querySelector<HTMLInputElement>('[data-tempo-edit] input')!;
const click = (selector: string) => act(() => button(selector).click());
const key = (key: string) => act(() => { input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
function render(dynamic = false) {
  act(() => root.render(<MusicTools key={control.epoch} control={control} dynamic={dynamic} />));
}
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const meter = { n: 4, d: 4 };
  control = { epoch: 1, meter, draft: false, apply: vi.fn(() => true), select: vi.fn(),
    music: { meter, bpm: 96, quarters: 4, cps: .4, identity: 'A', theme: true } };
  render();
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

it('edits in place, commits on enter or blur once, and cancels on escape', () => {
  click('[data-tempo]');
  key('ArrowUp');
  click('[aria-label="+1 BPM"]');
  expect(input().value).toBe('98');
  key('Enter');
  expect(control.apply).toHaveBeenCalledWith(98);
  click('[data-tempo]');
  key('ArrowDown');
  key('Escape');
  expect(control.apply).toHaveBeenCalledTimes(1);
  click('[data-tempo]');
  click('[aria-label="−1 BPM"]');
  act(() => input().blur());
  expect(control.apply).toHaveBeenLastCalledWith(95);
  expect(control.apply).toHaveBeenCalledTimes(2);
});
it('offers a reset to the mapped meter only for an active override', () => {
  control = { ...control, overridden: true, meter: { n: 7, d: 8 } };
  render();
  click('[data-meter]');
  click('[data-reset-meter]');
  expect(control.select).toHaveBeenCalledWith({ n: 4, d: 4 });
  expect(control.apply).not.toHaveBeenCalled();
});

it('changes only the grid and clears a pending input when the work changes', () => {
  click('[data-meter]');
  click('.music-fly button:nth-of-type(4)');
  expect(control.select).toHaveBeenCalledWith({ n: 6, d: 8 });
  click('[data-meter]');
  click('.music-fly button:nth-of-type(5)');
  click('.music-fly div button');
  expect(control.select).toHaveBeenLastCalledWith({ n: 5, d: 4 });
  click('[data-tempo]');
  key('ArrowUp');
  control = { ...control, epoch: 2 };
  render();
  expect(input()).toBeNull();
  expect(control.apply).not.toHaveBeenCalled();
});
it('retains shortcut focus when history changes the rate and rejects an obsolete input', () => {
  button('[data-tempo]').focus();
  control = { ...control, music: { ...control.music!, bpm: 120, cps: .5 } };
  render();
  expect(document.activeElement).toBe(button('[data-tempo]'));
  click('[data-tempo]');
  key('ArrowUp');
  control = { ...control, music: { ...control.music!, bpm: 96, cps: .4 } };
  render();
  key('Enter');
  expect(control.apply).not.toHaveBeenCalled();
});

it('distinguishes an unconfirmed, dynamic or draft tempo and an application failure', () => {
  control = { ...control, draft: true };
  render();
  expect(button('[data-tempo]').disabled).toBe(true);
  expect(button('[data-tempo]').title).toBe(t('trackTempoDraft'));
  render(true);
  expect(button('[data-tempo]').title).toBe(t('trackDynamic'));
  control = { ...control, draft: false, apply: () => false };
  render();
  click('[data-tempo]');
  key('ArrowDown');
  key('Enter');
  expect(button('[data-tempo]').textContent).toBe('96 BPM');
  expect(document.querySelector('[role=status]')?.textContent).toBe(t('trackTempoError'));
  control = { ...control, music: null, meter: undefined };
  render();
  expect(button('[data-tempo]').title).toBe(t('trackUnmapped'));
});
