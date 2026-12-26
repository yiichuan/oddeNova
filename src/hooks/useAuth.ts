import { changeImageOwner } from '../lib/image-owner';
import { useCallback, useEffect, useState } from 'react';
import {
  getCurrentUser,
  isAuthConfigured,
  onAuthStateChange,
  type AuthUser,
} from '../services/auth-service';
import { displayNameFromMetadata } from '../lib/account-identity';
import {
  consumeGoogleOAuthReturn,
  type GoogleOAuthErrorKey,
} from '../lib/google-oauth-return';

export interface UseAuthState {
  user: AuthUser | null;
  configured: boolean;
  loading: boolean;
  recoveringPassword: boolean;
  oauthErrorKey: GoogleOAuthErrorKey | null;
  dismissOAuthError: () => void;
}

export function useAuth(): UseAuthState {
  const [state, setState] = useState<Omit<UseAuthState, 'dismissOAuthError'>>({
    user: null,
    configured: isAuthConfigured(),
    loading: true,
    recoveringPassword: false,
    oauthErrorKey: consumeGoogleOAuthReturn(),
  });

  useEffect(() => {
    let cancelled = false;

    let receivedAuthEvent = false;
    getCurrentUser().then((user) => {
      if (!cancelled && !receivedAuthEvent) {
        changeImageOwner(user?.id ?? null);
        setState((current) => ({
          user,
          configured: isAuthConfigured(),
          loading: false,
          recoveringPassword: current.recoveringPassword,
          oauthErrorKey: current.oauthErrorKey,
        }));
      }
    });

    const unsubscribe = onAuthStateChange((event, session) => {
      receivedAuthEvent = true;
      changeImageOwner(session?.user.id ?? null);
      setState((current) => ({
        user: session?.user
          ? {
            id: session.user.id,
            email: session.user.email ?? null,
            name: displayNameFromMetadata(session.user.user_metadata),
          }
          : null,
        configured: isAuthConfigured(),
        loading: false,
        recoveringPassword: event === 'PASSWORD_RECOVERY',
        oauthErrorKey: current.oauthErrorKey,
      }));
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const dismissOAuthError = useCallback(() => {
    setState((current) => ({ ...current, oauthErrorKey: null }));
  }, []);

  return { ...state, dismissOAuthError };
}
