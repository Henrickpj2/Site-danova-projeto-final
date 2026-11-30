// danova AI — ponte com o agente da Abacus (WhatsApp, chat do site e e-mail).
// O agente chama POST /functions/v1/agente-abacus com o cabeçalho  x-api-key: <chave gerada no CRM>
// e o corpo JSON { "acao": "...", ...campos }  (a ação também pode vir em ?acao= ou no caminho: /agente-abacus/buscar_imoveis).
// Ações: buscar_imoveis · listar_planos · buscar_lead · registrar_lead · registrar_conversa · enviar_email · pedir_humano
// Regras: e-mails viram RASCUNHO na Central de E-mails (aprovação humana); nada de dados de outros clientes;
// tudo fica registrado em agente_abacus_log e na linha do tempo do lead.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-api-key, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CANAIS = ["whatsapp", "chat_site", "email", "outro"];
const NOME_CANAL: Record<string, string> = { whatsapp: "WhatsApp", chat_site: "chat do site", email: "e-mail", outro: "outro canal" };
// deno-lint-ignore no-explicit-any
type Db = any; type Row = Record<string, any>;

const txt = (v: unknown, max: number) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");
const digitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const canalDe = (v: unknown) => { const c = txt(v, 20).toLowerCase().replace(/[\s-]/g, "_"); return CANAIS.includes(c) ? c : c === "chat" || c === "site" ? "chat_site" : c === "zap" || c === "wpp" ? "whatsapp" : "outro"; };

async function log(db: Db, acao: string, canal: string | null, lead: string | null, ok: boolean, resumo: string) {
  await db.from("agente_abacus_log").insert({ acao, canal, lead_id: lead, ok, resumo: resumo.slice(0, 500) });
}

async function acharLead(db: Db, c: Row): Promise<Row | null> {
  const sel = "id, nome, email, telefone, etapa, empreendimento, proximo_contato, corretor_id";
  if (c.lead_id && /^[0-9a-f-]{36}$/i.test(String(c.lead_id))) {
    const { data } = await db.from("leads").select(sel).eq("id", String(c.lead_id)).maybeSingle();
    if (data) return data;
  }
  const email = txt(c.email, 200).toLowerCase();
  if (EMAIL.test(email)) {
    const { data } = await db.from("leads").select(sel).ilike("email", email.replace(/[%_\\]/g, "\\$&")).order("criado_em", { ascending: false }).limit(1);
    if (data?.length) return data[0];
  }
  const tel = digitos(c.telefone);
  if (tel.length >= 8) {
    const { data: id } = await db.rpc("abacus_achar_lead_tel", { p_tel: tel });
    if (id) { const { data } = await db.from("leads").select(sel).eq("id", id).maybeSingle(); if (data) return data; }
  }
  return null;
}

async function evento(db: Db, lead: string, tipo: "nota" | "contato", texto: string) {
  await db.from("lead_eventos").insert({ lead_id: lead, tipo, texto: texto.slice(0, 4000) });
}

async function criarOuAcharLead(db: Db, c: Row, canal: string): Promise<{ lead: Row; novo: boolean }> {
  const achado = await acharLead(db, c);
  if (achado) {
    // completa dados que faltam (sem sobrescrever o que o corretor já preencheu)
    const upd: Row = {};
    const nome = txt(c.nome, 200), email = txt(c.email, 200).toLowerCase(), tel = txt(c.telefone, 60);
    if (nome && !achado.nome) upd.nome = nome;
    if (EMAIL.test(email) && !achado.email) upd.email = email;
    if (tel && digitos(tel).length >= 8 && !achado.telefone) upd.telefone = tel;
    if (Object.keys(upd).length) await db.from("leads").update(upd).eq("id", achado.id);
    return { lead: { ...achado, ...upd }, novo: false };
  }
  const email = txt(c.email, 200), tel = txt(c.telefone, 60);
  if (!EMAIL.test(email) && digitos(tel).length < 8) throw new Error("informe email ou telefone do cliente");
  const { data: id, error } = await db.rpc("enviar_lead", { dados: {
    name: txt(c.nome, 200), email: EMAIL.test(email) ? email : "", phone: digitos(tel).length >= 8 ? tel : "",
    notes: txt(c.mensagem, 3000), project: txt(c.interesse, 200), budget: txt(c.orcamento, 120), goal: txt(c.objetivo, 200),
    language: txt(c.idioma, 10), country: txt(c.pais, 80), lead_page: "agente-abacus", first_touch_source: "abacus-" + canal,
  } });
  if (error || !id) throw new Error(/limite/.test(error?.message || "") ? "muitos cadastros agora, tente em 1 minuto" : "não foi possível registrar o lead");
  const { data: lead } = await db.from("leads").select("id, nome, email, telefone, etapa, empreendimento, proximo_contato, corretor_id").eq("id", id).single();
  return { lead, novo: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, erro: "use POST" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // ---------- autenticação: chave da Abacus ----------
  const chave = (req.headers.get("x-api-key") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")).trim();
  if (!/^dnv_[A-Za-z0-9_-]{20,}$/.test(chave)) return json({ ok: false, erro: "chave ausente ou inválida (use o cabeçalho x-api-key)" }, 401);
  const { data: valida } = await db.rpc("validar_token_interno", { nome: "abacus", token: chave });
  if (!valida) return json({ ok: false, erro: "chave inválida ou revogada" }, 401);

  // limite: 120 chamadas por minuto
  const { count } = await db.from("agente_abacus_log").select("id", { count: "exact", head: true }).gt("criado_em", new Date(Date.now() - 60e3).toISOString());
  if ((count || 0) > 120) return json({ ok: false, erro: "limite de chamadas por minuto atingido" }, 429);

  let c: Row = {};
  try { c = await req.json(); } catch { c = {}; }
  if (!c || typeof c !== "object" || Array.isArray(c)) c = {};
  const u = new URL(req.url), seg = u.pathname.split("/").filter(Boolean).pop() || "";
  const acao = txt(c.acao || u.searchParams.get("acao") || (seg !== "agente-abacus" ? seg : ""), 40);
  const canal = canalDe(c.canal);

  try {
    switch (acao) {
      // ----- catálogo de imóveis (preços públicos) -----
      case "buscar_imoveis": {
        let q = db.from("empreendimentos").select("id, nome, cidade, regiao, endereco, preco_a_partir, entrega, status, condicoes, link, apelidos").eq("ativo", true).order("preco_a_partir", { ascending: true, nullsFirst: false }).limit(50);
        const pmax = Number(c.preco_max), pmin = Number(c.preco_min);
        if (pmax > 0) q = q.lte("preco_a_partir", pmax);
        if (pmin > 0) q = q.gte("preco_a_partir", pmin);
        const cidade = txt(c.cidade, 60); if (cidade) q = q.ilike("cidade", "%" + cidade + "%");
        const regiao = txt(c.regiao, 60); if (regiao) q = q.ilike("regiao", "%" + regiao + "%");
        const { data, error } = await q; if (error) throw error;
        const termo = txt(c.texto, 80).toLowerCase();
        let lista = (data || []) as Row[];
        if (termo) lista = lista.filter((e) => [e.nome, e.cidade, e.regiao, e.endereco, ...(e.apelidos || [])].join(" ").toLowerCase().includes(termo));
        lista = lista.slice(0, Math.min(Math.max(Number(c.limite) || 10, 1), 20));
        const ids = lista.map((e) => e.id);
        const { data: uni } = ids.length ? await db.from("unidades").select("empreendimento_id, codigo, tipologia, quartos, area_pes2, vista, preco, status").in("empreendimento_id", ids).in("status", ["disponivel", "disponível", "livre"]).order("preco").limit(200) : { data: [] };
        const imoveis = lista.map((e) => {
          const u = (uni || []).filter((x: Row) => x.empreendimento_id === e.id);
          return { nome: e.nome, cidade: e.cidade, regiao: e.regiao, preco_a_partir_usd: e.preco_a_partir, entrega: e.entrega, status: e.status, condicoes: e.condicoes, link: e.link,
            unidades_disponiveis: u.slice(0, 8).map((x: Row) => ({ codigo: x.codigo, tipologia: x.tipologia, quartos: x.quartos, area_pes2: x.area_pes2, vista: x.vista, preco_usd: x.preco })) };
        });
        await log(db, acao, canal, null, true, `${imoveis.length} imóvel(is)${termo ? " · " + termo : ""}${pmax > 0 ? " · até " + pmax : ""}`);
        return json({ ok: true, total: imoveis.length, imoveis, observacao: "Preços em dólares (USD), 'a partir de'. Confirme valores finais e disponibilidade com um corretor DANOVA antes de fechar." });
      }

      // ----- planos e serviços da DANOVA -----
      case "listar_planos": {
        const { data, error } = await db.from("planos_danova").select("nome, descricao, preco, moeda, periodicidade, publico").eq("ativo", true).order("ordem").order("nome");
        if (error) throw error;
        await log(db, acao, canal, null, true, `${(data || []).length} plano(s)`);
        return json({ ok: true, total: (data || []).length, planos: data || [] });
      }

      // ----- lead -----
      case "buscar_lead": {
        const l = await acharLead(db, c);
        await log(db, acao, canal, l?.id || null, true, l ? "encontrado" : "não encontrado");
        if (!l) return json({ ok: true, encontrado: false });
        let corretor = null;
        if (l.corretor_id) { const { data } = await db.from("membros").select("nome").eq("id", l.corretor_id).maybeSingle(); corretor = data?.nome || null; }
        return json({ ok: true, encontrado: true, lead: { lead_id: l.id, nome: l.nome, etapa: l.etapa, interesse: l.empreendimento, proximo_contato: l.proximo_contato, corretor } });
      }
      case "registrar_lead": {
        const { lead, novo } = await criarOuAcharLead(db, c, canal);
        const nota = [txt(c.mensagem, 1500) && "Mensagem: " + txt(c.mensagem, 1500), txt(c.interesse, 200) && "Interesse: " + txt(c.interesse, 200), txt(c.orcamento, 120) && "Orçamento: " + txt(c.orcamento, 120)].filter(Boolean).join(" · ");
        await evento(db, lead.id, "nota", `🤖 Agente Abacus (${NOME_CANAL[canal]}): ${novo ? "novo lead cadastrado" : "cliente já cadastrado voltou a falar"}${nota ? " — " + nota : ""}`);
        await log(db, acao, canal, lead.id, true, novo ? "lead novo" : "lead existente");
        return json({ ok: true, lead_id: lead.id, novo, nome: lead.nome || null });
      }
      case "registrar_conversa": {
        const { lead } = await criarOuAcharLead(db, c, canal);
        const resumo = txt(c.resumo, 2000);
        const msgs = Array.isArray(c.mensagens) ? (c.mensagens as Row[]).slice(-20).map((m) => (txt(m?.papel, 12) === "cliente" ? "Cliente: " : "Agente: ") + txt(m?.texto, 400)).filter((x) => x.length > 9) : [];
        if (!resumo && !msgs.length) return json({ ok: false, erro: "envie resumo ou mensagens" }, 400);
        await evento(db, lead.id, "contato", `🤖 Conversa com o agente Abacus (${NOME_CANAL[canal]})${resumo ? ": " + resumo : ""}${msgs.length ? "\n" + msgs.join("\n") : ""}`);
        await log(db, acao, canal, lead.id, true, resumo.slice(0, 200) || msgs.length + " mensagem(ns)");
        return json({ ok: true, lead_id: lead.id });
      }
      case "pedir_humano": {
        const { lead } = await criarOuAcharLead(db, c, canal);
        const motivo = txt(c.motivo, 500) || "Cliente pediu para falar com uma pessoa";
        await evento(db, lead.id, "nota", `🙋 Agente Abacus pediu atendimento humano (${NOME_CANAL[canal]}): ${motivo}`);
        await db.from("leads").update({ temperatura: "quente", proximo_passo: ("Retornar ao cliente — " + motivo).slice(0, 300), proximo_contato: new Date().toISOString().slice(0, 10) }).eq("id", lead.id);
        await log(db, acao, canal, lead.id, true, motivo.slice(0, 200));
        return json({ ok: true, lead_id: lead.id, mensagem_para_cliente: "Um consultor da DANOVA vai entrar em contato em breve." });
      }

      // ----- e-mail: vira rascunho para aprovação -----
      case "enviar_email": {
        const assunto = txt(c.assunto, 160), texto = txt(c.texto, 8000);
        if (assunto.length < 3 || texto.length < 10) return json({ ok: false, erro: "informe assunto e texto do e-mail" }, 400);
        const { lead } = await criarOuAcharLead(db, c, canal);
        const destino = String(lead.email || txt(c.email, 200)).toLowerCase();
        if (!EMAIL.test(destino)) return json({ ok: false, erro: "o cliente não tem e-mail válido cadastrado" }, 400);
        if (!lead.email) await db.from("leads").update({ email: destino }).eq("id", lead.id);
        const { data: descad } = await db.from("email_descadastros").select("email").ilike("email", destino.replace(/[%_\\]/g, "\\$&")).limit(1);
        if (descad?.length) { await log(db, acao, canal, lead.id, false, "contato descadastrado"); return json({ ok: false, erro: "este contato pediu para não receber e-mails" }, 409); }
        const agora = new Date().toISOString();
        const { data: env, error } = await db.from("email_sends").insert({
          lead_id: lead.id, modelo: "Agente Abacus", destinatario_nome: lead.nome || txt(c.nome, 200) || null, destinatario_email: destino,
          assunto, corpo_texto: texto, motivo_ia: ("Agente Abacus (" + NOME_CANAL[canal] + ")" + (txt(c.motivo, 300) ? ": " + txt(c.motivo, 300) : "")).slice(0, 400),
          status: "rascunho", origem: "abacus", agendado_para: agora, enviado_por: lead.corretor_id || null, enviado_por_nome: "Agente Abacus", provedor: "hostinger",
          chave_idempotencia: "abacus:" + lead.id + ":" + (await hash(assunto + "|" + texto)).slice(0, 24),
        }).select("id").single();
        if (error && /duplicate/.test(error.message)) return json({ ok: true, lead_id: lead.id, status: "aguardando_aprovacao", repetido: true });
        if (error) throw error;
        await evento(db, lead.id, "nota", `🤖 Agente Abacus preparou um e-mail para aprovação: "${assunto}"`);
        await log(db, acao, canal, lead.id, true, assunto);
        return json({ ok: true, lead_id: lead.id, email_id: env.id, status: "aguardando_aprovacao", mensagem_para_cliente: "Preparamos o e-mail com as informações; ele será enviado em instantes pela equipe DANOVA." });
      }

      default:
        return json({ ok: false, erro: "ação inválida", acoes: ["buscar_imoveis", "listar_planos", "buscar_lead", "registrar_lead", "registrar_conversa", "enviar_email", "pedir_humano"] }, 400);
    }
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 200);
    console.error("agente-abacus", acao, msg);
    await log(db, acao || "?", canal, null, false, msg);
    return json({ ok: false, erro: msg }, /informe|não foi possível|muitos/.test(msg) ? 400 : 500);
  }
});

async function hash(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
