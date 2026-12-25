export const CANDIDATE_ID_MAX_LENGTH = 128;
const validCandidateSoundId = new RegExp(`^[\\w-]{1,${CANDIDATE_ID_MAX_LENGTH}}$`);

export function isValidCandidateSoundId(id: string): boolean {
  return validCandidateSoundId.test(id);
}
