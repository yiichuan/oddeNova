import { EnvHttpProxyAgent, fetch as undiciFetch, getGlobalDispatcher } from 'undici';

// Use the same version of fetch and dispatcher. Node's built-in fetch can
// speak a different dispatcher protocol from the one installed by Vite.
let standalone: EnvHttpProxyAgent | undefined;
export function fetchLocalSample(url: string, { method }: { method: string }, signal?: AbortSignal) {
  const current = getGlobalDispatcher();
  const dispatcher = current instanceof EnvHttpProxyAgent ? current : standalone ??= new EnvHttpProxyAgent();
  return undiciFetch(url, { dispatcher, method, signal });
}
