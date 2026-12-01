# DANOVA Performance AI — auditoria e melhorias aplicadas (30/11/2026)

Referência: "DANOVA PERFORMANCE AI — Plano de Implantação Técnica". Regra seguida: auditar o que existe e aplicar só o que falta. Não foi reconstruído nada, não foi apagado nada e nenhuma tabela foi renomeada.

## Stack real (difere do plano, de propósito)
- **Front-end:** site estático na Hostinger, com o CRM em `public_html/crm`, módulo `crm-marketing.js`. A publicação é automática por GitHub Action (FTPS).
- **Back-end:** Supabase Edge Functions (Deno), no lugar de Node/Express. São elas: `meta-mi` como núcleo, mais 11 funções públicas, `meta-integrador` para o caminho via Make, e `agente-abacus` / `danova-mcp`.
- **Banco:** projeto Supabase `oeylfwasqvbnybzrwtgf`, com RLS em todas as tabelas expostas.
- **Agendamento:** `pg_cron` no Supabase. Cada rotina tem um único dono, sem cron na Hostinger:
  - `meta-mi-sync`: a cada 30 minutos;
  - `meta-mi-tokens`: uma vez por dia;
  - `meta-integrador-diario` e `meta-integrador-semanal`.
- **Por que não houve migração para Node/Hostinger:** o plano pede "auditar e adaptar; não reconstruir sem necessidade". A arquitetura atual já cobre autenticação, RLS, segredos fora do navegador e cron com um único dono. Um servidor Node só acrescentaria custo e risco.

## 1. Pronto para produção
- **Autenticação:** Supabase Auth. O papel (admin, corretor ou construtora) é lido de `membros` no servidor. Nunca se confia no papel enviado pelo navegador.
- **RLS e isolamento entre clientes:** testado de novo em 30/11.
  - Um corretor não vê contas, métricas nem recomendações.
  - Um cliente vê apenas `conta_id` = a própria empresa.
- **Tokens Meta (caminho OAuth):** cifrados com AES-256-GCM. A chave fica só nas Secrets do Supabase, e `meta_connections` não pode ser lida pelo navegador.
- **OAuth:**
  - `state` aleatório de uso único, válido por 15 minutos;
  - validação por `debug_token` (app e `ads_read`);
  - renovação diária, com desconexão e revogação.
- **Sincronização:** idempotente, com chave única nas métricas diárias e trava por conta. Inclui paginação, retentativa com espera de 1s, 3s e 9s, pausa a partir de 90% do limite de uso e logs em `meta_sync_logs`. Os últimos 7 dias são reprocessados para acomodar ajustes de atribuição.
- **Métricas:** CPC, CPM, CTR, custo por lead e ROAS só quando há valor de conversão. O alcance não é somado entre dias ou campanhas.
- **Caminho via Make, em produção:**
  - conexões 12127294 e 12493948;
  - contas Rei da Platina, Domus Brickell, Maxximus (histórico de 2023/24) e João Morelo.

## 2. Precisava de correção (corrigido em 30/11)
| Item do plano | Situação anterior | Correção |
|---|---|---|
| "Não executar alterações em campanhas nesta versão" (§2, §7) | A aba Gerenciamento e a ação `manage_campaign` existiam (só para admin, exigindo `ads_management`) | **Modo somente leitura por padrão.** A aba some do CRM e o servidor recusa escrita (`gestao_desativada`). O OAuth nunca pede `ads_management`. Para ligar depois da aprovação da Meta: secret `MI_GESTAO_ATIVA=true` e `miGestaoAtiva: true` em `crm-config.js`. |
| "Diferenciar zero real, dado indisponível e falha de sincronização" (§9) | Contas conectadas mostravam o erro antigo `meta_nao_configurado` | Um gatilho limpa o erro antigo quando a sincronização dá certo. A aba Análises IA mostra **Dados reais / Sem dados / Falha de sincronização** e o último dia com investimento. |
| "Exibir moeda, fuso, janela de atribuição e última sincronização" (§9) | Parcial | Exibidos na aba Análises IA. |
| `.gitignore` de segredos (§6) | Só cobria `node_modules`, `.DS_Store` e `*.log` | Passa a cobrir `.env`, `.env.*` (menos `.env.example`), `*.pem`, `*.key` e `supabase/.temp/`. |

## 3. Ausente → implementado
**IA consultiva em modo aprovação (§10)**
- **Tabela `mi_recomendacoes`:** guarda diagnóstico, recomendação, impacto esperado, confiança, período, números usados e status `pending_approval` / `aprovada` / `rejeitada` / `arquivada`. A decisão registra quem decidiu, quando e o comentário.
- **`mi_gerar_diagnostico(conta, dias)`:** compara os últimos N dias com os N anteriores, usando apenas dados já sincronizados. Regras:
  - sem dados recentes;
  - investimento sem leads;
  - custo por lead subiu mais de 30%;
  - CTR abaixo de 0,8% com pelo menos 2 mil impressões;
  - campanha eficiente, com custo por lead 30% abaixo da média;
  - CPM subiu mais de 40%.
- **`mi_decidir_recomendacao`:** registra a decisão e **não chama a Meta**.
- **Permissões:** admin, ou o cliente dono da conta. O corretor é bloqueado, o que foi testado.
- **CRM:** aba **Análises IA** no Marketing Intelligence, para admin e para cliente.
- **Texto por IA:** hoje as recomendações saem de regras sobre os dados reais (`origem = 'regras'`). Quando houver chave de IA (`ABACUS_API_KEY` ou `ANTHROPIC_API_KEY`), dá para acrescentar um texto gerado por IA (`origem = 'ia'`) sobre esses mesmos números.

## 4. Pendências externas (não dependem de código)
- O OAuth próprio continua **bloqueado pela Meta**: a conta de desenvolvedor do Luiz está restrita, com "Aplicativo inativo" e "API access blocked". É preciso pedir análise no Business Support Home.
- Subdomínio `performance.danova-ai.com`: é opcional. Hoje o painel fica em `danova-ai.com/crm/#marketing`. Se quiser o subdomínio, basta criar o subdomínio na Hostinger com redirecionamento para esse endereço.
- O painel "Visão geral" do Marketing Intelligence lê `meta_insights_daily`, que é alimentada pelo OAuth e ainda está vazia. As métricas reais via Make aparecem em **Meus anúncios** e são usadas pela aba **Análises IA**.

## 5. Testes executados (30/11)
- **Diagnóstico com dados reais:**
  - Rei da Platina (30 dias): 4 recomendações, entre elas custo por lead de R$ 4,75 → R$ 11,34 (+139%) e CTR de 0,44%.
  - Domus (14 dias): 2 recomendações.
  - Maxximus: 1 recomendação, "sem dados desde 21/02/2024".
- **Isolamento:**
  - corretor: 0 recomendações visíveis, e a tentativa de gerar é bloqueada;
  - admin: gera e decide, com nome e comentário gravados.
- **Escrita na Meta:** bloqueada no servidor, sem o secret `MI_GESTAO_ATIVA`.
