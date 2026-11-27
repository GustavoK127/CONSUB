import { supabaseClient, supabaseConfigured } from './supabase-client.js';

const userPages = new Set(['minha-conta.html', 'entrar-fila.html', 'consultas.html']);
const operatorPages = new Set(['operador.html']);
const currentPage = window.location.pathname.split('/').pop() || 'index.html';
const scheduleTimeZone = 'America/Sao_Paulo';
const consultationStatusLabels = {
  agendada: 'Agendada',
  solicitada: 'Pedido anterior sem reserva',
  cancelada: 'Cancelada'
};

function scheduleDateKey(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: scheduleTimeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(value));
  const get = (type) => parts.find((part) => part.type === type).value;
  return [get('year'), get('month'), get('day')].join('-');
}

function statusMessage(element, message, tone = '') {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-error', tone === 'error');
  element.classList.toggle('is-success', tone === 'success');
  element.classList.toggle('is-warning', tone === 'warning');
}

function safeError(error) {
  if (error?.code === '23505') return 'Este registro já existe ou conflita com outro registro ativo.';
  if (error?.code === '42501') return 'Sua conta não tem permissão para esta ação.';
  if (error?.code === 'P0002') return 'O registro não foi encontrado ou não está mais disponível.';
  if (error?.code === '22023') return error.message || 'Confira os dados informados.';
  if (error?.status === 401) return 'Sua sessão expirou. Entre novamente para continuar.';
  return 'Não foi possível concluir a operação. Tente novamente.';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.valueOf()) ? String(value) : new Intl.DateTimeFormat('pt-BR').format(date);
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? String(value) : new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: scheduleTimeZone
  }).format(date);
}

function phoneDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function createCell(value) {
  const cell = document.createElement('td');
  cell.textContent = value == null || value === '' ? '—' : String(value);
  return cell;
}

function addOption(select, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function selectRowsByIds(table, columns, ids) {
  return ids.length
    ? supabaseClient.from(table).select(columns).in('id', ids)
    : Promise.resolve({ data: [], error: null });
}

async function getCurrentAccess() {
  const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
  if (sessionError || !sessionData?.session) return null;
  const { data, error } = await supabaseClient.rpc('meu_papel');
  if (error) return null;
  return { role: data, userId: sessionData.session.user.id };
}

async function protectCurrentPage(requiredRole, loginPage) {
  const access = supabaseConfigured && supabaseClient ? await getCurrentAccess() : null;
  if (access?.role !== requiredRole) {
    window.location.replace(loginPage);
    return false;
  }

  const content = document.getElementById('main');
  if (content) content.hidden = false;
  supabaseClient.auth.onAuthStateChange((_event, session) => {
    if (session?.user.id === access.userId) return;
    if (content) content.hidden = true;
    document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
    window.location.replace(loginPage);
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    if (content) content.hidden = true;
    window.location.reload();
  });
  return true;
}

function registerLogoutButtons(loginPage) {
  document.querySelectorAll('[data-logout]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      const { error } = await supabaseClient.auth.signOut();
      if (error) {
        button.disabled = false;
        window.alert('Não foi possível encerrar a sessão. Tente novamente.');
        return;
      }
      window.location.replace(loginPage);
    });
  });
}

function profileFromForm(formData) {
  return {
    nome_completo: String(formData.get('nome_completo') ?? formData.get('nome') ?? '').trim(),
    cpf: phoneDigits(formData.get('cpf')),
    data_nascimento: String(formData.get('data_nascimento') ?? formData.get('nascimento') ?? ''),
    telefone: phoneDigits(formData.get('telefone')),
    email: String(formData.get('email') || '').trim() || null,
    cns: phoneDigits(formData.get('cns')) || null,
    telefone_responsavel: phoneDigits(formData.get('telefone_responsavel') ?? formData.get('telefone-familiar')) || null
  };
}

async function fetchMyProfile() {
  const { data, error } = await supabaseClient.rpc('meu_perfil');
  if (error) throw error;
  return data?.[0] || null;
}

function fillProfileForm(form, profile, emailFallback = '') {
  if (!form || !profile) return;
  const fields = {
    nome_completo: profile.nome_completo,
    nome: profile.nome_completo,
    cpf: profile.cpf,
    data_nascimento: profile.data_nascimento,
    nascimento: profile.data_nascimento,
    telefone: profile.telefone,
    email: profile.email || emailFallback,
    cns: profile.cns,
    telefone_responsavel: profile.telefone_responsavel,
    'telefone-familiar': profile.telefone_responsavel
  };
  for (const [name, value] of Object.entries(fields)) {
    const field = form.elements.namedItem(name);
    if (field && value != null) field.value = value;
  }
}

async function initializeMyAccount() {
  const form = document.getElementById('profile-form');
  const result = document.getElementById('profile-result');
  try {
    const [{ data: session }, profile] = await Promise.all([
      supabaseClient.auth.getSession(),
      fetchMyProfile()
    ]);
    fillProfileForm(form, profile, session.session?.user?.email || '');
    if (!profile) {
      if (form?.elements.namedItem('email')) form.elements.namedItem('email').value = session.session?.user?.email || '';
      statusMessage(result, 'Complete seu perfil para agendar consultas.');
    }
  } catch (error) {
    statusMessage(result, safeError(error), 'error');
  }

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    statusMessage(result, 'Salvando perfil…');
    try {
      const profile = profileFromForm(new FormData(form));
      const existing = await fetchMyProfile();
      const { error } = existing
        ? await supabaseClient.rpc('atualizar_meu_perfil', { p_paciente: profile })
        : await supabaseClient.rpc('criar_meu_perfil', { p_paciente: profile });
      if (error) throw error;
      statusMessage(result, 'Seu perfil foi salvo.', 'success');
    } catch (error) {
      statusMessage(result, safeError(error), 'error');
    } finally {
      submit.disabled = false;
    }
  });

  await Promise.all([loadMyQueue(), loadMyConsultationRequests()]);
}

async function loadMyQueue() {
  const target = document.getElementById('my-queue-records');
  if (!target) return;
  target.textContent = 'Carregando inscrições…';
  const { data, error } = await supabaseClient
    .from('inscricoes_fila')
    .select('id,especialidade_id,cidade_id,unidade_referencia_id,urgencia,descricao,status,created_at')
    .order('created_at', { ascending: false });
  if (error) {
    statusMessage(target, safeError(error), 'error');
    return;
  }
  if (!data?.length) {
    target.textContent = 'Você ainda não tem inscrições.';
    return;
  }
  const ids = (field) => [...new Set(data.map((row) => row[field]).filter(Boolean))];
  const [specialties, cities, units] = await Promise.all([
    selectRowsByIds('especialidades', 'id,nome', ids('especialidade_id')),
    selectRowsByIds('cidades', 'id,nome,uf', ids('cidade_id')),
    selectRowsByIds('unidades_saude', 'id,nome', ids('unidade_referencia_id'))
  ]);
  const failed = [specialties, cities, units].find((result) => result.error);
  if (failed) {
    target.textContent = 'Não foi possível carregar os detalhes das inscrições.';
    return;
  }
  const specialtyById = new Map((specialties.data || []).map((row) => [row.id, row.nome]));
  const cityById = new Map((cities.data || []).map((row) => [row.id, `${row.nome} — ${row.uf}`]));
  const unitById = new Map((units.data || []).map((row) => [row.id, row.nome]));
  target.replaceChildren(...data.map((row) => {
    const card = document.createElement('article');
    card.className = 'record-card';
    const title = document.createElement('h3');
    title.textContent = specialtyById.get(row.especialidade_id) || 'Inscrição na fila';
    const details = document.createElement('p');
    details.textContent = `${cityById.get(row.cidade_id) || 'Local não informado'}${unitById.has(row.unidade_referencia_id) ? ` · ${unitById.get(row.unidade_referencia_id)}` : ''} · Urgência ${row.urgencia} · ${row.status}`;
    const created = document.createElement('p');
    created.textContent = `Registrada em ${formatDateTime(row.created_at)}${row.descricao ? ` · ${row.descricao}` : ''}`;
    card.append(title, details, created);
    if (row.status === 'ativa') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn-secondary';
      cancel.textContent = 'Cancelar inscrição';
      cancel.addEventListener('click', async () => {
        cancel.disabled = true;
        const { error: cancelError } = await supabaseClient.rpc('cancelar_inscricao_fila', { p_inscricao_id: row.id });
        if (cancelError) {
          cancel.disabled = false;
          window.alert(safeError(cancelError));
          return;
        }
        await loadMyQueue();
      });
      card.append(cancel);
    }
    return card;
  }));
}

async function loadMyConsultationRequests() {
  const target = document.getElementById('my-consultation-records');
  if (!target) return;
  target.textContent = 'Carregando suas consultas…';
  const { data, error } = await supabaseClient
    .from('solicitacoes_consulta')
    .select('id,consulta_id,status,created_at')
    .order('created_at', { ascending: false });
  if (error) {
    statusMessage(target, safeError(error), 'error');
    return;
  }
  if (!data?.length) {
    target.textContent = 'Você ainda não tem consultas registradas.';
    return;
  }
  const consultationIds = [...new Set(data.map((row) => row.consulta_id))];
  const [{ data: consultations, error: consultationError }, { data: transportRows, error: transportError }] = await Promise.all([
    supabaseClient.from('consultas').select('id,data_hora,especialidade_id,unidade_id,profissional_id').in('id', consultationIds),
    supabaseClient.from('solicitacoes_transporte').select('solicitacao_consulta_id,data,ponto_embarque,passageiros,area_rural,comunidade_rural').in('solicitacao_consulta_id', data.map((row) => row.id))
  ]);
  if (consultationError || transportError) {
    target.textContent = 'Não foi possível carregar os detalhes das consultas.';
    return;
  }
  const consultRows = consultations || [];
  const [specialties, units, professionals] = await Promise.all([
    selectRowsByIds('especialidades', 'id,nome', [...new Set(consultRows.map((row) => row.especialidade_id))]),
    selectRowsByIds('unidades_saude', 'id,nome', [...new Set(consultRows.map((row) => row.unidade_id))]),
    selectRowsByIds('profissionais_saude', 'id,nome', [...new Set(consultRows.map((row) => row.profissional_id))])
  ]);
  if (specialties.error || units.error || professionals.error) {
    target.textContent = 'Não foi possível carregar os detalhes das consultas.';
    return;
  }
  const consultById = new Map(consultRows.map((row) => [row.id, row]));
  const specialtyById = new Map((specialties.data || []).map((row) => [row.id, row.nome]));
  const unitById = new Map((units.data || []).map((row) => [row.id, row.nome]));
  const professionalById = new Map((professionals.data || []).map((row) => [row.id, row.nome]));
  const transportByRequest = new Map((transportRows || []).map((row) => [row.solicitacao_consulta_id, row]));
  target.replaceChildren(...data.map((row) => {
    const consultation = consultById.get(row.consulta_id);
    const card = document.createElement('article');
    card.className = 'record-card';
    const title = document.createElement('h3');
    title.textContent = specialtyById.get(consultation?.especialidade_id) || 'Consulta';
    const details = document.createElement('p');
    details.textContent = [
      formatDateTime(consultation?.data_hora),
      professionalById.get(consultation?.profissional_id),
      unitById.get(consultation?.unidade_id) || 'Unidade não informada',
      consultationStatusLabels[row.status] || row.status
    ].filter(Boolean).join(' · ');
    const created = document.createElement('p');
    const transport = transportByRequest.get(row.id);
    created.textContent = `Registro criado em ${formatDateTime(row.created_at)}${transport ? ` · Transporte solicitado para ${formatDate(transport.data)}, ${transport.passageiros} passageiro(s), embarque: ${transport.ponto_embarque}` : ''}`;
    card.append(title, details, created);
    if (row.status === 'solicitada' || row.status === 'agendada') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn-secondary';
      cancel.textContent = row.status === 'agendada' ? 'Cancelar agendamento' : 'Cancelar pedido';
      cancel.addEventListener('click', async () => {
        if (row.status === 'agendada' && !window.confirm('Cancelar o agendamento e liberar a vaga?')) return;
        cancel.disabled = true;
        const { error: cancelError } = await supabaseClient.rpc('cancelar_solicitacao_consulta', { p_solicitacao_id: row.id });
        if (cancelError) {
          cancel.disabled = false;
          window.alert(safeError(cancelError));
          return;
        }
        await loadMyConsultationRequests();
      });
      card.append(cancel);
    }
    return card;
  }));
}

async function loadQueueCatalogs() {
  const queueForm = document.getElementById('queue-form');
  if (!queueForm) return;
  const specialtySelect = document.getElementById('especialidade');
  const stateSelect = document.getElementById('estado');
  const citySelect = document.getElementById('cidade');
  const unitSelect = document.getElementById('ubs');
  const formStatus = document.getElementById('queue-form-result');

  const [specialties, cities, units] = await Promise.all([
    supabaseClient.from('especialidades').select('id,nome').order('nome'),
    supabaseClient.from('cidades').select('id,nome,uf').order('nome'),
    supabaseClient.from('unidades_saude').select('id,nome,cidade_id').order('nome')
  ]);
  const failed = [specialties, cities, units].find((result) => result.error);
  if (failed) {
    statusMessage(formStatus, 'Não foi possível carregar as opções. Atualize a página e tente novamente.', 'error');
    return;
  }
  const cityRows = cities.data || [];
  const unitRows = units.data || [];
  specialtySelect.replaceChildren(new Option('Selecione a especialidade', ''));
  (specialties.data || []).forEach((row) => addOption(specialtySelect, row.id, row.nome));
  stateSelect.replaceChildren(new Option('Selecione o estado', ''));
  [...new Set(cityRows.map((row) => row.uf))].sort().forEach((uf) => addOption(stateSelect, uf, uf));
  citySelect.replaceChildren(new Option('Selecione a cidade', ''));
  unitSelect.replaceChildren(new Option('Selecione uma UBS de referência (opcional)', ''));
  const updateCities = () => {
    citySelect.replaceChildren(new Option('Selecione a cidade', ''));
    cityRows.filter((city) => city.uf === stateSelect.value).forEach((city) => addOption(citySelect, city.id, city.nome));
    updateUnits();
  };
  const updateUnits = () => {
    unitSelect.replaceChildren(new Option('Selecione uma UBS de referência (opcional)', ''));
    unitRows.filter((unit) => unit.cidade_id === citySelect.value).forEach((unit) => addOption(unitSelect, unit.id, unit.nome));
  };
  stateSelect.addEventListener('change', updateCities);
  citySelect.addEventListener('change', updateUnits);
  [specialtySelect, stateSelect, citySelect, unitSelect].forEach((field) => { field.disabled = false; });

  try {
    const profile = await fetchMyProfile();
    fillProfileForm(queueForm, profile);
  } catch { /* The form remains usable; the save reports the authorization error if needed. */ }

  queueForm.addEventListener('consub:queue-submit', async (event) => {
    const formData = event.detail?.formData || new FormData(queueForm);
    const profile = profileFromForm(formData);
    const urgency = String(formData.get('urgencia') || 'normal');
    const payload = {
      p_paciente: profile,
      p_inscricao: {
        especialidade_id: String(formData.get('especialidade') || ''),
        cidade_id: String(formData.get('cidade') || ''),
        unidade_referencia_id: String(formData.get('ubs') || '') || null,
        urgencia: urgency,
        descricao: String(formData.get('descricao') || '').trim() || null,
        aceite: formData.get('consent') === 'on'
      }
    };
    const submit = queueForm.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    statusMessage(formStatus, 'Registrando sua inscrição…');
    const { error } = await supabaseClient.rpc('registrar_inscricao_fila', payload);
    if (error) statusMessage(formStatus, safeError(error), 'error');
    else statusMessage(formStatus, 'Sua inscrição foi registrada. Você pode acompanhá-la em Minha conta.', 'success');
    if (submit) submit.disabled = false;
  });
}

function buildConsultationCard(record, lookups) {
  const specialty = lookups.specialties.get(record.especialidade_id);
  const unit = lookups.units.get(record.unidade_id);
  const city = unit ? lookups.cities.get(unit.cidade_id) : null;
  const professional = lookups.professionals.get(record.profissional_id);
  const date = new Date(record.data_hora);
  const card = document.createElement('article');
  card.className = 'consulta-card';
  card.dataset.consultaId = record.id;
  card.dataset.consultationDate = scheduleDateKey(date);
  card.dataset.consultationSummary = [specialty?.nome || 'Consulta', formatDateTime(date), professional?.nome, unit?.nome]
    .filter(Boolean).join(' · ');
  card.dataset.specialty = specialty?.slug || '';
  card.dataset.city = city?.slug || '';
  card.dataset.search = [specialty?.nome, professional?.nome, city?.nome, unit?.nome].filter(Boolean).join(' ').toLowerCase();
  const header = document.createElement('div');
  header.className = 'consulta-card-head';
  const title = document.createElement('h3');
  title.textContent = specialty?.nome || 'Consulta';
  const vacancies = document.createElement('span');
  vacancies.className = `pill vagas-${Math.min(record.vagas_disponiveis, 4)}`;
  vacancies.textContent = `${record.vagas_disponiveis} ${record.vagas_disponiveis === 1 ? 'vaga' : 'vagas'}`;
  header.append(title, vacancies);
  const info = document.createElement('div');
  info.className = 'consulta-info';
  for (const [label, value] of [
    ['Profissional', professional?.nome || 'A definir'],
    ['Data e horário', formatDateTime(date)],
    ['Unidade', [unit?.nome, city ? `${city.nome} — ${city.uf}` : null].filter(Boolean).join(' · ')]
  ]) {
    const row = document.createElement('div');
    row.className = 'consulta-info-row';
    const labelElement = document.createElement('strong');
    labelElement.textContent = `${label}: `;
    row.append(labelElement, document.createTextNode(value || '—'));
    info.append(row);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-vaga';
  button.disabled = lookups.booked.has(record.id);
  button.textContent = button.disabled ? 'Você já agendou' : 'Agendar consulta';
  card.append(header, info, button);
  return card;
}

async function loadConsultations() {
  const grid = document.querySelector('.consultas-grid');
  const emptyState = document.getElementById('consultas-empty');
  if (!grid) return;
  statusMessage(emptyState, 'Carregando consultas…');
  const [{ data, error }, bookings] = await Promise.all([
    supabaseClient.from('consultas').select('id,data_hora,vagas_disponiveis,especialidade_id,unidade_id,profissional_id')
      .eq('status', 'disponivel').gt('vagas_disponiveis', 0).gt('data_hora', new Date().toISOString()).order('data_hora'),
    supabaseClient.from('solicitacoes_consulta').select('consulta_id').eq('status', 'agendada')
  ]);
  if (error) {
    grid.hidden = true;
    statusMessage(emptyState, 'Não foi possível carregar as consultas. Atualize a página e tente novamente.', 'error');
    emptyState?.classList.add('visible');
    return;
  }
  const rows = data || [];
  if (!rows.length) {
    grid.replaceChildren();
    grid.hidden = true;
    statusMessage(emptyState, 'Nenhum horário disponível no momento.');
    emptyState?.classList.add('visible');
    return;
  }
  const idValues = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))];
  const [specialties, units, professionals] = await Promise.all([
    selectRowsByIds('especialidades', 'id,nome,slug', idValues('especialidade_id')),
    selectRowsByIds('unidades_saude', 'id,nome,cidade_id', idValues('unidade_id')),
    selectRowsByIds('profissionais_saude', 'id,nome', idValues('profissional_id'))
  ]);
  if (specialties.error || units.error || professionals.error) {
    grid.hidden = true;
    statusMessage(emptyState, 'Não foi possível carregar os detalhes das consultas.', 'error');
    emptyState?.classList.add('visible');
    return;
  }
  const unitRows = units.data || [];
  const { data: cities, error: cityError } = await selectRowsByIds(
    'cidades', 'id,nome,uf,slug', [...new Set(unitRows.map((row) => row.cidade_id))]
  );
  if (cityError) {
    grid.hidden = true;
    statusMessage(emptyState, 'Não foi possível carregar as localidades das consultas.', 'error');
    emptyState?.classList.add('visible');
    return;
  }
  const mapById = (values) => new Map((values || []).map((row) => [row.id, row]));
  const lookups = {
    specialties: mapById(specialties.data),
    units: mapById(unitRows),
    cities: mapById(cities),
    professionals: mapById(professionals.data),
    booked: new Set((bookings.data || []).map((row) => row.consulta_id))
  };
  grid.replaceChildren(...rows.map((row) => buildConsultationCard(row, lookups)));
  grid.hidden = false;
  statusMessage(emptyState, 'Nenhuma consulta encontrada com esses filtros.');
  emptyState?.classList.remove('visible');
  window.dispatchEvent(new Event('consub:consultations-loaded'));
}

async function loadTransportCapacity() {
  const { data, error } = await supabaseClient.from('capacidade_transporte')
    .select('data,capacidade,ocupados').gte('data', scheduleDateKey(new Date())).order('data');
  if (error) {
    window.ConSubTransportCapacity = {};
    return;
  }
  window.ConSubTransportCapacity = Object.fromEntries((data || []).map((row) => [row.data, { capacity: row.capacidade, occupied: row.ocupados }]));
}

function listenForConsultationBookings() {
  window.addEventListener('consub:consultation-booking', async (event) => {
    const { consultationId, transport } = event.detail || {};
    const form = document.getElementById('vaga-demo-form');
    const result = document.getElementById('vaga-demo-result');
    const submit = form?.querySelector('button[type="submit"]');
    if (!consultationId || !form || !submit) {
      statusMessage(result, 'Selecione uma consulta antes de continuar.', 'error');
      return;
    }
    if (form.dataset.bookingState !== 'ready') return;
    const transportFields = form.querySelector('fieldset');
    const cancel = form.querySelector('#cancel-vaga-dialog');
    const close = document.getElementById('close-vaga-dialog');
    const confirmationLink = form.querySelector('[data-booking-complete]');
    form.dataset.bookingState = 'pending';
    submit.disabled = true;
    transportFields.disabled = true;
    cancel.disabled = true;
    close.disabled = true;
    statusMessage(result, 'Confirmando seu agendamento…');
    const { error } = await supabaseClient.rpc('agendar_consulta', {
      p_consulta_id: consultationId,
      p_transporte: transport || null
    });
    close.disabled = false;
    cancel.disabled = false;
    if (error) {
      const message = {
        '23505': 'Você já tem uma reserva para esta consulta. Confira em Minha conta.',
        P0002: 'Complete seu perfil em Minha conta antes de agendar.'
      }[error.code] || safeError(error);
      statusMessage(result, message, 'error');
      const slotUnavailable = error.code === '23505' ||
        (error.code === '22023' && error.message === 'Horário indisponível ou sem vagas.');
      form.dataset.bookingState = slotUnavailable ? 'unavailable' : 'ready';
      submit.disabled = slotUnavailable;
      transportFields.disabled = slotUnavailable;
      if (error.code === '23505' || error.code === '22023') await loadConsultations();
      return;
    }
    form.dataset.bookingState = 'complete';
    submit.hidden = true;
    cancel.hidden = true;
    confirmationLink.hidden = false;
    statusMessage(result, transport ? 'Consulta agendada e vaga reservada. O pedido de transporte foi registrado.' : 'Consulta agendada e vaga reservada.', 'success');
    confirmationLink.focus();
    await loadConsultations();
  });
}

const operatorDefinitions = {
  patients: {
    table: 'pacientes', target: 'operator-patients-body', title: 'perfil de paciente',
    fields: [
      ['nome_completo', 'Nome completo', 'text'], ['cpf', 'CPF (11 dígitos)', 'text'], ['data_nascimento', 'Data de nascimento', 'date'],
      ['telefone', 'Telefone', 'text'], ['email', 'E-mail de contato', 'email'], ['cns', 'CNS', 'text'], ['telefone_responsavel', 'Telefone do responsável', 'text']
    ]
  },
  queue: {
    table: 'inscricoes_fila', target: 'operator-queue-body', title: 'inscrição',
    fields: [
      ['urgencia', 'Urgência', 'select', [['normal', 'Normal'], ['moderada', 'Moderada'], ['alta', 'Alta']]],
      ['status', 'Status', 'select', [['ativa', 'Ativa'], ['cancelada', 'Cancelada'], ['atendida', 'Atendida']]],
      ['descricao', 'Descrição', 'textarea']
    ]
  },
  requests: {
    table: 'solicitacoes_consulta', target: 'operator-consultations-body', title: 'registro de consulta'
  },
  transport: {
    table: 'solicitacoes_transporte', target: 'operator-transport-body', title: 'pedido de transporte',
    fields: [
      ['data', 'Data', 'date'], ['ponto_embarque', 'Ponto de embarque', 'text'],
      ['passageiros', 'Passageiros', 'number'], ['area_rural', 'Área rural', 'checkbox'], ['comunidade_rural', 'Comunidade rural', 'text']
    ]
  }
};

let activeOperatorEdit = null;

function openOperatorEdit(kind, row) {
  const definition = operatorDefinitions[kind];
  const dialog = document.getElementById('operator-edit-dialog');
  const fields = document.getElementById('operator-edit-fields');
  const result = document.getElementById('operator-edit-result');
  activeOperatorEdit = { kind, id: row.id };
  document.getElementById('operator-edit-title').textContent = `Editar ${definition.title}`;
  fields.replaceChildren();
  statusMessage(result, '');
  definition.fields.forEach(([name, label, type, options]) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'form-group';
    const labelElement = document.createElement('label');
    labelElement.textContent = label;
    labelElement.htmlFor = `operator-edit-${name}`;
    let input;
    if (type === 'select') {
      input = document.createElement('select');
      options.forEach(([value, text]) => addOption(input, value, text));
    } else if (type === 'textarea') input = document.createElement('textarea');
    else input = document.createElement('input');
    input.id = `operator-edit-${name}`;
    input.name = name;
    if (!['select', 'textarea'].includes(type)) input.type = type;
    input.required = ['nome_completo', 'cpf', 'data_nascimento', 'telefone', 'status', 'urgencia', 'ponto_embarque', 'passageiros'].includes(name);
    if (type === 'checkbox') input.checked = Boolean(row[name]);
    else input.value = row[name] ?? '';
    wrapper.append(labelElement, input);
    fields.append(wrapper);
  });
  dialog.showModal();
}

function actionButtons(kind, row) {
  const definition = operatorDefinitions[kind];
  const cell = document.createElement('td');
  cell.className = 'table-actions';
  const status = document.getElementById('operator-dashboard-status');
  function addAction(label, className, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', action);
    cell.append(button);
  }
  async function performAction(operation, successMessage) {
    const buttons = [...cell.querySelectorAll('button')];
    buttons.forEach((button) => { button.disabled = true; });
    const { error } = await operation();
    if (error) {
      buttons.forEach((button) => { button.disabled = false; });
      statusMessage(status, safeError(error), 'error');
      return;
    }
    if (await loadOperatorDashboard()) statusMessage(status, successMessage, 'success');
  }

  if (definition.fields) {
    addAction('Editar', 'btn-secondary', () => openOperatorEdit(kind, row));
  } else if (row.status === 'agendada' || row.status === 'solicitada') {
    addAction(row.status === 'agendada' ? 'Cancelar agendamento' : 'Cancelar pedido', 'btn-secondary', async () => {
      if (!window.confirm(row.status === 'agendada' ? 'Cancelar o agendamento e liberar a vaga?' : 'Cancelar este pedido de consulta?')) return;
      await performAction(
        () => supabaseClient.rpc('cancelar_solicitacao_consulta', { p_solicitacao_id: row.id }),
        'Registro de consulta cancelado.'
      );
    });
  }

  addAction('Excluir', 'btn-danger', async () => {
    const release = kind === 'requests' && row.status === 'agendada' ? ' Uma vaga será liberada.' : '';
    if (!window.confirm(`Excluir o registro de ${definition.title}? A ação não pode ser desfeita.${release}`)) return;
    await performAction(async () => {
      const { error, data } = await supabaseClient.from(definition.table).delete().eq('id', row.id).select('id').maybeSingle();
      return { error: error || (!data ? { code: 'P0002' } : null) };
    }, 'Registro excluído.');
  });
  return cell;
}

function renderTable(targetId, rows, columns, kind) {
  const target = document.getElementById(targetId);
  target.replaceChildren();
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = columns.length + 1;
    cell.textContent = 'Nenhum registro encontrado.';
    row.append(cell);
    target.append(row);
    return;
  }
  rows.forEach((record) => {
    const row = document.createElement('tr');
    columns.forEach(([key, formatter]) => row.append(createCell(formatter ? formatter(record) : record[key])));
    row.append(actionButtons(kind, record));
    target.append(row);
  });
}

async function loadOperatorDashboard() {
  const status = document.getElementById('operator-dashboard-status');
  statusMessage(status, 'Carregando registros…');
  const [patients, queue, requests, transports, specialties, cities, units, consultations] = await Promise.all([
    supabaseClient.from('pacientes').select('*').order('created_at', { ascending: false }),
    supabaseClient.from('inscricoes_fila').select('*').order('created_at', { ascending: false }),
    supabaseClient.from('solicitacoes_consulta').select('*').order('created_at', { ascending: false }),
    supabaseClient.from('solicitacoes_transporte').select('*').order('created_at', { ascending: false }),
    supabaseClient.from('especialidades').select('id,nome'),
    supabaseClient.from('cidades').select('id,nome,uf'),
    supabaseClient.from('unidades_saude').select('id,nome,cidade_id'),
    supabaseClient.from('consultas').select('id,data_hora,especialidade_id,unidade_id')
  ]);
  updatePublishCatalogs(specialties, cities, units);
  const failed = [patients, queue, requests, transports, specialties, cities, units, consultations].find((result) => result.error);
  if (failed) {
    statusMessage(status, safeError(failed.error), 'error');
    return;
  }
  const patientById = new Map((patients.data || []).map((row) => [row.id, row]));
  const specialtyById = new Map((specialties.data || []).map((row) => [row.id, row.nome]));
  const cityById = new Map((cities.data || []).map((row) => [row.id, `${row.nome} — ${row.uf}`]));
  const unitById = new Map((units.data || []).map((row) => [row.id, row]));
  const consultationById = new Map((consultations.data || []).map((row) => [row.id, row]));
  renderTable('operator-patients-body', patients.data || [], [
    ['nome_completo'], ['cpf'], ['data_nascimento', (row) => formatDate(row.data_nascimento)],
    ['telefone', (row) => [row.telefone, row.email].filter(Boolean).join(' · ')], ['owner_id']
  ], 'patients');
  renderTable('operator-queue-body', queue.data || [], [
    ['paciente_id', (row) => patientById.get(row.paciente_id)?.nome_completo || row.paciente_id],
    ['especialidade_id', (row) => specialtyById.get(row.especialidade_id)],
    ['cidade_id', (row) => cityById.get(row.cidade_id)], ['urgencia'], ['status'], ['descricao']
  ], 'queue');
  renderTable('operator-consultations-body', requests.data || [], [
    ['owner_id'],
    ['consulta_id', (row) => specialtyById.get(consultationById.get(row.consulta_id)?.especialidade_id)],
    ['consulta_id', (row) => formatDateTime(consultationById.get(row.consulta_id)?.data_hora)],
    ['consulta_id', (row) => unitById.get(consultationById.get(row.consulta_id)?.unidade_id)?.nome],
    ['status', (row) => consultationStatusLabels[row.status] || row.status]
  ], 'requests');
  const requestById = new Map((requests.data || []).map((row) => [row.id, row]));
  renderTable('operator-transport-body', transports.data || [], [
    ['solicitacao_consulta_id', (row) => requestById.get(row.solicitacao_consulta_id)?.owner_id],
    ['data', (row) => formatDate(row.data)], ['ponto_embarque'], ['passageiros'],
    ['area_rural', (row) => row.area_rural ? `Sim — ${row.comunidade_rural || ''}` : 'Não']
  ], 'transport');
  statusMessage(status, 'Registros carregados.', 'success');
  return true;
}

function updatePublishCatalogs(specialties, cities, units) {
  const fields = document.getElementById('operator-publish-fields');
  if (!fields || fields.dataset.catalogReady === 'true') return;
  const result = document.getElementById('operator-publish-result');
  if (specialties.error || cities.error || units.error) {
    statusMessage(result, 'Não foi possível carregar as especialidades e unidades. Atualize a página.', 'error');
    return;
  }
  const specialtySelect = document.getElementById('publish-specialty');
  const unitSelect = document.getElementById('publish-unit');
  const cityById = new Map(cities.data.map((city) => [city.id, `${city.nome} — ${city.uf}`]));
  const byName = (first, second) => first.nome.localeCompare(second.nome, 'pt-BR');
  specialtySelect.replaceChildren(new Option('Selecione uma especialidade', ''));
  unitSelect.replaceChildren(new Option('Selecione uma unidade', ''));
  [...specialties.data].sort(byName).forEach((row) => addOption(specialtySelect, row.id, row.nome));
  [...units.data].sort(byName).forEach((row) => {
    const city = cityById.get(row.cidade_id);
    addOption(unitSelect, row.id, city ? `${row.nome} · ${city}` : row.nome);
  });
  if (specialties.data.length === 0 || units.data.length === 0) {
    statusMessage(result, 'Cadastre uma especialidade e uma unidade antes de publicar horários.', 'error');
    return;
  }
  fields.dataset.catalogReady = 'true';
  fields.disabled = false;
}

function registerOperatorPublishForm() {
  const form = document.getElementById('operator-publish-form');
  const fields = document.getElementById('operator-publish-fields');
  const times = document.getElementById('publish-times');
  const addTime = document.getElementById('publish-add-time');
  const template = document.getElementById('publish-time-template');
  const result = document.getElementById('operator-publish-result');
  const maxTimes = 30;

  function updateTimeControls() {
    addTime.disabled = times.childElementCount >= maxTimes;
    times.querySelectorAll('[data-remove-time]').forEach((button) => {
      button.hidden = times.childElementCount <= 1;
    });
  }

  function appendTime(focus = false) {
    if (times.childElementCount >= maxTimes) return;
    const row = template.content.firstElementChild.cloneNode(true);
    const date = row.querySelector('[name="data"]');
    date.min = scheduleDateKey(new Date());
    row.querySelector('[data-remove-time]').addEventListener('click', () => {
      row.remove();
      updateTimeControls();
      addTime.focus();
    });
    times.append(row);
    updateTimeControls();
    if (focus) date.focus();
  }

  appendTime();
  addTime.addEventListener('click', () => appendTime(true));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (fields.disabled || !form.reportValidity()) return;
    const formData = new FormData(form);
    const doctor = String(formData.get('profissional')).trim();
    if (doctor.length < 3) {
      statusMessage(result, 'Informe o nome completo do profissional.', 'error');
      document.getElementById('publish-professional').focus();
      return;
    }
    const clockTimes = formData.getAll('hora');
    const scheduledTimes = formData.getAll('data').map((day, index) => `${day}T${clockTimes[index]}`);
    if (new Set(scheduledTimes).size !== scheduledTimes.length) {
      statusMessage(result, 'Remova os horários repetidos antes de publicar.', 'error');
      return;
    }

    fields.disabled = true;
    statusMessage(result, 'Publicando horários…');
    const { data: count, error } = await supabaseClient.rpc('publicar_consultas', {
      p_especialidade_id: formData.get('especialidade'),
      p_profissional: doctor,
      p_unidade_id: formData.get('unidade'),
      p_horarios: scheduledTimes,
      p_vagas: Number(formData.get('vagas'))
    });
    fields.disabled = false;
    if (error) {
      statusMessage(result, error.code === '23505' ? 'Já existe uma consulta desse profissional em um dos horários informados.' : safeError(error), 'error');
      return;
    }
    times.replaceChildren();
    appendTime();
    statusMessage(result, count === 1 ? 'Horário publicado e disponível para agendamento.' : `${count} horários publicados e disponíveis para agendamento.`, 'success');
  });
}

function registerOperatorEditForm() {
  const form = document.getElementById('operator-edit-form');
  const dialog = document.getElementById('operator-edit-dialog');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!activeOperatorEdit || !form.reportValidity()) return;
    const definition = operatorDefinitions[activeOperatorEdit.kind];
    const data = new FormData(form);
    const changes = {};
    definition.fields.forEach(([name, , type]) => {
      const field = form.elements.namedItem(name);
      if (type === 'checkbox') changes[name] = Boolean(field.checked);
      else if (type === 'number') changes[name] = Number(data.get(name));
      else changes[name] = String(data.get(name) || '').trim() || null;
    });
    const save = form.querySelector('button[type="submit"]');
    save.disabled = true;
    const result = document.getElementById('operator-edit-result');
    statusMessage(result, 'Salvando alterações…');
    const { error, data: updated } = await supabaseClient.from(definition.table).update(changes)
      .eq('id', activeOperatorEdit.id).select('id').maybeSingle();
    save.disabled = false;
    if (error || !updated) {
      statusMessage(result, safeError(error || { code: 'P0002' }), 'error');
      return;
    }
    dialog.close();
    await loadOperatorDashboard();
  });
  document.getElementById('operator-edit-close')?.addEventListener('click', () => dialog?.close());
}

document.addEventListener('DOMContentLoaded', async () => {
  const isOperatorPage = operatorPages.has(currentPage);
  if (!isOperatorPage && !userPages.has(currentPage)) return;
  const loginPage = isOperatorPage ? 'acesso.html' : `conta.html?next=${encodeURIComponent(currentPage)}`;
  if (!await protectCurrentPage(isOperatorPage ? 'operator' : 'user', loginPage)) return;
  registerLogoutButtons(isOperatorPage ? 'acesso.html' : 'conta.html');
  if (currentPage === 'minha-conta.html') await initializeMyAccount();
  if (currentPage === 'entrar-fila.html') await loadQueueCatalogs();
  if (currentPage === 'consultas.html') {
    const profileHint = document.getElementById('consultas-profile-hint');
    try {
      if (!await fetchMyProfile()) statusMessage(profileHint, 'Complete seu perfil em Minha conta antes de agendar uma consulta.');
    } catch { /* The booking function also checks for a profile. */ }
    listenForConsultationBookings();
    await loadTransportCapacity();
    await loadConsultations();
  }
  if (currentPage === 'operador.html') {
    registerOperatorEditForm();
    registerOperatorPublishForm();
    await loadOperatorDashboard();
  }
});
