-- Ponte DANOVA ↔ agente da Abacus (WhatsApp, chat do site e e-mail).
-- O agente chama a função agente-abacus com a chave "abacus" (hash em privado.tokens_internos; o texto só aparece
-- uma vez no CRM, na hora de gerar). Ele consulta imóveis e planos, registra leads e conversas e cria e-mails
-- como RASCUNHO para aprovação na Central de E-mails (nada sai sem aprovação).

-- 1) Planos / serviços da DANOVA (preços que o agente pode informar)
create table if not exists public.planos_danova (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(trim(nome)) between 2 and 120),
  descricao text check (length(descricao) <= 2000),
  preco numeric(14,2) check (preco is null or preco >= 0),
  moeda text not null default 'USD' check (moeda in ('USD','BRL','EUR')),
  periodicidade text not null default 'único' check (periodicidade in ('único','mensal','anual','sob consulta')),
  publico text check (length(publico) <= 200),
  ativo boolean not null default true,
  ordem integer not null default 0,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.planos_danova enable row level security;
drop policy if exists planos_ler on public.planos_danova;
create policy planos_ler on public.planos_danova for select to authenticated using (privado.eh_equipe());
drop policy if exists planos_admin on public.planos_danova;
create policy planos_admin on public.planos_danova for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());
grant select, insert, update, delete on public.planos_danova to authenticated;

-- 2) Registro de tudo o que o agente faz (auditoria + limite de uso)
create table if not exists public.agente_abacus_log (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  acao text not null,
  canal text,
  lead_id uuid references public.leads(id) on delete set null,
  ok boolean not null default true,
  resumo text
);
create index if not exists agente_abacus_log_data_idx on public.agente_abacus_log(criado_em desc);
alter table public.agente_abacus_log enable row level security;
drop policy if exists abacus_log_admin on public.agente_abacus_log;
create policy abacus_log_admin on public.agente_abacus_log for select to authenticated using (privado.eh_admin());
grant select on public.agente_abacus_log to authenticated;

-- 3) Status da chave para o CRM (só diz se existe e quando foi criada; nunca o valor)
create or replace function public.abacus_chave_status()
returns jsonb language sql security definer set search_path to '' as $$
  select case when privado.eh_admin() then
    jsonb_build_object('existe', exists (select 1 from privado.tokens_internos where nome = 'abacus'),
                       'criada_em', (select criado_em from privado.tokens_internos where nome = 'abacus'),
                       'chamadas_24h', (select count(*) from public.agente_abacus_log where criado_em > now() - interval '24 hours'))
  else null end $$;
revoke all on function public.abacus_chave_status() from public, anon;
grant execute on function public.abacus_chave_status() to authenticated;
