import { supabaseClient } from './supabase-client.js';

const userLinks = document.querySelectorAll('.site-header [data-user-nav]');
const operatorLink = document.querySelector('.site-header [data-operator-nav]');
let revision = 0;

async function updateNavigation(session) {
  const currentRevision = ++revision;
  const { data: role } = session ? await supabaseClient.rpc('meu_papel') : { data: null };
  if (currentRevision !== revision) return;

  const isOperator = role === 'operator';
  userLinks.forEach((link) => { link.hidden = isOperator; });
  operatorLink.hidden = !isOperator;
}

if (supabaseClient && operatorLink) {
  supabaseClient.auth.onAuthStateChange((_event, session) => {
    // Run the role lookup after the auth event releases its session lock.
    window.setTimeout(() => updateNavigation(session), 0);
  });
  window.addEventListener('pageshow', async (event) => {
    if (!event.persisted) return;
    const { data } = await supabaseClient.auth.getSession();
    await updateNavigation(data.session);
  });
}
