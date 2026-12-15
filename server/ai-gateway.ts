export const AI_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1';

export function gatewayKey(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.AI_GATEWAY_API_KEY?.trim() || env.VERCEL_OIDC_TOKEN?.trim() || undefined;
}

/** Match persisted model IDs from the old gateway to Vercel's catalog. */
export function gatewayModelId(model: string): string {
  return model.replace(/^z-ai\//, 'zai/').replace(/^qwen\//, 'alibaba/');
}

export function normalizeGatewaySpec(spec: string): string {
  return spec.replace(/^(openrouter|gateway):(.+)$/, (_, _prefix, model: string) => 'gateway:' + gatewayModelId(model));
}

const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  'google-vertex': 'vertex',
  'amazon-bedrock': 'bedrock',
  'z-ai': 'zai',
  moonshotai: 'moonshot',
};

export function gatewayProviders(providers: readonly string[]): string[] {
  return [...new Set(providers.map(provider => Object.hasOwn(PROVIDER_ALIASES, provider) ? PROVIDER_ALIASES[provider] : provider))];
}

export function gatewayProviderOptions(providers?: readonly string[], autoCache = false) {
  const order = gatewayProviders(providers ?? []);
  if (!order.length && !autoCache) return {};
  return {
    providerOptions: {
      gateway: {
        ...(order.length && { order, only: order }),
        ...(autoCache && { caching: 'auto' }),
      },
    },
  };
}
