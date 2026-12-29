import type { ResearchEvent, ResearchRef, ResearchScope } from '../../shared/codex-research';
import { combineReadSignal } from '../../shared/codex-decision';
import { codexSessionId } from '../../shared/codex-files';
import { normalizeWebUrl, type WebPage } from '../../shared/web-reader';
import { isWebSearchEnabled } from '../lib/web-search-preference';
import type { ConversationRequest } from './llm';
import { post } from './codex-client';
import { readWebImageWithCache, readWebPage } from './web-reader';

export class CodexResearch {
  readonly scope: ResearchScope;
  reader?: (name: string, args: Record<string, unknown>) => Promise<string>;
  report?: (event: ResearchEvent, role: 'router' | 'session') => void;
  private readonly current: ResearchRef[] = [];

  private readonly request: ConversationRequest;
  private readonly save: (refs: ResearchRef[]) => void;

  constructor(request: ConversationRequest, refs: ResearchRef[], save: (refs: ResearchRef[]) => void, web = isWebSearchEnabled()) {
    this.request = request;
    this.save = save;
    this.scope = { web, refs: [...new Map(refs.map(ref => [ref.id, ref])).values()],
      refresh: /(?:重新|再|重|最新|刷新).{0,6}(?:搜|查|读|看|获取)|(?:搜|查).{0,6}最新|\b(?:refresh|latest|search again|recheck|re-read)\b/i.test(request.text) };
  }

  remember(id: string) {
    if (this.current.some(r => r.id === id)) return;
    const ref = { id, sessionId: this.request.ref.sessionId };
    this.current.push(ref);
    if (!this.scope.refs.some(item => item.id === id)) this.scope.refs.push(ref);
    this.save([...this.current]);
  }

  receive(event: ResearchEvent, role: 'router' | 'session') {
    if (event.type === 'research') this.remember(event.id);
    this.report?.(event, role);
  }

  private async call(body: object, readSignal?: AbortSignal) {
    const { ref, ownerKey, signal } = this.request;
    const effective = combineReadSignal(signal, readSignal);
    effective.throwIfAborted();
    const response = await post('router', { phase: 'research', sessionId: codexSessionId(ownerKey, ref.sessionId),
      webTurnId: ref.turnId, researchScope: this.scope, ...body }, effective, this.request.trace);
    const result: { value?: string; id?: string } = await response.json();
    effective.throwIfAborted();
    if (result.id) this.remember(result.id);
    return result.value;
  }

  async read(id?: string, readSignal?: AbortSignal) {
    const value = await this.call({ id }, readSignal);
    if (!value) throw Error('Unknown research record');
    this.request.trace?.({ from: 'tool', label: '读取作品资料', data: { id, cached: true } });
    return value;
  }

  async page(url: string, allowedUrls?: string[], readSignal?: AbortSignal): Promise<WebPage> {
    const effective = combineReadSignal(this.request.signal, readSignal);
    effective.throwIfAborted();
    const key = 'page:' + (normalizeWebUrl(url) ?? url);
    const cached = await this.call({ key }, effective);
    if (cached) {
      effective.throwIfAborted();
      this.request.trace?.({ from: 'tool', label: '复用网页', data: { url, cached: true } });
      return JSON.parse(cached);
    }
    const page = await readWebPage(url, effective, allowedUrls);
    effective.throwIfAborted();
    await this.call({ key, title: (page.title || page.url).slice(0, 500), value: JSON.stringify(page) }, effective);
    return page;
  }

  async image(url: string, focus: string, page?: string, allowedUrls?: string[], readSignal?: AbortSignal) {
    const effective = combineReadSignal(this.request.signal, readSignal);
    effective.throwIfAborted();
    const key = 'image:' + JSON.stringify([normalizeWebUrl(url) ?? url, focus, page && (normalizeWebUrl(page) ?? page)]);
    const cached = await this.call({ key }, effective);
    if (cached) {
      effective.throwIfAborted();
      this.request.trace?.({ from: 'tool', label: '复用图片识别', data: { url, focus, cached: true } });
      return JSON.parse(cached).observation as string;
    }
    const { observation, image } = await readWebImageWithCache({ url, focus, page, allowedUrls }, effective);
    effective.throwIfAborted();
    await this.call({ key, title: (focus + ' · ' + url).slice(0, 500), image, value: JSON.stringify({ url, page, focus, observation }) }, effective);
    return observation;
  }
}
