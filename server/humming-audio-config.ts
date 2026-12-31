export function hummingAudioConfigured(): boolean {
  const key = process.env.QWEN_OMNI_API_KEY?.trim();
  const baseUrl = process.env.QWEN_OMNI_BASE_URL?.trim();
  return Boolean(key && baseUrl && resolveHummingAudioEndpoint(baseUrl));
}

export function resolveHummingAudioEndpoint(baseUrl: string): URL | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    const path = url.pathname.replace(/\/+$/, '');
    if (!/\/compatible-mode\/v1(?:\/chat\/completions)?$/.test(path)) return null;
    url.pathname = path.endsWith('/chat/completions') ? path : path + '/chat/completions';
    return url;
  } catch {
    return null;
  }
}
