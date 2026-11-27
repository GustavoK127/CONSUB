import { supabaseClient, supabaseConfigured } from './supabase-client.js';
import { signInForRole } from './role-login.js';

const form = document.getElementById('operator-login-form');
const message = document.getElementById('operator-login-message');
const submitButton = form?.querySelector('button[type="submit"]');

function showMessage(text, tone = '') {
  if (!message) return;
  message.textContent = text;
  message.classList.toggle('is-error', tone === 'error');
  message.classList.toggle('is-success', tone === 'success');
}

if (!supabaseConfigured || !supabaseClient) {
  showMessage('O acesso ao Supabase ainda não está configurado.', 'error');
  if (submitButton) submitButton.disabled = true;
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabaseClient || submitButton.disabled || !form.reportValidity()) return;

  submitButton.disabled = true;
  showMessage('Verificando acesso…');
  try {
    const error = await signInForRole(form, 'operator');
    if (!error) {
      window.location.replace('operador.html');
    } else if (error.code === 'wrong_portal') {
      showMessage('Esta conta não tem acesso de operador. Use o acesso do usuário.', 'error');
    } else if (error.code === 'role_unavailable') {
      showMessage('Não foi possível verificar a permissão de operador. Tente novamente.', 'error');
    } else {
      showMessage('Não foi possível entrar. Confira o e-mail e a senha.', 'error');
    }
  } catch {
    showMessage('Não foi possível entrar. Confira sua conexão e tente novamente.', 'error');
  } finally {
    submitButton.disabled = false;
  }
});
