import { cloudPost } from '../services/cloud-codex';

export const loadFiles = (body: string, signal: AbortSignal, offset: number) =>
  cloudPost('files', { path: JSON.parse(body), ...(offset && { offset }) }, AbortSignal.any([signal, AbortSignal.timeout(90_000)]));
