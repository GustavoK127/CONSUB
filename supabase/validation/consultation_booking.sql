-- Execute o arquivo inteiro como postgres depois das migrações e do seed de catálogo.
-- O roteiro cria duas contas sintéticas e reverte todos os dados no final.
begin;

do $validation$
declare
  user_a uuid := gen_random_uuid();
  user_b uuid := gen_random_uuid();
  operator_id uuid;
  specialty_id uuid;
  unit_id uuid;
  test_day date;
  late_slot timestamp;
  early_slot timestamp;
  repeat_slot timestamp;
  professional_name text := 'Profissional Teste ' || gen_random_uuid()::text;
  late_slot_id uuid;
  early_slot_id uuid;
  repeat_slot_id uuid;
  booking_id uuid;
  legacy_id uuid;
  transport jsonb;
begin
  select user_id into operator_id from public.user_roles where role = 'operator' order by user_id limit 1;
  select id into specialty_id from public.especialidades order by id limit 1;
  select id into unit_id from public.unidades_saude order by id limit 1;
  if operator_id is null or specialty_id is null or unit_id is null then
    raise exception 'FAIL: run with an operator and the specialty and unit catalogs';
  end if;

  select d.day::date into strict test_day
    from generate_series(current_date + 60, current_date + 120, interval '1 day') as d(day)
    where not exists (select 1 from public.capacidade_transporte where data = d.day::date)
    order by d.day limit 1;
  late_slot := test_day + time '22:30';
  early_slot := test_day + time '08:00';
  repeat_slot := test_day + time '09:00';
  transport := jsonb_build_object('data', test_day, 'passageiros', 1, 'ponto_embarque', 'Ponto Teste');
  insert into public.capacidade_transporte (data, capacidade, ocupados) values (test_day, 2, 1);

  insert into auth.users (id, email, raw_user_meta_data) values
    (user_a, 'consub-booking-a-' || user_a::text || '@example.invalid', '{"role":"operator"}'),
    (user_b, 'consub-booking-b-' || user_b::text || '@example.invalid', '{"role":"operator"}');
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin
    perform public.publicar_consultas(specialty_id, professional_name, unit_id, array[late_slot], 1);
    raise exception 'FAIL: anonymous publication';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.agendar_consulta(gen_random_uuid());
    raise exception 'FAIL: anonymous booking';
  exception when insufficient_privilege then null;
  end;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', user_a::text, true);
  if public.meu_papel() is distinct from 'user' or public.is_operator() then
    raise exception 'FAIL: synthetic user obtained operator role';
  end if;
  begin
    perform public.publicar_consultas(specialty_id, professional_name, unit_id, array[late_slot], 1);
    raise exception 'FAIL: user publication';
  exception when insufficient_privilege then null;
  end;
  perform public.criar_meu_perfil(jsonb_build_object(
    'nome_completo', 'Paciente Teste A', 'cpf', '00000000201',
    'data_nascimento', '1990-01-01', 'telefone', '00000000201'
  ));
  perform set_config('request.jwt.claim.sub', user_b::text, true);
  if public.meu_papel() is distinct from 'user' then
    raise exception 'FAIL: second synthetic user role';
  end if;
  perform public.criar_meu_perfil(jsonb_build_object(
    'nome_completo', 'Paciente Teste B', 'cpf', '00000000202',
    'data_nascimento', '1991-02-02', 'telefone', '00000000202'
  ));

  perform set_config('request.jwt.claim.sub', operator_id::text, true);
  if public.meu_papel() is distinct from 'operator' or not public.is_operator() then
    raise exception 'FAIL: operator role';
  end if;
  if public.publicar_consultas(specialty_id, professional_name, unit_id, array[late_slot, early_slot], 1) <> 2
     or public.publicar_consultas(specialty_id, lower(professional_name), unit_id, array[repeat_slot], 2) <> 1 then
    raise exception 'FAIL: operator publication';
  end if;
  select c.id into strict late_slot_id from public.consultas c
    join public.profissionais_saude p on p.id = c.profissional_id
    where p.nome = professional_name and c.data_hora = late_slot at time zone 'America/Sao_Paulo';
  select c.id into strict early_slot_id from public.consultas c
    join public.profissionais_saude p on p.id = c.profissional_id
    where p.nome = professional_name and c.data_hora = early_slot at time zone 'America/Sao_Paulo';
  select c.id into strict repeat_slot_id from public.consultas c
    join public.profissionais_saude p on p.id = c.profissional_id
    where p.nome = professional_name and c.data_hora = repeat_slot at time zone 'America/Sao_Paulo';
  begin
    perform public.publicar_consultas(specialty_id, lower(professional_name), unit_id, array[late_slot], 1);
    raise exception 'FAIL: duplicate professional timeslot';
  exception when unique_violation then null;
  end;
  begin
    perform public.agendar_consulta(late_slot_id);
    raise exception 'FAIL: operator booking as user';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.consultas set vagas_disponiveis = 99 where id = late_slot_id;
    raise exception 'FAIL: operator directly changes availability';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', user_a::text, true);
  if (select vagas_disponiveis from public.consultas where id = late_slot_id) is distinct from 1 then
    raise exception 'FAIL: published slot is not available to the user';
  end if;
  begin
    update public.consultas set vagas_disponiveis = 99 where id = late_slot_id;
    raise exception 'FAIL: user directly changes availability';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.registrar_solicitacao_consulta(late_slot_id, null);
    raise exception 'FAIL: legacy request entry point still available';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.agendar_consulta(late_slot_id, transport || jsonb_build_object('data', test_day + 1));
    raise exception 'FAIL: UTC day accepted as local transport day';
  exception when invalid_parameter_value then null;
  end;
  booking_id := public.agendar_consulta(late_slot_id, transport);
  if (select status from public.solicitacoes_consulta where id = booking_id) is distinct from 'agendada'
     or (select data from public.solicitacoes_transporte where solicitacao_consulta_id = booking_id) is distinct from test_day
     or (select vagas_disponiveis from public.consultas where id = late_slot_id) is distinct from 0
     or (select ocupados from public.capacidade_transporte where data = test_day) is distinct from 1 then
    raise exception 'FAIL: booking, local transport date, or capacity';
  end if;
  begin
    update public.solicitacoes_consulta set status = 'cancelada' where id = booking_id;
    raise exception 'FAIL: direct user booking update';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', user_b::text, true);
  if exists (select 1 from public.solicitacoes_consulta where id = booking_id) then
    raise exception 'FAIL: user B can see user A booking';
  end if;
  begin
    perform public.agendar_consulta(late_slot_id);
    raise exception 'FAIL: sold out slot can be booked';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cancelar_solicitacao_consulta(booking_id);
    raise exception 'FAIL: user can cancel someone else''s booking';
  exception when no_data_found then null;
  end;

  perform set_config('request.jwt.claim.sub', user_a::text, true);
  perform public.cancelar_solicitacao_consulta(booking_id);
  if (select status from public.solicitacoes_consulta where id = booking_id) is distinct from 'cancelada'
     or exists (select 1 from public.solicitacoes_transporte where solicitacao_consulta_id = booking_id) then
    raise exception 'FAIL: user cancellation does not remove linked transport';
  end if;
  begin
    perform public.cancelar_solicitacao_consulta(booking_id);
    raise exception 'FAIL: user can cancel twice';
  exception when no_data_found then null;
  end;
  if (select vagas_disponiveis from public.consultas where id = late_slot_id) is distinct from 1 then
    raise exception 'FAIL: user cancellation must return exactly one vacancy';
  end if;

  booking_id := public.agendar_consulta(repeat_slot_id);
  begin
    perform public.agendar_consulta(repeat_slot_id);
    raise exception 'FAIL: repeated booking with vacancy remaining';
  exception when unique_violation then null;
  end;
  if (select vagas_disponiveis from public.consultas where id = repeat_slot_id) is distinct from 1 then
    raise exception 'FAIL: repeated booking changed availability';
  end if;

  perform set_config('request.jwt.claim.sub', operator_id::text, true);
  begin
    update public.solicitacoes_consulta set status = 'cancelada' where id = booking_id;
    raise exception 'FAIL: direct operator booking update';
  exception when insufficient_privilege then null;
  end;
  perform public.cancelar_solicitacao_consulta(booking_id);
  if (select status from public.solicitacoes_consulta where id = booking_id) is distinct from 'cancelada' then
    raise exception 'FAIL: operator cancellation';
  end if;
  begin
    perform public.cancelar_solicitacao_consulta(booking_id);
    raise exception 'FAIL: operator can cancel twice';
  exception when no_data_found then null;
  end;
  delete from public.solicitacoes_consulta where id = booking_id;
  if not found or (select vagas_disponiveis from public.consultas where id = repeat_slot_id) is distinct from 2 then
    raise exception 'FAIL: cancelling then deleting must return only one vacancy';
  end if;

  perform set_config('request.jwt.claim.sub', user_b::text, true);
  booking_id := public.agendar_consulta(late_slot_id, transport);
  perform set_config('request.jwt.claim.sub', operator_id::text, true);
  delete from public.solicitacoes_consulta where id = booking_id;
  if not found or exists (select 1 from public.solicitacoes_transporte where solicitacao_consulta_id = booking_id)
     or (select vagas_disponiveis from public.consultas where id = late_slot_id) is distinct from 1 then
    raise exception 'FAIL: operator delete must return one vacancy and remove transport';
  end if;

  execute 'reset role';
  insert into public.solicitacoes_consulta (owner_id, consulta_id, status)
  values (user_a, early_slot_id, 'solicitada') returning id into legacy_id;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', user_a::text, true);
  perform public.cancelar_solicitacao_consulta(legacy_id);
  if (select status from public.solicitacoes_consulta where id = legacy_id) is distinct from 'cancelada'
     or (select vagas_disponiveis from public.consultas where id = early_slot_id) is distinct from 1 then
    raise exception 'FAIL: historical request cancellation changed availability';
  end if;
  perform set_config('request.jwt.claim.sub', user_b::text, true);
  booking_id := public.agendar_consulta(early_slot_id);
  execute 'reset role';
  delete from auth.users where id = user_b;
  if exists (select 1 from public.solicitacoes_consulta where id = booking_id)
     or (select vagas_disponiveis from public.consultas where id = early_slot_id) is distinct from 1 then
    raise exception 'FAIL: account deletion cascade must return one vacancy';
  end if;
end;
$validation$;

rollback;
select 'PASS: publication, role boundaries, booking and cancellation, transport date, vacancy recovery, and legacy request history' as validation_result;
