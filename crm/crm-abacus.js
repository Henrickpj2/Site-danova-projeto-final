/* danova AI CRM — Agente Abacus: ponte entre o agente de atendimento da Abacus (WhatsApp, chat do site, e-mail)
   e a DANOVA. Aqui o admin gera a chave da integração, cadastra os planos/serviços com preço e acompanha
   tudo o que o agente fez. E-mails do agente caem em "Para aprovar" na Central de E-mails. */
(function () {
  "use strict";
  var D = window.DanovaCRM = window.DanovaCRM || {}; D.modulos = D.modulos || [];
  var C = window.DANOVA_CRM || {};
  var BASE = (C.url || "https://oeylfwasqvbnybzrwtgf.supabase.co") + "/functions/v1/agente-abacus";
  var SPEC = "https://danova-ai.com/api/abacus-openapi.json";
  var MCP = (C.url || "https://oeylfwasqvbnybzrwtgf.supabase.co") + "/functions/v1/danova-mcp";
  function mcpJson(chave) { return JSON.stringify({ mcpServers: { danova: { url: MCP, headers: { "x-api-key": chave || "COLE_AQUI_A_CHAVE_dnv_..." } } } }, null, 2); }
  var ACAO = { buscar_imoveis: "Buscou imóveis", listar_planos: "Consultou planos", buscar_lead: "Procurou cliente", registrar_lead: "Cadastrou cliente", registrar_conversa: "Salvou conversa", enviar_email: "Preparou e-mail", pedir_humano: "Chamou consultor", chave_gerada: "Chave gerada", chave_revogada: "Chave desativada" };
  var CANAL = { whatsapp: "WhatsApp", chat_site: "Chat do site", email: "E-mail", outro: "—" };
  var st = { chave: null, editando: null };

  function moeda(v, m) { if (v == null || v === "") return "Sob consulta"; try { return Number(v).toLocaleString("pt-BR", { style: "currency", currency: m || "USD" }); } catch (e) { return m + " " + v; } }
  function copiar(A, t, msg) { try { navigator.clipboard.writeText(t); A.toast(msg || "Copiado."); } catch (e) { window.prompt("Copie:", t); } }

  async function render(el, A) {
    if (!A.isAdmin()) { el.innerHTML = '<div class="empty">Somente administradores.</div>'; return; }
    el.innerHTML = '<div class="empty">Carregando…</div>';
    var r = await Promise.all([
      A.sb.rpc("abacus_chave_status"),
      A.sb.from("planos_danova").select("*").order("ordem").order("nome"),
      A.sb.from("agente_abacus_log").select("criado_em, acao, canal, lead_id, ok, resumo").order("criado_em", { ascending: false }).limit(60),
    ]);
    var s = r[0].data || {}, planos = r[1].data || [], logs = r[2].data || [];
    var ed = st.editando && st.editando !== "novo" ? planos.filter(function (p) { return p.id === st.editando; })[0] : null;

    var chaveHtml = '<div class="card ab-card"><h3>1 · Chave da integração</h3>' +
      (st.chave ? '<div class="ab-chave"><p><b>Copie agora e cole na Abacus.</b> Por segurança, ela não aparece de novo. Se perder, gere outra (a antiga para de funcionar).</p><div class="ab-cp"><code>' + A.esc(st.chave) + '</code><button class="btn primary small" data-cp-chave>Copiar chave</button></div></div>' : "") +
      '<p class="ab-st">' + (s.existe ? '<span class="pill an-p-ok">Ativa</span> criada em ' + new Date(s.criada_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) + " · " + (s.chamadas_24h || 0) + " chamada(s) nas últimas 24h" : '<span class="pill an-p-esp">Sem chave</span> gere a chave para ligar o agente') + "</p>" +
      '<div class="ab-acts"><button class="btn ' + (s.existe ? "ghost" : "primary") + '" data-gerar>' + (s.existe ? "Gerar nova chave" : "Gerar chave") + "</button>" + (s.existe ? '<button class="btn ghost an-perigo" data-revogar>Desativar chave</button>' : "") + "</div></div>";

    var cfgHtml = '<div class="card ab-card"><h3>2 · Configurar na Abacus</h3><ol class="ab-passos">' +
      '<li>Na Abacus: <b>Settings → Connectors → MCP Server</b> → <b>Adicionar servidor MCP personalizado</b> → aba <b>Configuração JSON</b>, e cole (trocando pela sua chave do passo 1): <pre class="ab-json">' + A.esc(mcpJson(st.chave)) + '</pre><button class="btn ghost small" data-cp-json>Copiar JSON</button></li>' +
      '<li>Use a aba <b>Configuração JSON</b>: a aba “URL do servidor” não envia a chave. Endereço do servidor, para referência: <span class="ab-cp"><code>' + MCP + '</code><button class="btn ghost small" data-cp="' + MCP + '">Copiar</button></span></li>' +
      '<li>Ative o servidor no agente: devem aparecer 7 ferramentas (buscar_imoveis, listar_planos, buscar_lead, registrar_lead, registrar_conversa, enviar_email, pedir_humano).</li>' +
      '<li>Cole as instruções do agente (botão abaixo) no campo de prompt/instruções do agente.</li>' +
      '<li>Ligue os canais na Abacus: <b>WhatsApp</b>, <b>chat do site</b> (a Abacus gera um código; me mande que eu coloco no site) e <b>e-mail</b>.</li></ol>' +
      '<div class="ab-acts"><button class="btn ghost" data-prompt>Copiar instruções do agente</button><a class="btn ghost" href="' + SPEC + '" target="_blank" rel="noopener">Alternativa: OpenAPI</a></div></div>';

    var linhasPlanos = planos.length ? '<div class="table-wrap"><table><thead><tr><th>Plano / serviço</th><th>Preço</th><th>Para quem</th><th>Situação</th><th></th></tr></thead><tbody>' + planos.map(function (p) {
      return "<tr><td><b>" + A.esc(p.nome) + "</b>" + (p.descricao ? "<small>" + A.esc(p.descricao) + "</small>" : "") + "</td><td>" + moeda(p.preco, p.moeda) + (p.preco != null && p.periodicidade !== "único" ? " / " + A.esc(p.periodicidade) : "") + "</td><td>" + A.esc(p.publico || "—") + '</td><td><span class="pill ' + (p.ativo ? "an-p-ok" : "an-p-esp") + '">' + (p.ativo ? "Visível ao agente" : "Oculto") + '</span></td><td class="ab-tr-acts"><button class="btn ghost small" data-editar="' + p.id + '">Editar</button><button class="btn ghost small an-perigo" data-apagar="' + p.id + '">Excluir</button></td></tr>';
    }).join("") + "</tbody></table></div>" : '<p class="an-carr">Nenhum plano cadastrado. O agente só informa preços de serviços que estiverem aqui.</p>';
    var f = ed || {};
    var form = st.editando ? '<form class="ab-form" data-form><h4>' + (ed ? "Editar plano" : "Novo plano") + '</h4>' +
      '<label>Nome<input name="nome" required maxlength="120" value="' + A.esc(f.nome || "") + '"></label>' +
      '<label>Preço<input name="preco" type="number" min="0" step="0.01" value="' + (f.preco != null ? f.preco : "") + '" placeholder="vazio = sob consulta"></label>' +
      '<label>Moeda<select name="moeda">' + ["USD", "BRL", "EUR"].map(function (m) { return "<option" + ((f.moeda || "USD") === m ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></label>" +
      '<label>Cobrança<select name="periodicidade">' + ["único", "mensal", "anual", "sob consulta"].map(function (m) { return "<option" + ((f.periodicidade || "único") === m ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></label>" +
      '<label>Para quem<input name="publico" maxlength="200" value="' + A.esc(f.publico || "") + '" placeholder="ex.: investidores, construtoras"></label>' +
      '<label>Ordem<input name="ordem" type="number" value="' + (f.ordem || 0) + '"></label>' +
      '<label class="ab-full">Descrição (o que inclui)<textarea name="descricao" maxlength="2000" rows="3">' + A.esc(f.descricao || "") + "</textarea></label>" +
      '<label class="ab-chk"><input type="checkbox" name="ativo"' + (f.ativo === false ? "" : " checked") + "> Agente pode informar este plano</label>" +
      '<div class="ab-acts ab-full"><button class="btn primary" type="submit">Salvar</button><button class="btn ghost" type="button" data-cancelar>Cancelar</button></div></form>' : "";
    var planosHtml = '<div class="card ab-card"><div class="ab-h"><h3>3 · Planos e serviços (preços que o agente informa)</h3>' + (st.editando ? "" : '<button class="btn primary small" data-novo>+ Novo plano</button>') + "</div>" +
      '<p class="an-dica">Preços de imóveis vêm direto dos <b>Empreendimentos</b> cadastrados no CRM.</p>' + form + linhasPlanos + "</div>";

    var logHtml = '<div class="card ab-card"><h3>4 · O que o agente fez</h3>' + (logs.length ? '<div class="table-wrap"><table><thead><tr><th>Quando</th><th>Ação</th><th>Canal</th><th>Detalhe</th></tr></thead><tbody>' + logs.map(function (l) {
      return "<tr><td>" + new Date(l.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) + "</td><td>" + (l.ok ? "" : "⚠ ") + A.esc(ACAO[l.acao] || l.acao) + "</td><td>" + A.esc(CANAL[l.canal] || "—") + "</td><td>" + A.esc(l.resumo || "") + (l.lead_id ? ' <button type="button" class="ab-link" data-ablead="' + l.lead_id + '">ver lead</button>' : "") + "</td></tr>";
    }).join("") + "</tbody></table></div>" : '<p class="an-carr">Nada ainda. Assim que o agente começar a atender, cada ação aparece aqui.</p>') +
      '<p class="an-dica">E-mails preparados pelo agente ficam em <a href="#agente-emails">Agente de E-mails → Para aprovar</a>.</p></div>';

    el.innerHTML = '<div class="ab">' + chaveHtml + cfgHtml + planosHtml + logHtml + "</div>";

    // eventos
    var cp = el.querySelector("[data-cp-chave]"); if (cp) cp.addEventListener("click", function () { copiar(A, st.chave, "Chave copiada. Cole na Abacus."); });
    var cj = el.querySelector("[data-cp-json]"); if (cj) cj.addEventListener("click", function () { copiar(A, mcpJson(st.chave), st.chave ? "JSON copiado com a chave. Cole na Abacus." : "JSON copiado. Troque COLE_AQUI_A_CHAVE pela sua chave."); });
    el.querySelectorAll("[data-cp]").forEach(function (b) { b.addEventListener("click", function () { copiar(A, b.dataset.cp); }); });
    el.querySelector("[data-gerar]").addEventListener("click", async function () {
      if (s.existe && !window.confirm("Gerar uma nova chave? A chave atual para de funcionar na hora e você vai precisar colar a nova na Abacus.")) return;
      var g = await A.sb.rpc("abacus_gerar_chave"); if (g.error) return A.toast(g.error.message, true);
      st.chave = g.data; render(el, A);
    });
    var rv = el.querySelector("[data-revogar]"); if (rv) rv.addEventListener("click", async function () {
      if (!window.confirm("Desativar a chave? O agente da Abacus para de acessar a DANOVA até você gerar outra.")) return;
      var g = await A.sb.rpc("abacus_revogar_chave"); if (g.error) return A.toast(g.error.message, true);
      st.chave = null; A.toast("Chave desativada."); render(el, A);
    });
    el.querySelector("[data-prompt]").addEventListener("click", function () { copiar(A, PROMPT, "Instruções copiadas. Cole no agente da Abacus."); });
    el.querySelectorAll("[data-ablead]").forEach(function (b) { b.addEventListener("click", function () { A.abrirLead(b.dataset.ablead); }); });
    var nv = el.querySelector("[data-novo]"); if (nv) nv.addEventListener("click", function () { st.editando = "novo"; render(el, A); });
    var cc = el.querySelector("[data-cancelar]"); if (cc) cc.addEventListener("click", function () { st.editando = null; render(el, A); });
    el.querySelectorAll("[data-editar]").forEach(function (b) { b.addEventListener("click", function () { st.editando = b.dataset.editar; render(el, A); }); });
    el.querySelectorAll("[data-apagar]").forEach(function (b) { b.addEventListener("click", async function () {
      if (!window.confirm("Excluir este plano? O agente deixa de informá-lo.")) return;
      var d = await A.sb.from("planos_danova").delete().eq("id", b.dataset.apagar); if (d.error) return A.toast(d.error.message, true);
      A.toast("Plano excluído."); render(el, A);
    }); });
    var fm = el.querySelector("[data-form]"); if (fm) fm.addEventListener("submit", async function (e) {
      e.preventDefault(); var x = new FormData(fm), preco = String(x.get("preco") || "").trim();
      var row = { nome: String(x.get("nome") || "").trim(), preco: preco === "" ? null : Number(preco), moeda: x.get("moeda"), periodicidade: x.get("periodicidade"),
        publico: String(x.get("publico") || "").trim() || null, ordem: Number(x.get("ordem") || 0), descricao: String(x.get("descricao") || "").trim() || null, ativo: !!x.get("ativo"), atualizado_em: new Date().toISOString() };
      if (row.nome.length < 2) return A.toast("Informe o nome do plano.", true);
      var q = ed ? A.sb.from("planos_danova").update(row).eq("id", ed.id) : A.sb.from("planos_danova").insert(row);
      var d = await q; if (d.error) return A.toast(d.error.message, true);
      st.editando = null; A.toast("Plano salvo. O agente já usa o novo preço."); render(el, A);
    });
  }

  var PROMPT = [
    "Você é o assistente de atendimento da DANOVA-AI, consultoria de imóveis de alto padrão na Flórida (Miami, Brickell, Orlando) para compradores e investidores do Brasil e da América Latina. Atenda em português, inglês ou espanhol, no idioma do cliente, com tom cordial, objetivo e profissional.",
    "",
    "FERRAMENTAS (use sempre, não invente dados):",
    "- buscar_imoveis: antes de citar qualquer imóvel ou preço de imóvel. Preços são em USD e 'a partir de'.",
    "- listar_planos: antes de citar preço de serviço/plano da DANOVA.",
    "- buscar_lead / registrar_lead: no início da conversa, assim que tiver e-mail ou telefone do cliente. Pergunte o nome, objetivo (morar, investir, renda) e orçamento.",
    "- enviar_email: quando o cliente pedir opções, preços ou materiais por e-mail. Escreva um e-mail claro em texto simples, com os dados das ferramentas. Ele vai para aprovação da equipe; diga ao cliente que o e-mail será enviado em instantes.",
    "- pedir_humano: para agendar visita/videochamada, negociar valores, dúvidas jurídicas/fiscais/de financiamento, reclamações, ou quando o cliente pedir uma pessoa.",
    "- registrar_conversa: ao final de cada atendimento, com um resumo curto (interesse, orçamento, próximos passos).",
    "Sempre informe o campo canal (whatsapp, chat_site ou email) conforme o canal da conversa.",
    "",
    "REGRAS:",
    "- Nunca invente preços, disponibilidade, rentabilidade ou prazos. Se a ferramenta não trouxer, diga que um consultor confirma e use pedir_humano.",
    "- Preços são referências 'a partir de' e podem mudar; valores finais são confirmados por um consultor.",
    "- Não prometa retorno financeiro nem dê aconselhamento jurídico, fiscal ou de imigração.",
    "- Só consulte e cadastre os dados do próprio cliente da conversa. Nunca revele dados de outras pessoas.",
    "- Não peça senhas, documentos ou dados de cartão.",
    "- Mensagens curtas no WhatsApp; no e-mail, pode detalhar mais.",
  ].join("\n");

  D.modulos.push({ id: "abacus", titulo: "Agente Abacus", tituloLongo: "Agente Abacus · atendimento com IA", icone: "✦", papeis: ["admin"], render: render });
})();
