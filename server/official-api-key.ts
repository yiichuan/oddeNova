export function resolveOfficialApiKey(): string {
  return process.env.OFFICIAL_API_KEY?.trim() || '';
}
