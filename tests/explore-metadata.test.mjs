// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { resolveConfig } from 'vite';
import { applyExploreMetadata, syncWorkspaceMetadata } from '../src/lib/explore-navigation';

const shell = readFileSync('index.html', 'utf8');
const plugin = (await resolveConfig({}, 'serve')).plugins.find(p => p.name === 'explore-entry');

function checkHead(title, description, path) {
  expect(document.title).toBe(title);
  for (const selector of ['[property="og:title"]', '[name="twitter:title"]']) {
    expect(document.head.querySelector(selector).content).toBe(title);
  }
  for (const selector of ['[name="description"]', '[property="og:description"]', '[name="twitter:description"]']) {
    expect(document.head.querySelector(selector).content).toBe(description);
  }
  expect(document.head.querySelector('[rel="canonical"]').href).toBe('https://www.oddenova.com' + path);
  expect(document.head.querySelector('[property="og:url"]').content).toBe('https://www.oddenova.com' + path);
}

describe('Explore HTML', () => {
  it.each(['/explore', '/explore/?demo=true', 'build'])('renders and restores metadata for %s', path => {
    let html;
    if (path === 'build') {
      const emitFile = vi.fn();
      plugin.generateBundle.call({ emitFile }, {}, { 'index.html': { type: 'asset', source: shell } });
      expect(emitFile.mock.calls[0][0].fileName).toBe('explore.html');
      html = emitFile.mock.calls[0][0].source;
    } else {
      html = plugin.transformIndexHtml(shell, { server: {}, originalUrl: path, path: '/index.html' });
    }
    document.head.innerHTML = html.split('<head>')[1].split('</head>')[0];
    checkHead('Featured Music | oddeNova', 'Listen to handpicked Strudel tracks. Explore the code. Remix them through conversation.', '/explore');
    const restore = applyExploreMetadata('zh');
    checkHead('精选音乐 | oddeNova', '试听精选的 Strudel 音乐，探索背后的代码，通过对话重新演绎。', '/explore');
    restore();
    history.replaceState(null, '', '/');
    syncWorkspaceMetadata();
    checkHead('oddeNova | Vibe Your Music, Live', 'Plain text → Rich music. Make music through conversation.', '/');
  });

  it.each(['/', '/explore/more'])('leaves %s alone', originalUrl => {
    expect(plugin.transformIndexHtml(shell, { server: {}, originalUrl })).toBeUndefined();
  });
});
