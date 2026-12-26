import { AI_GATEWAY_BASE_URL, gatewayKey } from '../../../../server/ai-gateway.js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveOfficialApiKey } from '../../../../server/official-api-key.js';
import { bearerUser, requireAuthUser } from '../../../../server/session-utils.js';
import { hasImageMessages } from '../../../../shared/chat-images.js';
import { officialRole, aiGatewayLimits, resolveOfficialRoute, toAiGatewayBody, withMandatoryReasoning } from '../../../../server/official-model-route.js';
import { readConsoleSettings, takeAiGatewayRequest } from '../../../../server/console-store.js';
import { handleConsoleRequest } from '../../../../server/model-console.js';

import { canFallbackFrom, runOfficialVision, VisionError, VISION_SYSTEM_PROMPT } from '../../../../server/official-vision.js';

const DEEPSEEK_CHAT_COMPLETIONS_URL = 'https://api.deepseek.com/v1/chat/completions';
const AI_GATEWAY_CHAT_COMPLETIONS_URL = AI_GATEWAY_BASE_URL + '/chat/completions';

const KIMI_CHAT_COMPLETIONS_URL = 'https://api.moonshot.cn/v1/chat/completions';

function boundedString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, 300) : undefined;
}

function summarizeUpstreamError(body: string): {
  errorType?: string;
  errorCode?: string;
  errorMessage?: string;
} {
  try {
    const parsed = JSON.parse(body) as {
      error?: { type?: unknown; code?: unknown; message?: unknown };
    };
    return {
      errorType: boundedString(parsed.error?.type),
      errorCode: boundedString(parsed.error?.code),
      errorMessage: boundedString(parsed.error?.message),
    };
  } catch {
    return {};
  }
}

async function writeStream(response: Response, res: VercelResponse): Promise<void> {
  res.setHeader('Content-Type', response.headers.get('content-type') || 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(decoder.decode(value, { stream: true }));
  }

  const tail = decoder.decode();
  if (tail) res.write(tail);
  res.end();
}

async function handleVision(req: VercelRequest, res: VercelResponse, messages: { role?: string }[]) {
  const cancel = new AbortController();
  const onClose = () => cancel.abort();
  res.once?.('close', onClose);
  try {
    let user;
    try {
      user = await requireAuthUser(req, res);
    } catch {
      return void res.status(502).json({ error: 'Supabase authentication request failed', code: 'VISION_AUTH_UNAVAILABLE' });
    }
    if (!user) return;
    const settings = await readConsoleSettings().catch(() => undefined);
    const limit = aiGatewayLimits(settings).dailyRequests;
    if (!await takeAiGatewayRequest(user.id, limit)) {
      return void res.status(429).json({ code: 'VISION_LIMIT_REACHED' });
    }
    const content = await runOfficialVision({
      role: 'image', settings, signal: cancel.signal, maxTokens: 16384,
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        ...messages.filter(message => message?.role === 'user'),
      ],
    });
    res.status(200).json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  } catch (error) {
    if (cancel.signal.aborted) return;
    const status = error instanceof VisionError && error.status === 429 ? 429 : 502;
    res.status(status).json({ code: 'VISION_UPSTREAM_UNAVAILABLE' });
  } finally {
    res.removeListener?.('close', onClose);
  }
}

async function sendAiGateway(payload: unknown, key: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 35_000);
  try {
    return await fetch(AI_GATEWAY_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // The model console's API shares this function (Vercel Hobby allows 12): /api/console rewrites here.
  if (req.query?.resource === 'console') {
    if (req.query.codex !== undefined) {
      const { default: handleCodex } = await import('../../../../server/codex-gateway.js');
      await handleCodex(req, res);
      return;
    }
    await handleConsoleRequest(req, res);
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const isKimi = req.query?.provider === 'kimi';
  const kimiAuthorization = req.headers.authorization;
  if (isKimi && (typeof kimiAuthorization !== 'string' || !kimiAuthorization.startsWith('Bearer '))) {
    res.status(401).json({ error: 'Missing Bearer token' });
    return;
  }

  const body = req.body ?? {};
  if (!isKimi && hasImageMessages(body.messages)) return handleVision(req, res, body.messages);

  const role = isKimi ? undefined : officialRole(req.query?.role);
  const settings = role ? await readConsoleSettings().catch(() => undefined) : undefined;
  let route = isKimi ? undefined : resolveOfficialRoute(role, process.env, settings?.models);
  const limits = aiGatewayLimits(settings);
  if (route?.upstream === 'gateway' && role === 'humming') {
    // A take's notes are read for guests too: without a signed-in user, a
    // sign-in check that cannot answer, or the day's calls used, DeepSeek reads them.
    const user = await bearerUser(req).catch(() => null);
    if (!user || !await takeAiGatewayRequest(user.id, limits.dailyRequests)) route = { upstream: 'deepseek', source: route.source };
  } else if (route?.upstream === 'gateway') {
    // AI Gateway is paid for per call with the server's key: only for signed-in
    // users, and only so many calls a day each; past that, DeepSeek answers.
    let user;
    try {
      user = await requireAuthUser(req, res);
    } catch {
      res.status(502).json({ error: 'Supabase authentication request failed', code: 'AI_GATEWAY_AUTH_UNAVAILABLE' });
      return;
    }
    if (!user) return;
    if (!await takeAiGatewayRequest(user.id, limits.dailyRequests)) route = { upstream: 'deepseek', source: route.source };
  }
  const officialKey = isKimi ? '' : resolveOfficialApiKey();
  const aiGatewayKey = gatewayKey();
  let viaAiGateway = route?.upstream === 'gateway';
  let provider = isKimi ? 'kimi' : viaAiGateway ? 'gateway' : 'official';
  try {
    let upstream: Response | undefined;
    if (route?.upstream === 'gateway') {
      if (aiGatewayKey) {
        try {
          const payload = toAiGatewayBody(body, route, limits.maxTokens);
          upstream = await sendAiGateway(payload, aiGatewayKey);
          if (upstream.status === 400) {
            const errorBody = await upstream.text();
            const retry = withMandatoryReasoning(payload, upstream.status, errorBody);
            upstream = retry
              ? await sendAiGateway(retry, aiGatewayKey)
              : new Response(errorBody, { status: upstream.status, headers: upstream.headers });
          }
        } catch (error) {
          if (!officialKey) throw error;
        }
      }
      // Humming falls back from any refusal, such as a model not offered in the server's region.
      if (officialKey && (!upstream || canFallbackFrom(upstream.status) || (role === 'humming' && !upstream.ok))) {
        console.warn('[official-proxy] AI Gateway fallback', { role, status: upstream?.status, configured: Boolean(aiGatewayKey) });
        await upstream?.body?.cancel().catch(() => undefined);
        upstream = undefined;
        viaAiGateway = false;
        provider = 'official';
      }
    }

    if (!upstream) {
      if (!isKimi && !officialKey) {
        res.status(500).json({ error: viaAiGateway ? 'AI_GATEWAY_API_KEY is not configured' : 'OFFICIAL_API_KEY is not configured' });
        return;
      }
      const requestBody = route?.upstream === 'deepseek' && route.model ? { ...body, model: route.model } : body;
      upstream = await fetch(isKimi ? KIMI_CHAT_COMPLETIONS_URL : DEEPSEEK_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: {
          Authorization: isKimi ? kimiAuthorization as string : `Bearer ${officialKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });
    }

    if (!upstream.ok) {
      const contentType = upstream.headers.get('content-type') || 'application/json';
      const errorBody = await upstream.text();
      console.error(`[${provider}-proxy] Upstream request failed`, {
        status: upstream.status,
        contentType,
        requestId: upstream.headers.get('x-request-id'),
        ...(route?.upstream === 'gateway' && { model: route.model }),
        ...summarizeUpstreamError(errorBody),
      });
      res.setHeader('Content-Type', contentType);
      res.status(upstream.status).end(errorBody);
      return;
    }

    if (body.stream) {
      await writeStream(upstream, res);
      return;
    }

    const contentType = upstream.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    res.status(upstream.status).end(await upstream.text());
  } catch {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (viaAiGateway) {
      console.error('[gateway-proxy] Chat request failed', { model: route?.upstream === 'gateway' ? route.model : undefined });
      res.status(502).json({
        error: 'AI Gateway request failed',
        code: 'AI_GATEWAY_UPSTREAM_UNAVAILABLE',
      });
      return;
    }
    res.status(502).json({ error: isKimi ? 'Kimi provider request failed' : 'Official provider request failed' });
  }
}
