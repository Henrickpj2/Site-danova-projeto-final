-- DANOVA Performance (Marketing Intelligence) — análise consultiva em modo APROVAÇÃO.
-- Gera diagnósticos e recomendações a partir das métricas já sincronizadas (meta_insights), com período,
-- números usados, justificativa, impacto esperado e confiança. Nada é alterado na Meta: aprovar só registra a decisão.

create table if not exists public.mi_recomendacoes (
  id uuid primary key default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  conta_anuncio text not null,                 -- id da conta de anúncios (sem act_)
  conta_id uuid references public.contas(id) on delete set null,
  campanha_id text,
  campanha text,
  regra text not null,
  titulo text not null,
  diagnostico text not null,
  recomendacao text not null,
  impacto_esperado text,
  confianca text not null check (confianca in ('alta','media','baixa')),
  dados jsonb not null default '{}'::jsonb,    -- período, métricas atuais/anteriores, moeda
  origem text not null default 'regras' check (origem in ('regras','ia')),
  status text not null default 'pending_approval' check (status in ('pending_approval','aprovada','rejeitada','arquivada','substituida')),
  decidido_por uuid,
  decidido_por_nome text,
  decidido_em timestamptz,
  comentario text check (length(comentario) <= 1000)
);
create index if not exists mi_recomendacoes_conta_idx on public.mi_recomendacoes(conta_anuncio, criado_em desc);
alter table public.mi_recomendacoes enable row level security;
drop policy if exists mi_rec_ver on public.mi_recomendacoes;
create policy mi_rec_ver on public.mi_recomendacoes for select to authenticated
  using ((select privado.eh_admin()) or conta_anuncio in (select privado.contas_anuncio_minhas()));
grant select on public.mi_recomendacoes to authenticated;   -- escrita só pelas funções abaixo

-- Gera (ou regenera) o diagnóstico de uma conta: compara os últimos p_dias com os p_dias anteriores.
create or replace function privado.br(n numeric) returns text language sql immutable set search_path to '' as $$ select replace(n::text, '.', ',') $$;

create or replace function public.mi_gerar_diagnostico(p_conta_anuncio text, p_dias integer default 14)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_conta text := regexp_replace(coalesce(p_conta_anuncio,''), '\D', '', 'g');
  v_dias int := greatest(7, least(coalesce(p_dias,14), 60));
  v_fim date; v_ini date; v_ini_ant date; v_moeda text; v_cliente uuid; v_n int := 0;
  v_conta_cpl numeric; r record;
begin
  if not (privado.eh_admin() or v_conta in (select privado.contas_anuncio_minhas())) then raise exception 'sem_acesso'; end if;
  select max(data), max(moeda) into v_fim, v_moeda from public.meta_insights where conta_anuncio = v_conta;
  select conta_id into v_cliente from public.contas_anuncio where plataforma = 'meta' and conta_externa = v_conta limit 1;
  if v_fim is null then return jsonb_build_object('ok', false, 'erro', 'sem_dados', 'mensagem', 'Esta conta ainda não tem métricas sincronizadas.'); end if;
  v_ini := v_fim - (v_dias - 1); v_ini_ant := v_ini - v_dias;

  update public.mi_recomendacoes set status = 'substituida' where conta_anuncio = v_conta and status = 'pending_approval';

  -- R0: dados parados (fato objetivo, não estimativa)
  if v_fim < current_date - 3 then
    insert into public.mi_recomendacoes(conta_anuncio, conta_id, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
    values (v_conta, v_cliente, 'sem_dados_recentes', 'Sem métricas desde ' || to_char(v_fim, 'DD/MM/YYYY'),
      'O último dia com investimento registrado é ' || to_char(v_fim, 'DD/MM/YYYY') || ' (' || (current_date - v_fim) || ' dias atrás). Isso indica campanhas pausadas, sem verba ou falha de sincronização.',
      'Confirmar no Gerenciador de Anúncios se as campanhas estão pausadas ou sem saldo. Se estiverem ativas, verificar o acesso da DANOVA à conta e rodar "Buscar agora".',
      'Evitar decisões com dados desatualizados.', 'alta',
      jsonb_build_object('ultimo_dia', v_fim, 'dias_sem_dados', current_date - v_fim));
    v_n := v_n + 1;
  end if;

  select case when sum(leads) > 0 then sum(custo)/sum(leads) end into v_conta_cpl
    from public.meta_insights where conta_anuncio = v_conta and data between v_ini and v_fim;

  for r in
    with base as (
      select campanha_id, max(campanha) campanha,
             sum(custo) filter (where data between v_ini and v_fim) custo,
             sum(impressoes) filter (where data between v_ini and v_fim) imp,
             sum(cliques) filter (where data between v_ini and v_fim) cli,
             sum(leads) filter (where data between v_ini and v_fim) leads,
             sum(custo) filter (where data between v_ini_ant and v_ini - 1) custo_a,
             sum(impressoes) filter (where data between v_ini_ant and v_ini - 1) imp_a,
             sum(cliques) filter (where data between v_ini_ant and v_ini - 1) cli_a,
             sum(leads) filter (where data between v_ini_ant and v_ini - 1) leads_a
        from public.meta_insights where conta_anuncio = v_conta and data between v_ini_ant and v_fim and campanha_id is not null
       group by campanha_id)
    select *, (select sum(custo) from base) custo_total from base where coalesce(custo,0) > 0
  loop
    -- R1: investimento sem leads
    if coalesce(r.leads,0) = 0 and r.custo >= greatest(50, 0.10 * r.custo_total) then
      insert into public.mi_recomendacoes(conta_anuncio, conta_id, campanha_id, campanha, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
      values (v_conta, v_cliente, r.campanha_id, r.campanha, 'gasto_sem_leads', 'Investimento sem leads: ' || r.campanha,
        'Nos últimos ' || v_dias || ' dias a campanha investiu ' || privado.br(round(r.custo,2)) || ' ' || coalesce(v_moeda,'') || ' (' || round(100*r.custo/nullif(r.custo_total,0)) || '% da conta) sem gerar leads.',
        'Revisar objetivo, público e criativos. Se o objetivo for captação, considerar pausar e realocar a verba para campanhas que geram leads.',
        'Reduzir desperdício de até ' || privado.br(round(r.custo,2)) || ' ' || coalesce(v_moeda,'') || ' por período.', 'media',
        jsonb_build_object('periodo', jsonb_build_array(v_ini, v_fim), 'custo', r.custo, 'leads', 0, 'cliques', r.cli, 'impressoes', r.imp, 'moeda', v_moeda));
      v_n := v_n + 1;
    end if;
    -- R2: custo por lead subiu
    if coalesce(r.leads,0) >= 3 and coalesce(r.leads_a,0) >= 3 and (r.custo/r.leads) > 1.3 * (r.custo_a/r.leads_a) then
      insert into public.mi_recomendacoes(conta_anuncio, conta_id, campanha_id, campanha, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
      values (v_conta, v_cliente, r.campanha_id, r.campanha, 'cpl_subiu', 'Custo por lead subiu: ' || r.campanha,
        'O custo por lead passou de ' || privado.br(round(r.custo_a/r.leads_a,2)) || ' para ' || privado.br(round(r.custo/r.leads,2)) || ' ' || coalesce(v_moeda,'') || ' (+' || round(100*((r.custo/r.leads)/(r.custo_a/r.leads_a)-1)) || '%) comparando os dois períodos de ' || v_dias || ' dias.',
        'Verificar saturação de público e desgaste dos criativos; testar 2 a 3 criativos novos e revisar a segmentação antes de aumentar a verba.',
        'Voltar o custo por lead para perto de ' || privado.br(round(r.custo_a/r.leads_a,2)) || ' ' || coalesce(v_moeda,'') || '.', 'alta',
        jsonb_build_object('periodo', jsonb_build_array(v_ini, v_fim), 'periodo_anterior', jsonb_build_array(v_ini_ant, v_ini - 1), 'cpl', round(r.custo/r.leads,2), 'cpl_anterior', round(r.custo_a/r.leads_a,2), 'leads', r.leads, 'leads_anterior', r.leads_a, 'moeda', v_moeda));
      v_n := v_n + 1;
    end if;
    -- R3: CTR baixo
    if coalesce(r.imp,0) >= 2000 and (r.cli * 100.0 / r.imp) < 0.8 then
      insert into public.mi_recomendacoes(conta_anuncio, conta_id, campanha_id, campanha, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
      values (v_conta, v_cliente, r.campanha_id, r.campanha, 'ctr_baixo', 'Taxa de cliques baixa: ' || r.campanha,
        'CTR de ' || privado.br(round(r.cli * 100.0 / r.imp, 2)) || '% em ' || r.imp || ' impressões nos últimos ' || v_dias || ' dias (referência usada: abaixo de 0,8% merece revisão).',
        'Testar novos criativos (imagem/vídeo e primeira frase) e conferir se o público corresponde ao imóvel anunciado.',
        'Mais cliques pelo mesmo investimento.', 'media',
        jsonb_build_object('periodo', jsonb_build_array(v_ini, v_fim), 'ctr', round(r.cli * 100.0 / r.imp, 2), 'impressoes', r.imp, 'cliques', r.cli));
      v_n := v_n + 1;
    end if;
    -- R4: campanha eficiente (oportunidade)
    if coalesce(r.leads,0) >= 5 and v_conta_cpl is not null and (r.custo/r.leads) < 0.7 * v_conta_cpl then
      insert into public.mi_recomendacoes(conta_anuncio, conta_id, campanha_id, campanha, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
      values (v_conta, v_cliente, r.campanha_id, r.campanha, 'campanha_eficiente', 'Oportunidade de escala: ' || r.campanha,
        'Custo por lead de ' || privado.br(round(r.custo/r.leads,2)) || ' ' || coalesce(v_moeda,'') || ', ' || round(100*(1-(r.custo/r.leads)/v_conta_cpl)) || '% abaixo da média da conta (' || privado.br(round(v_conta_cpl,2)) || '), com ' || r.leads || ' leads no período.',
        'Avaliar aumento gradual de verba (até 20% a cada 3–4 dias), acompanhando se o custo por lead se mantém.',
        'Mais leads com custo próximo ao atual (não garantido; o custo pode subir com a escala).', 'media',
        jsonb_build_object('periodo', jsonb_build_array(v_ini, v_fim), 'cpl', round(r.custo/r.leads,2), 'cpl_conta', round(v_conta_cpl,2), 'leads', r.leads, 'moeda', v_moeda));
      v_n := v_n + 1;
    end if;
    -- R5: CPM disparou
    if coalesce(r.imp,0) >= 2000 and coalesce(r.imp_a,0) >= 2000 and (r.custo*1000/r.imp) > 1.4 * (r.custo_a*1000/r.imp_a) then
      insert into public.mi_recomendacoes(conta_anuncio, conta_id, campanha_id, campanha, regra, titulo, diagnostico, recomendacao, impacto_esperado, confianca, dados)
      values (v_conta, v_cliente, r.campanha_id, r.campanha, 'cpm_subiu', 'Custo por mil impressões subiu: ' || r.campanha,
        'CPM passou de ' || privado.br(round(r.custo_a*1000/r.imp_a,2)) || ' para ' || privado.br(round(r.custo*1000/r.imp,2)) || ' ' || coalesce(v_moeda,'') || ' entre os dois períodos.',
        'Pode ser concorrência no leilão ou público pequeno/saturado. Considerar ampliar o público ou renovar criativos.',
        'Reduzir o custo de alcance.', 'baixa',
        jsonb_build_object('periodo', jsonb_build_array(v_ini, v_fim), 'cpm', round(r.custo*1000/r.imp,2), 'cpm_anterior', round(r.custo_a*1000/r.imp_a,2), 'moeda', v_moeda));
      v_n := v_n + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'recomendacoes', v_n, 'periodo', jsonb_build_array(v_ini, v_fim), 'ultimo_dia_com_dados', v_fim, 'moeda', v_moeda);
end $$;
revoke all on function public.mi_gerar_diagnostico(text, integer) from public, anon;
grant execute on function public.mi_gerar_diagnostico(text, integer) to authenticated;

-- Registra a decisão humana. NÃO chama a Meta.
create or replace function public.mi_decidir_recomendacao(p_id uuid, p_decisao text, p_comentario text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v record; v_nome text;
begin
  if p_decisao not in ('aprovada','rejeitada','arquivada') then raise exception 'decisao_invalida'; end if;
  select * into v from public.mi_recomendacoes where id = p_id;
  if not found then raise exception 'nao_encontrada'; end if;
  if not (privado.eh_admin() or v.conta_anuncio in (select privado.contas_anuncio_minhas())) then raise exception 'sem_acesso'; end if;
  if v.status <> 'pending_approval' then raise exception 'ja_decidida'; end if;
  select nome into v_nome from public.membros where id = auth.uid();
  update public.mi_recomendacoes set status = p_decisao, decidido_por = auth.uid(), decidido_por_nome = v_nome, decidido_em = now(),
         comentario = nullif(left(trim(coalesce(p_comentario,'')), 1000), '') where id = p_id;
  return jsonb_build_object('ok', true, 'status', p_decisao);
end $$;
revoke all on function public.mi_decidir_recomendacao(uuid, text, text) from public, anon;
grant execute on function public.mi_decidir_recomendacao(uuid, text, text) to authenticated;

-- Consistência: quando o integrador sincroniza com sucesso, some o erro antigo "meta_nao_configurado"
-- (sobra do botão antigo), para o painel não confundir "conectada" com "falha".
create or replace function privado.ca_limpar_erro_antigo() returns trigger language plpgsql set search_path to '' as $$
begin
  if new.ultima_sync is distinct from old.ultima_sync and new.situacao = 'conectada' and new.ultimo_erro = 'meta_nao_configurado' then
    new.ultimo_erro := null;
  end if;
  return new;
end $$;
drop trigger if exists ca_limpar_erro_antigo on public.contas_anuncio;
create trigger ca_limpar_erro_antigo before update on public.contas_anuncio for each row execute function privado.ca_limpar_erro_antigo();
update public.contas_anuncio set ultimo_erro = null where situacao = 'conectada' and ultimo_erro = 'meta_nao_configurado' and ultima_sync is not null;
