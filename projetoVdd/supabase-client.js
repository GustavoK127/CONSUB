import { createClient } from '@supabase/supabase-js';

const projectUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
const authUrl = new URL(window.location.href);
const confirmationParams = new URLSearchParams(authUrl.hash.slice(1));
const isUserLogin = authUrl.pathname.endsWith('/conta.html');

export const hasConfirmationError = [authUrl.searchParams, confirmationParams].some(
  (params) => ['error', 'error_code', 'error_description'].some((key) => params.has(key))
);
export const hasConfirmationSession = ['access_token', 'refresh_token'].every(
  (key) => confirmationParams.has(key) || authUrl.searchParams.has(key)
);

export const supabaseConfigured = Boolean(projectUrl && publishableKey);
export const supabaseClient = supabaseConfigured
  ? createClient(projectUrl, publishableKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: isUserLogin
      }
    })
  : null;

export function createRoleLoginClient() {
  return createClient(projectUrl, publishableKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
      storageKey: 'consub-role-login'
    }
  });
}
