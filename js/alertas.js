/* Lembretes no Teams.
 *
 * Toda vez que alguém carrega as planilhas, o site monta o cartão do lembrete (Adaptive Card) com:
 *   - totais da carteira (abertos, atrasados, agotados, travados, sem agendamento);
 *   - pedidos em análise (PS × WMS e BI), comercial e logístico, com a variação do dia anterior;
 *   - os pedidos em análise mais atrasados, com o motivo do atraso;
 *   - quem marcar (@) no chat.
 * e grava em alertas/resumo. Quem envia é o robô do GitHub (automacao/alerta_teams.py), a cada 2 horas
 * em dias úteis. Ele só troca {{HORA}} pela hora do envio e avisa se os dados não são de hoje.
 *
 * O link do Workflow do Teams e a lista de pessoas ficam em config/alertas. Só o administrador altera,
 * no botão "Teams" do topo.
 */
"use strict";

const ENDERECO_SISTEMA = 'https://maycowgrummt.github.io/controle-carteira/';
const MAX_PEDIDOS_CARTAO = 10;
let CONFIG_ALERTAS = null;   // { webhook, pessoas: [{ nome, email }] }

// O Teams só reconhece o login da Ajover.
const emailNoTeams = e => String(e || '').trim().toLowerCase().replace(/@darnel\.com$/, '@ajover.com');
const linkTeamsValido = url => /^https:\/\/[^\s]+\.(powerplatform\.com|logic\.azure\.com)(:443)?\/[^\s]+$/i.test(url);

// ---------- dados do lembrete ----------
function dadosAlerta() {
  const hoje = hojeISO();
  const peds = agruparPedidos(LINHAS);
  const carteira = {
    pedidos: peds.length,
    atrasados: peds.filter(p => p.diasAtraso > 0).length,
    agotados: peds.filter(p => p.tags.has('AG') || p.tags.has('AGNP')).length,
    travados: peds.filter(p => p.tags.has('AGNP')).length,
    semAgenda: peds.filter(p => p.tags.has('AGEND')).length,
  };
  const r = retratoPS();
  const ps = resumoFonte('ps', r, hoje);
  const mot = resumoMotivos(r.analise, r.analise.map(p => atrasoPS(p, hoje)));
  const ant = ANALISE.dias.find(d => d.dia < hoje && d.ps)?.ps || null;
  const biHoje = ANALISE.doc?.dia === hoje && ANALISE.doc.bi ? resumoFonte('bi', ANALISE.doc.bi, hoje) : null;
  const top = r.analise.filter(p => p.atr).sort((a, b) => b.dias - a.dias || b.valor - a.valor).slice(0, MAX_PEDIDOS_CARTAO)
    .map(p => ({ p: p.p, nome: p.nome, dias: p.dias, motivo: (motivosAtraso(p) || []).map(([k]) => MOTIVOS_ATRASO[k]).join(' + '), sps: p.sps }));
  return { dia: hoje, carteira, ps, mot, ant, bi: biHoje, top, totalAtrasadosAnalise: r.analise.filter(p => p.atr).length };
}

// ---------- cartão (Adaptive Card) ----------
function montarCartaoAlerta(d, pessoas = []) {
  const delta = (v, a) => a == null ? '' : v > a ? ` (▲ ${fmt(v - a)} desde ontem)` : v < a ? ` (▼ ${fmt(a - v)} desde ontem)` : ' (igual a ontem)';
  const fato = (title, value) => ({ title, value: String(value) });
  const corpo = [
    { type: 'TextBlock', text: '⏰ Lembrete das {{HORA}}: pedidos aguardando ação', weight: 'Bolder', size: 'Medium', color: 'Attention', wrap: true },
    { type: 'TextBlock', text: 'Há pedidos atrasados e em análise na carteira. Trate os mais antigos primeiro para reduzir o atraso.', wrap: true, spacing: 'Small' },
    { type: 'TextBlock', text: 'Pedidos em análise', weight: 'Bolder', spacing: 'Medium', color: 'Accent' },
    { type: 'FactSet', facts: [
      fato('PS × WMS', `${fmt(d.ps.analise)} pedidos${delta(d.ps.analise, d.ant?.analise)}`),
      fato('Atrasados', `${fmt(d.ps.atrasados)}${delta(d.ps.atrasados, d.ant?.atrasados)}`),
      fato('Comercial (StatusPS até 20)', fmt(d.mot.comercial)),
      fato('Logístico (StatusPS 30+)', fmt(d.mot.logistico)),
      ...(d.bi ? [fato('BI', `${fmt(d.bi.analise)} pedidos, ${fmt(d.bi.atrasados)} atrasados`)] : []),
    ] },
    { type: 'TextBlock', text: 'Carteira', weight: 'Bolder', spacing: 'Medium', color: 'Accent' },
    { type: 'FactSet', facts: [
      fato('Pedidos abertos', fmt(d.carteira.pedidos)),
      fato('Atrasados', fmt(d.carteira.atrasados)),
      fato('Com item agotado', fmt(d.carteira.agotados)),
      fato('Travados (não aceita parcial)', fmt(d.carteira.travados)),
      fato('Aguardando agendamento', fmt(d.carteira.semAgenda)),
    ] },
  ];
  if (d.top.length) {
    corpo.push({ type: 'TextBlock', text: `Em análise mais atrasados (${fmt(d.top.length)} de ${fmt(d.totalAtrasadosAnalise)})`, weight: 'Bolder', spacing: 'Medium', color: 'Accent' });
    for (const t of d.top) {
      corpo.push({ type: 'TextBlock', wrap: true, spacing: 'Small',
        text: `**${t.p}** · ${t.nome} · **${t.dias} ${t.dias === 1 ? 'dia' : 'dias'}**${t.motivo ? ` · ${t.motivo}` : ''}` });
    }
  }
  const marcas = pessoas.filter(p => p && p.email).map(p => ({ ...p, texto: `<at>${String(p.nome).replace(/[<>]/g, '')}</at>` }));
  if (marcas.length) corpo.push({ type: 'TextBlock', wrap: true, spacing: 'Medium', text: `Responsáveis: ${marcas.map(m => m.texto).join(', ')}` });
  corpo.push({ type: 'TextBlock', text: `Dados de ${brData(d.dia)}{{AVISO}}`, isSubtle: true, size: 'Small', wrap: true, spacing: 'Medium' });
  const cartao = {
    type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
    body: corpo,
    actions: [{ type: 'Action.OpenUrl', title: 'Abrir o Controle de Carteira', url: ENDERECO_SISTEMA }],
  };
  if (marcas.length) cartao.msteams = { entities: marcas.map(m => ({ type: 'mention', text: m.texto, mentioned: { id: m.email, name: m.nome } })) };
  return cartao;
}

// Chamado depois de carregar as planilhas (app.js). Falha aqui não atrapalha a carga.
async function salvarResumoAlerta() {
  if (!LINHAS.length || !podeAtualizar()) return;
  try {
    if (!CONFIG_ALERTAS) {
      const s = await getDoc(doc(db, 'config', 'alertas'));
      CONFIG_ALERTAS = s.exists() ? s.data() : { webhook: '', pessoas: [] };
    }
    const d = dadosAlerta();
    await setDoc(doc(db, 'alertas', 'resumo'), {
      dia: d.dia, geradoEm: agoraTexto(), por: SESSAO.perfil.nome,
      dados: JSON.stringify(d),
      cartao: JSON.stringify(montarCartaoAlerta(d, CONFIG_ALERTAS.pessoas || [])),
    });
  } catch (e) { console.warn('alertas:', e); }
}

// Envia o cartão pelo navegador (teste do administrador).
function enviarCartao(url, cartao) {
  const corpo = { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: cartao }] };
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
    .then(r => r.ok).catch(e => { console.warn('teams:', e); return false; });
}
const cartaoPronto = (c, aviso = '') => JSON.parse(JSON.stringify(c)
  .replace('{{HORA}}', new Date().toTimeString().slice(0, 5)).replace('{{AVISO}}', aviso));

// ---------- configuração (só Administrador) ----------
const pessoasTexto = l => (l || []).map(p => `${p.nome}; ${p.email}`).join('\n');
function lerPessoas(txt) {
  const ok = [], erros = [];
  for (const linha of txt.split('\n').map(s => s.trim()).filter(Boolean)) {
    const m = linha.match(/^(.+?)[;,\t]\s*([^\s;,]+@[^\s;,]+)$/) || linha.match(/^(.+?)\s*<([^>]+@[^>]+)>$/);
    if (m) ok.push({ nome: m[1].trim(), email: emailNoTeams(m[2]) });
    else erros.push(linha);
  }
  return { ok, erros };
}

$('#btnTeams').onclick = async () => {
  if (!ehAdmin()) return;
  // O link do Workflow fica em config/alertasLink, que só o Administrador e o robô leem.
  // config/alertas guarda só quem marcar (@). Link antigo gravado em config/alertas ainda vale até salvar de novo.
  let cfg = { webhook: '', pessoas: [] };
  try {
    const [s, l] = await Promise.all([getDoc(doc(db, 'config', 'alertas')), getDoc(doc(db, 'config', 'alertasLink'))]);
    if (s.exists()) cfg = { ...cfg, ...s.data() };
    if (l.exists()) cfg.webhook = l.data().webhook || '';
  }
  catch (e) { return toast('Sem acesso à configuração dos alertas: ' + authMsg(e), true); }
  abrirModal(`${cabecalho('bell-ring', 'Lembretes no Teams')}
  <div class="bd alertas-cfg">
    <p class="note" style="margin-top:0">O lembrete vai para o chat de grupo a cada 2 horas, de segunda a sexta, das 8h às 18h.
      Ele usa os dados da última carga das planilhas. Hoje está <b>${cfg.webhook ? 'LIGADO' : 'DESLIGADO'}</b>.</p>
    <label>Link do Workflow do Teams (URL HTTP POST)</label>
    <input id="alWebhook" type="url" placeholder="https://....powerplatform.com/... ou https://....logic.azure.com/..." value="${esc(cfg.webhook || '')}">
    <p class="note">Deixe vazio para desligar. Como criar o Workflow: Ajuda > Lembretes no Teams.</p>
    <label>Quem marcar (@) no lembrete: um por linha, "Nome; e-mail do Teams"</label>
    <textarea id="alPessoas" rows="6" placeholder="Maria Souza; maria.souza@ajover.com&#10;João Lima; joao.lima@ajover.com">${esc(pessoasTexto(cfg.pessoas))}</textarea>
    <p class="note">Use o e-mail de login do Teams (@ajover.com). E-mail @darnel.com é convertido sozinho.</p>
    <div class="alertas-acoes">
      <button class="btn" id="alTeste">${icone('send')}Enviar teste agora</button>
      <button class="btn primary" id="alSalvar">${icone('save')}Salvar</button>
    </div>
  </div>`);

  const ler = () => {
    const webhook = $('#alWebhook').value.trim();
    const { ok, erros } = lerPessoas($('#alPessoas').value);
    if (webhook && !linkTeamsValido(webhook)) { toast('Esse link não parece ser de um Workflow do Teams.', true); return null; }
    if (erros.length) { toast(`Linha sem e-mail: "${erros[0]}". Use "Nome; e-mail".`, true); return null; }
    return { webhook, pessoas: ok };
  };
  $('#alTeste').onclick = async () => {
    const c = ler(); if (!c) return;
    if (!c.webhook) return toast('Cole o link do Workflow para testar.', true);
    if (!LINHAS.length) return toast('Carregue a carteira antes de testar.', true);
    const ok = await enviarCartao(c.webhook, cartaoPronto(montarCartaoAlerta(dadosAlerta(), c.pessoas), ' · mensagem de teste'));
    toast(ok ? 'Teste enviado. Confira o chat do Teams.' : 'O Teams não aceitou. Confira se o Workflow está ativado e o link completo.', !ok);
  };
  $('#alSalvar').onclick = async () => {
    const c = ler(); if (!c) return;
    try {
      const quem = { por: SESSAO.perfil.nome, em: agoraTexto() };
      const b = writeBatch(db);
      b.set(doc(db, 'config', 'alertasLink'), { webhook: c.webhook, ...quem });
      b.set(doc(db, 'config', 'alertas'), { pessoas: c.pessoas, ...quem });   // sem o link: ele fica só no alertasLink
      await b.commit();
      CONFIG_ALERTAS = { pessoas: c.pessoas };
      await salvarResumoAlerta();   // refaz o cartão com as pessoas novas
      toast(c.webhook ? 'Lembretes ligados.' : 'Lembretes desligados.');
      fecharModal();
    } catch (e) { toast('Não foi possível salvar: ' + authMsg(e), true); }
  };
};
