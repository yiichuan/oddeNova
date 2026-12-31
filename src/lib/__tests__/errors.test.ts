import { describe, expect, it, vi } from 'vitest';
import {
  classifyAgentResponseError,
  getErrorStatus,
  getRetryDelayMs,
  isAbortError,
  isRetryableRequestError,
  mapTurnSubmissionErrorKey,
  TurnSubmissionError,
  waitForRetryDelay,
} from '../errors';
import { ImageAttachmentError } from '../image-attachments';

describe('request retry errors', () => {
  it.each([408, 429, 500, 503])('retries HTTP %s', (status) => {
    const error = Object.assign(new Error('request failed'), { status });

    expect(isRetryableRequestError(error)).toBe(true);
    expect(getErrorStatus(error)).toBe(status);
  });

  it.each([400, 401, 403, 404, 422])('does not retry HTTP %s', (status) => {
    const error = Object.assign(new Error('request failed'), { status });

    expect(isRetryableRequestError(error)).toBe(false);
  });

  it('retries browser and SDK connection failures', () => {
    const sdkError = Object.assign(new Error('Connection closed'), {
      name: 'APIConnectionError',
    });

    expect(isRetryableRequestError(new TypeError('network error'))).toBe(true);
    expect(isRetryableRequestError(sdkError)).toBe(true);
  });

  it('retries empty responses but not unrelated errors', () => {
    const emptyResponse = Object.assign(new Error('empty'), {
      name: 'EmptyAgentResponseError',
    });

    expect(isRetryableRequestError(emptyResponse)).toBe(true);
    expect(isRetryableRequestError(new Error('invalid local state'))).toBe(false);
  });

  it('never retries an abort', () => {
    const controller = new AbortController();
    controller.abort();

    expect(isAbortError(controller.signal.reason, controller.signal)).toBe(true);
    expect(isRetryableRequestError(controller.signal.reason, controller.signal)).toBe(false);
  });
});

describe('request retry delay', () => {
  it('uses fixed bases plus a 0-250ms jitter', () => {
    expect(getRetryDelayMs(1, () => 0)).toBe(500);
    expect(getRetryDelayMs(1, () => 0.9999)).toBe(750);
    expect(getRetryDelayMs(2, () => 0)).toBe(1500);
    expect(getRetryDelayMs(2, () => 0.9999)).toBe(1750);
  });

  it('can be aborted while waiting', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const waiting = waitForRetryDelay(500, controller.signal);

      controller.abort();

      await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('classifyAgentResponseError', () => {
  it('classifies HTTP 401, AuthenticationError, and auth codes as agentAuthRequired', () => {
    expect(classifyAgentResponseError(Object.assign(new Error('Unauthorized'), { status: 401 }))).toBe('agentAuthRequired');
    expect(classifyAgentResponseError(Object.assign(new Error('bad token'), { name: 'AuthenticationError' }))).toBe('agentAuthRequired');
    expect(classifyAgentResponseError({ error: { code: 'invalid_api_key', message: 'Invalid key' } })).toBe('agentAuthRequired');
  });

  it('classifies HTTP 429, RateLimitError, rate limit codes, and explicit rate-limit text as agentRateLimited', () => {
    expect(classifyAgentResponseError(Object.assign(new Error('Too Many Requests'), { status: 429 }))).toBe('agentRateLimited');
    expect(classifyAgentResponseError(Object.assign(new Error('slow down'), { name: 'RateLimitError' }))).toBe('agentRateLimited');
    expect(classifyAgentResponseError({ error: { code: 'rate_limit_exceeded', message: 'Slow down' } })).toBe('agentRateLimited');
    expect(
      classifyAgentResponseError(
        Object.assign(new Error('Per-minute token limit exceeded. Please retry in 30 seconds.'), { status: 429 }),
      ),
    ).toBe('agentRateLimited');
    expect(
      classifyAgentResponseError(new Error('Per-minute token limit exceeded. Please retry in 30 seconds.')),
    ).toBe('agentRateLimited');
    expect(
      classifyAgentResponseError(new Error('Rate limit reached for tokens per min (TPM)')),
    ).toBe('agentRateLimited');
    expect(classifyAgentResponseError(new Error('TPM limit exceeded'))).toBe('agentRateLimited');
    expect(classifyAgentResponseError(new Error('RPM limit reached'))).toBe('agentRateLimited');
  });

  it('classifies context length exceeded and HTTP 413 as agentContextTooLong even when TPM/RPM quota metadata appears in text', () => {
    expect(classifyAgentResponseError(Object.assign(new Error('context_length_exceeded: maximum context length'), { status: 400 }))).toBe('agentContextTooLong');
    expect(classifyAgentResponseError(Object.assign(new Error('Exceeds the maximum token limit for this model'), { status: 400 }))).toBe('agentContextTooLong');
    expect(classifyAgentResponseError(Object.assign(new Error('prompt is too long'), { status: 400 }))).toBe('agentContextTooLong');
    expect(classifyAgentResponseError(Object.assign(new Error('Payload too large'), { status: 413 }))).toBe('agentContextTooLong');
    expect(
      classifyAgentResponseError({
        status: 400,
        error: { code: 'context_length_exceeded', message: 'Maximum context length exceeded. TPM remaining: 50000.' },
      }),
    ).toBe('agentContextTooLong');
    expect(
      classifyAgentResponseError({
        status: 413,
        error: { code: 'context_length_exceeded', message: 'Maximum context length exceeded. TPM remaining: 50000.' },
      }),
    ).toBe('agentContextTooLong');
    expect(
      classifyAgentResponseError({
        status: 400,
        message: 'Maximum context length exceeded. TPM remaining: 50000.',
      }),
    ).toBe('agentContextTooLong');
    expect(
      classifyAgentResponseError(new Error('Maximum context length exceeded. RPM remaining: 100, TPM quota: 100000.')),
    ).toBe('agentContextTooLong');
  });

  it('classifies timeouts as agentTimeout', () => {
    expect(classifyAgentResponseError(Object.assign(new Error('Request Timeout'), { status: 408 }))).toBe('agentTimeout');
    expect(classifyAgentResponseError(Object.assign(new Error('Gateway Timeout'), { status: 504 }))).toBe('agentTimeout');
    expect(classifyAgentResponseError(new DOMException('timed out', 'TimeoutError'))).toBe('agentTimeout');
    expect(classifyAgentResponseError(new Error('Router request timed out'))).toBe('agentTimeout');
  });

  it('classifies connection failures as agentNetworkError and generic failures as agentResponseFailed', () => {
    expect(classifyAgentResponseError(Object.assign(new Error('Connection closed'), { name: 'APIConnectionError' }))).toBe('agentNetworkError');
    expect(classifyAgentResponseError(new TypeError('Failed to fetch'))).toBe('agentNetworkError');
    expect(classifyAgentResponseError(Object.assign(new Error('Internal Server Error'), { status: 500 }))).toBe('agentResponseFailed');
    expect(classifyAgentResponseError(new Error('HTTP 400'))).toBe('agentResponseFailed');
  });
});

describe('mapTurnSubmissionErrorKey', () => {
  it('maps structured submission, image, and quota errors without leaking raw strings', () => {
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('busy_in_another_tab'))).toBe('agentTurnBusyInAnotherTab');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('changed_in_another_tab'))).toBe('agentTurnChangedInAnotherTab');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('session_switched'))).toBe('chatSessionSwitched');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('bridge_image_unsupported'))).toBe('bridgeImageUnsupported');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('invalid_turn'))).toBe('chatStorageUnavailable');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('draft_changed'))).toBe('agentTurnChangedInAnotherTab');
    expect(mapTurnSubmissionErrorKey(new TurnSubmissionError('recording_unavailable'))).toBe('hummingAudioUnavailable');
    expect(mapTurnSubmissionErrorKey(new ImageAttachmentError('sign_in_required'))).toBe('chatImageSignInRequired');
    expect(mapTurnSubmissionErrorKey(new DOMException('Quota exceeded', 'QuotaExceededError'))).toBe('chatStorageUnavailable');
    expect(mapTurnSubmissionErrorKey(new Error('raw internal stack'), 'chatStorageUnavailable')).toBe('chatStorageUnavailable');
  });
});
