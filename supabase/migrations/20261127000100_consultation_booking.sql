begin;

alter table public.consultas
  drop constraint consultas_especialidade_id_data_hora_key,
  add constraint consultas_profissional_id_data_hora_key unique (profissional_id, data_hora);

create unique index profissionais_saude_nome_ci_idx on public.profissionais_saude (lower(nome));

alter table public.solicitacoes_consulta
  drop constraint solicitacoes_consulta_status_check,
  add constraint solicitacoes_consulta_status_check check (status in ('solicitada', 'agendada', 'cancelada'));

create unique index solicitacoes_consulta_agendada_unica_idx
  on public.solicitacoes_consulta (owner_id, consulta_id) where status = 'agendada';

-- Reservas e catálogo só mudam pelas operações autorizadas abaixo.
revoke insert, update, delete, truncate, references, trigger on public.consultas, public.profissionais_saude
  from public, anon, authenticated;
revoke insert, update on public.solicitacoes_consulta from public, anon, authenticated;
drop policy "Operadores atualizam pedidos de consulta" on public.solicitacoes_consulta;

-- As edições do painel não podem mudar identificadores ou vínculos entre registros.
revoke update on public.pacientes, public.inscricoes_fila, public.solicitacoes_transporte
  from public, anon, authenticated;
grant update (nome_completo, cpf, data_nascimento, telefone, email, cns, telefone_responsavel)
  on public.pacientes to authenticated;
grant update (urgencia, status, descricao) on public.inscricoes_fila to authenticated;
grant update (data, ponto_embarque, passageiros, area_rural, comunidade_rural)
  on public.solicitacoes_transporte to authenticated;

create function public.publicar_consultas(
  p_especialidade_id uuid,
  p_profissional text,
  p_unidade_id uuid,
  p_horarios timestamp without time zone[],
  p_vagas integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nome text := trim(regexp_replace(coalesce(p_profissional, ''), '[[:space:]]+', ' ', 'g'));
  v_profissional_id uuid;
  v_count integer;
begin
  if not public.is_operator() then
    raise exception 'Apenas operadores podem publicar horários.' using errcode = '42501';
  end if;
  if length(v_nome) not between 3 and 120 then
    raise exception 'Informe o nome do profissional com 3 a 120 caracteres.' using errcode = '22023';
  end if;
  if p_vagas is null or p_vagas not between 1 and 100 then
    raise exception 'Informe entre 1 e 100 vagas por horário.' using errcode = '22023';
  end if;
  if p_horarios is null or cardinality(p_horarios) not between 1 and 30 then
    raise exception 'Informe de 1 a 30 horários.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_horarios) as h(entrada)
    where h.entrada is null or not isfinite(h.entrada)
      or (h.entrada at time zone 'America/Sao_Paulo') <= now()
  ) then
    raise exception 'Todos os horários precisam estar no futuro.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.especialidades where id = p_especialidade_id)
     or not exists (select 1 from public.unidades_saude where id = p_unidade_id) then
    raise exception 'Selecione uma especialidade e uma unidade válidas.' using errcode = '22023';
  end if;

  insert into public.profissionais_saude (nome) values (v_nome)
  on conflict (lower(nome)) do nothing;
  select id into strict v_profissional_id from public.profissionais_saude where lower(nome) = lower(v_nome);

  insert into public.consultas (especialidade_id, profissional_id, unidade_id, data_hora, vagas_disponiveis)
  select p_especialidade_id, v_profissional_id, p_unidade_id,
         h.entrada at time zone 'America/Sao_Paulo', p_vagas
  from unnest(p_horarios) as h(entrada)
  order by h.entrada;
  get diagnostics v_count = row_count;
  return v_count;
exception when unique_violation then
  raise exception 'Há um horário repetido ou já publicado para este profissional.' using errcode = '23505';
end;
$$;

-- O INSERT já passou pelo índice de reservas por conta antes de debitar a vaga.
-- O UPDATE condicional serializa a disputa pela última vaga na linha do horário.
create function public.sincronizar_vagas_consulta()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'agendada' then
      update public.consultas set vagas_disponiveis = vagas_disponiveis - 1
      where id = new.consulta_id and status = 'disponivel'
        and data_hora > now() and vagas_disponiveis > 0;
      if not found then
        raise exception 'Horário indisponível ou sem vagas.' using errcode = '22023';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.consulta_id is distinct from old.consulta_id then
      raise exception 'O horário de um registro existente é fixo.' using errcode = '22023';
    end if;
    if new.status = old.status then
      return new;
    end if;
    if new.status <> 'cancelada' or old.status not in ('solicitada', 'agendada') then
      raise exception 'Transição de agendamento inválida.' using errcode = '22023';
    end if;
    delete from public.solicitacoes_transporte where solicitacao_consulta_id = old.id;
  end if;

  -- Solicitações anteriores a esta migração nunca consumiram uma vaga.
  if old.status = 'agendada' then
    update public.consultas set vagas_disponiveis = vagas_disponiveis + 1
    where id = old.consulta_id;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger solicitacoes_consulta_sincronizam_vagas
after insert or update of status, consulta_id or delete on public.solicitacoes_consulta
for each row execute function public.sincronizar_vagas_consulta();

create function public.agendar_consulta(p_consulta_id uuid, p_transporte jsonb default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_data date;
  v_passageiros integer;
  v_disponiveis integer;
  v_ponto text;
  v_area_rural boolean;
  v_comunidade text;
  v_agendamento_id uuid;
begin
  if public.meu_papel() is distinct from 'user' then
    raise exception 'Apenas usuários podem agendar consultas.' using errcode = '42501';
  end if;
  perform 1 from public.perfis_usuarios where user_id = v_user_id for key share;
  if not found then
    raise exception 'Complete seu perfil antes de agendar uma consulta.' using errcode = 'P0002';
  end if;

  select (c.data_hora at time zone 'America/Sao_Paulo')::date into v_data
  from public.consultas c
  where c.id = p_consulta_id and c.status = 'disponivel' and c.data_hora > now();
  if not found then
    raise exception 'Horário indisponível ou sem vagas.' using errcode = '22023';
  end if;

  if p_transporte is not null and p_transporte <> 'null'::jsonb then
    if jsonb_typeof(p_transporte) <> 'object' or p_transporte->>'data' is distinct from v_data::text then
      raise exception 'A data do transporte deve corresponder à data da consulta.' using errcode = '22023';
    end if;
    if coalesce(p_transporte->>'passageiros', '') !~ '^[1-8]$' then
      raise exception 'Informe de 1 a 8 passageiros para o transporte.' using errcode = '22023';
    end if;
    v_passageiros := (p_transporte->>'passageiros')::integer;
    select capacidade - ocupados into v_disponiveis from public.capacidade_transporte where data = v_data;
    if v_disponiveis is null or v_passageiros > v_disponiveis then
      raise exception 'Não há capacidade para o transporte informado.' using errcode = '22023';
    end if;
    v_ponto := nullif(trim(p_transporte->>'ponto_embarque'), '');
    v_area_rural := coalesce((p_transporte->>'area_rural')::boolean, false);
    v_comunidade := nullif(trim(p_transporte->>'comunidade_rural'), '');
    if v_ponto is null or (v_area_rural and v_comunidade is null) then
      raise exception 'Informe o ponto de embarque e a comunidade quando a área for rural.' using errcode = '22023';
    end if;
  end if;

  insert into public.solicitacoes_consulta (owner_id, consulta_id, status)
  values (v_user_id, p_consulta_id, 'agendada') returning id into v_agendamento_id;

  if v_passageiros is not null then
    insert into public.solicitacoes_transporte (
      owner_id, solicitacao_consulta_id, data, ponto_embarque, area_rural, comunidade_rural, passageiros
    ) values (
      v_user_id, v_agendamento_id, v_data, v_ponto, v_area_rural, v_comunidade, v_passageiros
    );
  end if;
  return v_agendamento_id;
end;
$$;

create or replace function public.cancelar_solicitacao_consulta(p_solicitacao_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := public.meu_papel();
begin
  if v_role is null or v_role not in ('user', 'operator') then
    raise exception 'Acesso restrito.' using errcode = '42501';
  end if;
  update public.solicitacoes_consulta set status = 'cancelada'
  where id = p_solicitacao_id and status in ('solicitada', 'agendada')
    and (v_role = 'operator' or owner_id = auth.uid());
  if not found then
    raise exception 'Registro não encontrado ou já cancelado.' using errcode = 'P0002';
  end if;
end;
$$;

-- O fluxo anterior gerava pedidos sem reservar vaga. O histórico permanece legível.
revoke all on function public.registrar_solicitacao_consulta(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.sincronizar_vagas_consulta() from public, anon, authenticated;
revoke all on function public.publicar_consultas(uuid, text, uuid, timestamp without time zone[], integer) from public, anon, authenticated;
revoke all on function public.agendar_consulta(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.cancelar_solicitacao_consulta(uuid) from public, anon, authenticated;
grant execute on function public.publicar_consultas(uuid, text, uuid, timestamp without time zone[], integer) to authenticated;
grant execute on function public.agendar_consulta(uuid, jsonb) to authenticated;
grant execute on function public.cancelar_solicitacao_consulta(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
