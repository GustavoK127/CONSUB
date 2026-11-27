import { createRoleLoginClient, supabaseClient } from './supabase-client.js';

let credentialClient;

export async function signInForRole(form, expectedRole) {
  credentialClient ??= createRoleLoginClient();
  const fields = new FormData(form);
  const { data, error } = await credentialClient.auth.signInWithPassword({
    email: String(fields.get('email') || '').trim(),
    password: String(fields.get('password') || '')
  });

  if (error || !data.session) return error || { code: 'session_unavailable' };

  // Check the entered credentials' role without replacing a valid session.
  const { data: role, error: roleError } = await credentialClient.rpc('meu_papel');
  if (roleError || role !== expectedRole) {
    await credentialClient.auth.signOut({ scope: 'local' });
    return { code: roleError || !role ? 'role_unavailable' : 'wrong_portal' };
  }

  const { access_token, refresh_token } = data.session;
  const { error: sessionError } = await supabaseClient.auth.setSession({
    access_token,
    refresh_token
  });
  return sessionError;
}
