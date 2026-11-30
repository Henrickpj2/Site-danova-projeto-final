// danova AI — servidor MCP (Streamable HTTP, JSON-RPC 2.0) para o agente da Abacus.
// URL: https://oeylfwasqvbnybzrwtgf.supabase.co/functions/v1/danova-mcp
// Autenticação: cabeçalho  x-api-key: dnv_…  (ou Authorization: Bearer dnv_…) — a mesma chave gerada no CRM (Agente Abacus).
// Cada ferramenta repassa para a função agente-abacus, que concentra regras, limites e registro.
const BASE = (Deno.env.get("SUPABASE_URL") || "https://oeylfwasqvbnybzrwtgf.supabase.co") + "/functions/v1/agente-abacus/";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE", "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, accept, mcp-session-id, mcp-protocol-version", "Access-Control-Expose-Headers": "mcp-session-id" };
const PROTOCOLOS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const canal = { type: "string", enum: ["whatsapp", "chat_site", "email", "outro"], description: "Canal da conversa atual" };
const contato = {
  lead_id: { type: "string", description: "ID do lead, se já souber" },
  email: { type: "string", description: "E-mail do cliente da conversa atual" },
  telefone: { type: "string", description: "Telefone/WhatsApp do cliente da conversa atual, com DDI" },
};
const TOOLS = [
  { name: "buscar_imoveis", description: "Lista imóveis (empreendimentos) da DANOVA com preço 'a partir de' em USD, entrega, condições de pagamento e link. Use antes de citar qualquer imóvel ou preço de imóvel.",
    inputSchema: { type: "object", properties: { texto: { type: "string", description: "Nome, bairro ou palavra-chave (ex.: Brickell, Nobu)" }, cidade: { type: "string" }, regiao: { type: "string" }, preco_max: { type: "number", description: "Preço máximo em USD" }, preco_min: { type: "number", description: "Preço mínimo em USD" }, limite: { type: "integer", description: "1 a 20" }, canal } } },
  { name: "listar_planos", description: "Planos e serviços da DANOVA com preço, moeda e periodicidade. Use antes de informar preço de serviço.",
    inputSchema: { type: "object", properties: { canal } } },
  { name: "buscar_lead", description: "Verifica se o cliente da conversa atual já está no CRM da DANOVA (por e-mail ou telefone). Consulte só o próprio cliente da conversa.",
    inputSchema: { type: "object", properties: { ...contato, canal } } },
  { name: "registrar_lead", description: "Cadastra o cliente no CRM da DANOVA (ou reconhece se já existe) e registra interesse, orçamento e objetivo. Precisa de e-mail ou telefone.",
    inputSchema: { type: "object", properties: { ...contato, nome: { type: "string" }, interesse: { type: "string", description: "Imóvel ou serviço de interesse" }, orcamento: { type: "string" }, objetivo: { type: "string", description: "morar, investir, renda…" }, mensagem: { type: "string" }, idioma: { type: "string", description: "pt, en ou es" }, pais: { type: "string" }, canal } } },
  { name: "registrar_conversa", description: "Salva no histórico do lead um resumo da conversa e as últimas mensagens. Chame ao final de cada atendimento.",
    inputSchema: { type: "object", required: ["resumo"], properties: { ...contato, resumo: { type: "string" }, mensagens: { type: "array", items: { type: "object", properties: { papel: { type: "string", enum: ["cliente", "agente"] }, texto: { type: "string" } } } }, canal } } },
  { name: "enviar_email", description: "Prepara um e-mail para o cliente (opções, preços, materiais). Ele fica como rascunho para aprovação da equipe DANOVA e sai por danova-ai@danova-ai.com. Diga ao cliente que o e-mail será enviado em instantes.",
    inputSchema: { type: "object", required: ["assunto", "texto"], properties: { ...contato, nome: { type: "string" }, assunto: { type: "string" }, texto: { type: "string", description: "Corpo do e-mail em texto simples" }, motivo: { type: "string", description: "Por que este e-mail (para quem aprova)" }, canal } } },
  { name: "pedir_humano", description: "Chama um consultor da DANOVA: marca o lead como quente e agenda retorno para hoje (visita, negociação, dúvida jurídica/fiscal/financiamento, reclamação ou pedido do cliente).",
    inputSchema: { type: "object", properties: { ...contato, motivo: { type: "string" }, canal } } },
];
const NOMES = new Set(TOOLS.map((t) => t.name));
const INSTRUCOES = "Ferramentas da DANOVA-AI (imóveis de alto padrão na Flórida). Nunca invente preços: use buscar_imoveis e listar_planos. Cadastre o cliente com registrar_lead, salve o atendimento com registrar_conversa, mande e-mails com enviar_email (vão para aprovação) e chame um consultor com pedir_humano. Só consulte dados do próprio cliente da conversa.";

const resp = (b: unknown, s = 200, extra: Record<string, string> = {}) => new Response(b === null ? null : JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json", ...extra } });
const erroRpc = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function chaveDe(req: Request) {
  const u = new URL(req.url);
  return (req.headers.get("x-api-key") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || u.searchParams.get("chave") || "").trim();
}

async function tratar(msg: Record<string, unknown>, chave: string) {
  const id = msg.id, metodo = String(msg.method || "");
  const params = (msg.params || {}) as Record<string, unknown>;
  if (id === undefined || id === null) return null; // notificação (ex.: notifications/initialized)
  switch (metodo) {
    case "initialize": {
      const pedida = String(params.protocolVersion || "");
      return { jsonrpc: "2.0", id, result: { protocolVersion: PROTOCOLOS.includes(pedida) ? pedida : PROTOCOLOS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "danova", title: "DANOVA-AI", version: "1.0.0" }, instructions: INSTRUCOES } };
    }
    case "ping": return { jsonrpc: "2.0", id, result: {} };
    case "tools/list": return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    case "resources/list": return { jsonrpc: "2.0", id, result: { resources: [] } };
    case "prompts/list": return { jsonrpc: "2.0", id, result: { prompts: [] } };
    case "tools/call": {
      const nome = String(params.name || "");
      if (!NOMES.has(nome)) return erroRpc(id, -32602, "ferramenta desconhecida: " + nome);
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)) ? params.arguments as Record<string, unknown> : {};
      try {
        const r = await fetch(BASE + nome, { method: "POST", headers: { "content-type": "application/json", "x-api-key": chave }, body: JSON.stringify({ ...args, acao: nome }) });
        const corpo = await r.text();
        let ok = r.ok; try { ok = ok && JSON.parse(corpo).ok !== false; } catch { /* texto */ }
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: corpo.slice(0, 60000) }], isError: !ok } };
      } catch (e) {
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Falha ao acessar a DANOVA: " + String((e as Error)?.message || e).slice(0, 200) }], isError: true } };
      }
    }
    default: return erroRpc(id, -32601, "método não suportado: " + metodo);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method === "GET") return resp({ jsonrpc: "2.0", error: { code: -32000, message: "Este servidor responde por POST (sem SSE)." } }, 405, { Allow: "POST" });
  if (req.method === "DELETE") return resp(null, 204);
  if (req.method !== "POST") return resp(erroRpc(null, -32600, "use POST"), 405);

  const chave = chaveDe(req);
  if (!/^dnv_[A-Za-z0-9_-]{20,}$/.test(chave)) return resp(erroRpc(null, -32001, "Chave ausente: envie o cabeçalho x-api-key com a chave gerada no CRM (Agente Abacus)."), 401);

  let corpo: unknown;
  try { corpo = await req.json(); } catch { return resp(erroRpc(null, -32700, "JSON inválido"), 400); }

  // na inicialização/listagem já confere a chave (as ferramentas são conferidas pela agente-abacus)
  const lista = Array.isArray(corpo) ? corpo : [corpo];
  if (!lista.length || lista.length > 20) return resp(erroRpc(null, -32600, "pedido inválido"), 400);
  if (lista.some((m) => m && typeof m === "object" && ["initialize", "tools/list"].includes(String((m as Record<string, unknown>).method)))) {
    const t = await fetch((Deno.env.get("SUPABASE_URL") || "") + "/rest/v1/rpc/validar_token_interno", { method: "POST",
      headers: { "content-type": "application/json", apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", authorization: "Bearer " + (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "") },
      body: JSON.stringify({ nome: "abacus", token: chave }) });
    if (!t.ok || (await t.json()) !== true) return resp(erroRpc(null, -32001, "Chave inválida ou revogada. Gere outra no CRM (Agente Abacus)."), 401);
  }

  const respostas = [];
  for (const m of lista) {
    if (!m || typeof m !== "object") { respostas.push(erroRpc(null, -32600, "pedido inválido")); continue; }
    const r = await tratar(m as Record<string, unknown>, chave);
    if (r) respostas.push(r);
  }
  if (!respostas.length) return resp(null, 202);
  return resp(Array.isArray(corpo) ? respostas : respostas[0]);
});
