// Tracks whether this browser has already made a first top-level visit.
// Chat/session data is persisted separately and must not depend on this flag.
// Kept so browsers that visited before onboarding shipped stay ineligible for
// automatic onboarding invitations (see src/onboarding/first-creation-state.ts).
export const WELCOME_SEEN_KEY = 'oddenova_welcome_seen';

interface AutoOpenWelcomeModalInput {
  isTopWindow: boolean;
  hasSeenWelcome: boolean;
  pathname: string;
}

/**
 * Guests are never shown an automatic login/sign-up modal on entry or when
 * returning to the home page.
 */
export function shouldAutoOpenWelcomeModal(_input: AutoOpenWelcomeModalInput): boolean {
  return false;
}

export function hasSeenWelcome(storage: Storage = localStorage): boolean {
  try {
    return storage.getItem(WELCOME_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeSeen(storage: Storage = localStorage): void {
  try {
    storage.setItem(WELCOME_SEEN_KEY, '1');
  } catch {
    // Private mode or a full quota: stay quiet on this page load.
  }
}
