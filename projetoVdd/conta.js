import {
  hasConfirmationError, hasConfirmationSession, supabaseClient, supabaseConfigured
} from './supabase-client.js';
import { signInForRole } from './role-login.js';

const message = document.getElementById('user-auth-message');
const loginForm = document.getElementById('user-login-form');
const signupForm = document.getElementById('user-signup-form');
const title = document.getElementById('auth-title');
const intro = document.getElementById('auth-intro');
const loginButton = document.querySelector('[data-auth-view="login"]');
const signupButton = document.querySelector('[data-auth-view="signup"]');
const resendButton = document.getElementById('resend-confirmation');
const confirmationUrl = new URL('conta.html', window.location.href).toString();

function showMessage(text, tone = '') {
  if (!message) return;
  message.textContent = text;
  message.classList.toggle('is-error', tone === 'error');
  message.classList.toggle('is-success', tone === 'success');
}

function setView(view) {
  const isSignup = view === 'signup';
  loginForm.hidden = isSignup;
  signupForm.hidden = !isSignup;
  loginButton?.classList.toggle('is-active', !isSignup);
  signupButton?.classList.toggle('is-active', isSignup);
  loginButton?.setAttribute('aria-pressed', String(!isSignup));
  signupButton?.setAttribute('aria-pressed', String(isSignup));
  title.textContent = isSignup ? 'Criar conta de usuário' : 'Acesso do usuário';
  intro.textContent = isSignup
    ? 'Crie sua conta para cadastrar seu perfil e agendar consultas.'
    : 'Entre para consultar seu perfil e acompanhar seus agendamentos.';
  showMessage('');
}

function safeNextPath() {
  const allowed = new Set(['minha-conta.html', 'entrar-fila.html', 'consultas.html']);
  const requested = new URLSearchParams(window.location.search).get('next');
  return allowed.has(requested) ? requested : 'minha-conta.html';
}

function messageForAuthError(error) {
  if (error?.code === 'email_address_not_authorized') {
    return 'O serviço de e-mail atual só permite endereços associados a membros da equipe do projeto Supabase.';
  }
  if (error?.code === 'over_email_send_rate_limit' || error?.status === 429) {
    return 'O limite de e-mails de confirmação foi atingido. Aguarde antes de tentar novamente.';
  }
  if (error?.code === 'weak_password') return 'Escolha uma senha mais forte.';
  if (error?.code === 'email_not_confirmed') return 'Confirme seu e-mail antes de entrar.';
  if (error?.code === 'wrong_portal') return 'Esta conta é de operador. Use o acesso do operador.';
  if (error?.code === 'role_unavailable') return 'Não foi possível verificar a permissão da conta. Tente novamente.';
  if (error?.code === 'user_already_exists' || error?.code === 'email_exists') {
    return 'Não foi possível criar a conta com esse e-mail. Tente entrar ou use outro endereço.';
  }
  return 'Não foi possível concluir a operação. Confira os dados e tente novamente.';
}

async function routeConfirmedUser() {
  const { data: role, error } = await supabaseClient.rpc('meu_papel');
  if (error || !role) {
    showMessage(messageForAuthError({ code: 'role_unavailable' }), 'error');
    return;
  }
  if (role !== 'user') {
    showMessage(messageForAuthError({ code: 'wrong_portal' }), 'error');
    return;
  }
  window.location.replace(safeNextPath());
}

loginButton?.addEventListener('click', () => setView('login'));
signupButton?.addEventListener('click', () => setView('signup'));

if (!supabaseConfigured || !supabaseClient) {
  showMessage('O acesso ao banco ainda não está configurado neste projeto.', 'error');
  [loginForm, signupForm].forEach((form) => {
    if (form) form.querySelector('button[type="submit"]').disabled = true;
  });
  if (resendButton) resendButton.disabled = true;
} else {
  if (hasConfirmationError) {
    showMessage('O link de confirmação é inválido ou expirou. Tente entrar ou solicite uma nova confirmação.', 'error');
    window.history.replaceState(null, '', window.location.pathname);
  } else if (hasConfirmationSession) {
    supabaseClient.auth.initialize().then(({ error }) => {
      if (error) {
        showMessage('O link de confirmação é inválido ou expirou. Solicite uma nova confirmação.', 'error');
        window.history.replaceState(null, '', window.location.pathname);
        return;
      }
      return routeConfirmedUser();
    });
  }

  loginForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = loginForm.querySelector('button[type="submit"]');
    if (submit.disabled || !loginForm.reportValidity()) return;
    submit.disabled = true;
    showMessage('Verificando acesso…');
    try {
      const error = await signInForRole(loginForm, 'user');
      if (error) showMessage(messageForAuthError(error), 'error');
      else window.location.replace(safeNextPath());
    } catch {
      showMessage('Não foi possível entrar. Confira sua conexão e tente novamente.', 'error');
    } finally {
      submit.disabled = false;
    }
  });

  resendButton?.addEventListener('click', async () => {
    const emailField = loginForm.elements.namedItem('email');
    if (!emailField.reportValidity()) return;
    resendButton.disabled = true;
    showMessage('Solicitando uma nova confirmação…');
    try {
      const { error } = await supabaseClient.auth.resend({
        type: 'signup',
        email: emailField.value.trim(),
        options: { emailRedirectTo: confirmationUrl }
      });
      showMessage(error ? messageForAuthError(error) : 'Se houver um cadastro pendente para este endereço, confira o novo e-mail de confirmação.', error ? 'error' : 'success');
    } catch {
      showMessage('Não foi possível solicitar o e-mail. Confira sua conexão e tente novamente.', 'error');
    } finally {
      resendButton.disabled = false;
    }
  });

  signupForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!signupForm.reportValidity()) return;
    const formData = new FormData(signupForm);
    const password = String(formData.get('password') || '');
    if (password !== String(formData.get('password_confirmation') || '')) {
      showMessage('As senhas não coincidem.', 'error');
      signupForm.querySelector('#user-signup-confirm')?.focus();
      return;
    }

    const submit = signupForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    showMessage('Criando sua conta…');
    const { data, error } = await supabaseClient.auth.signUp({
      email: String(formData.get('email') || '').trim(),
      password,
      options: { emailRedirectTo: confirmationUrl }
    });
    if (error) {
      showMessage(messageForAuthError(error), 'error');
      submit.disabled = false;
      return;
    }

    if (data.session) {
      await routeConfirmedUser();
      submit.disabled = false;
      return;
    }
    showMessage('Conta criada. Confira seu e-mail e confirme o endereço antes de entrar.', 'success');
    signupForm.reset();
    setView('login');
    showMessage('Conta criada. Confira seu e-mail e confirme o endereço antes de entrar.', 'success');
    submit.disabled = false;
  });
}
