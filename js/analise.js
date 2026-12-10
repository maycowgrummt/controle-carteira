/* Pedidos em análise: cruza a PS × WMS (a mesma planilha da carteira) com a planilha "Linhas Pedido" do BI.
 *
 * Cada dia carregado vira um retrato salvo no Firebase, para comparar com o dia anterior:
 *   analise/{AAAA-MM-DD}      retrato completo do dia (JSON): pedidos em análise e status de todos os pedidos
 *   analiseDias/{AAAA-MM-DD}  resumo do dia (números e lista de pedidos em análise), usado no histórico
 * Carregar de novo no mesmo dia substitui o retrato daquela fonte.
 *
 * Atraso, conforme combinado com a gestão:
 *   PS × WMS  coluna StatusEntrega_Transit = "Atrasado" (a planilha compara data e hora).
 *   BI        data-limite (Dta. Limite) até o dia do retrato, inclusive. "Vence hoje" aparece separado.
 */
"use strict";

let BI_LIDO = null;   // planilha do BI lida e ainda não salva
const ANALISE = { dias: [], doc: null, docVersao: '', filtro: 'todos', busca: '', sps: [], lista: [], unsub: null };

const hojeISO = () => diaISO(new Date());
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
const brData = s => s ? s.slice(0, 10).split('-').reverse().join('/') : '';
const brDiaMes = s => s ? brData(s).slice(0, 5) : '';
const agoraTexto = () => { const d = new Date(); return `${diaISO(d)} ${d.toTimeString().slice(0, 5)}`; };
const FONTE_NOME = { ps: 'PS × WMS', bi: 'BI' };

// Datas sem hora do BI podem chegar alguns minutos antes da meia-noite (fuso de 1899 do Excel).
// Arredonda para o dia mais próximo quando a hora está perto da meia-noite.
function diaBI(v) {
  const d = toDate(v);
  if (!d) return '';
  const min = d.getHours() * 60 + d.getMinutes();
  if (min > 23 * 60 + 30) return diaISO(new Date(d.getTime() + 864e5 / 2));
  return diaISO(d);
}

// ===================== LEITURA DA PLANILHA DO BI =====================
// O cabeçalho do BI não fica na primeira linha: antes vêm os "Filtros aplicados".
function lerBI(wb) {
  for (const nome of wb.SheetNames) {
    const ws = wb.Sheets[nome];
    const topo = XLSX.utils.sheet_to_json(ws, { header: 1, range: 0, blankrows: true, defval: null }).slice(0, 15);
    const i = topo.findIndex(r => r && ['Pedido', 'StatusWMS', 'Dta. Limite', 'Atend. Pedido'].every(c => r.includes(c)));
    if (i < 0) continue;
    const a1 = String(topo[0]?.[0] ?? '');
    return { linhas: XLSX.utils.sheet_to_json(ws, { range: i, defval: null }), filtros: a1.startsWith('Filtros') ? a1 : '' };
  }
  return null;
}

// ===================== RETRATOS DO DIA =====================
// PS × WMS: sai das linhas da carteira já tratadas (LINHAS).
// todos: { pedido: [statusWMS, diasAtraso, dataLimite, atrasado 0/1, StatusPS] } para todos os pedidos da planilha.
function retratoPS() {
  const todos = {}, det = new Map();
  for (const l of LINHAS) {
    const lim = diaISO(l.limite), atr = norm(l.statusEntrega) === 'ATRASADO' ? 1 : 0;
    let t = todos[l.pedido];
    const sps = statusPSNum(l.statusPS);
    if (!t) todos[l.pedido] = t = [l.wms, 0, lim, 0, sps];
    if (l.wms === 'Analise') t[0] = 'Analise';
    if (sps != null && (t[4] == null || sps < t[4])) t[4] = sps;
    t[1] = Math.max(t[1], l.diasAtraso); if (atr) t[3] = 1;
    if (lim && (!t[2] || lim < t[2])) t[2] = lim;
    if (l.wms !== 'Analise') continue;
    let p = det.get(l.pedido);
    if (!p) det.set(l.pedido, p = {
      p: l.pedido, cli: l.cliente, nome: l.nome, canal: l.canal, uf: l.estado, cid: l.cidade, frete: l.frete,
      parcial: l.parcial, un: l.unidade, dped: diaISO(l.dataPedido), lib: diaISO(l.liberPed), ent: diaISO(l.dataEntrega), lim,
      cita: l.cita ? diaISO(l.cita) : '', linhas: 0, agot: 0, valor: 0, peso: 0, vol: 0, dias: 0, atr: 0, sps: null,
      itensAgot: [], itensFila: [], ret: [], obs: [], agend: 0, dreq: 0, pal: 0,
    });
    // dados para o motivo do atraso
    if (l.agotado) p.itensAgot.push([l.produto, +(l.estoqueBaixo ? 0 : -l.saldo).toFixed(2), l.um, l.estoqueBaixo ? +l.dispo.toFixed(2) : null]);
    else if (l.faltaFila > 0) p.itensFila.push([l.produto, +l.faltaFila.toFixed(2), l.um]);
    for (const r of [l.retPed, l.retLin]) if (r && !p.ret.includes(r)) p.ret.push(r);
    if (l.obs && !p.obs.includes(l.obs)) p.obs.push(l.obs);
    if (l.precisaAgenda && l.semCita) p.agend = 1;
    if (l.industria) p.dreq = 1;
    if (l.paletizado) p.pal = 1;
    if (sps != null && (p.sps == null || sps < p.sps)) p.sps = sps;
    p.linhas++; if (l.agotado) p.agot++;
    p.valor += l.valorPend; p.peso += l.peso; p.vol += l.vol;
    p.dias = Math.max(p.dias, l.diasAtraso); if (atr) p.atr = 1;
    if (lim && (!p.lim || lim < p.lim)) p.lim = lim;
  }
  const analise = [...det.values()].map(p => ({ ...p, valor: +p.valor.toFixed(2), peso: +p.peso.toFixed(1), vol: +p.vol.toFixed(3) }));
  return { todos, analise };
}

// BI: todos = { pedido: [statusWMS, dataLimite] }
function retratoBI(bi) {
  const todos = {}, det = new Map();
  for (const r of bi.linhas) {
    if (!r.Pedido) continue;
    const ped = String(r.Pedido), lim = diaBI(r['Dta. Limite']), wms = r.StatusWMS || '';
    let t = todos[ped];
    if (!t) todos[ped] = t = [wms, lim];
    if (wms === 'Analise') t[0] = 'Analise';
    if (lim && (!t[1] || lim < t[1])) t[1] = lim;
    if (wms !== 'Analise') continue;
    let p = det.get(ped);
    if (!p) det.set(ped, p = {
      p: ped, nome: r.Nome || '', canal: r.Canal || '', uf: r.Estado || '', cid: r.Cidade || '', frete: r.Frete || '',
      parcial: norm(r['Aceita Parcial']) !== 'N', dped: diaISO(toDate(r['Data Pedido WMS'])), ent: diaBI(r['Data Entrega']),
      lim, atend: r['Atend. Pedido'] || '', linhas: 0, ruptura: 0,
    });
    p.linhas++;
    if (norm(r['Impacto Linha']) !== 'ATENDIDO') p.ruptura++;
    if (lim && (!p.lim || lim < p.lim)) p.lim = lim;
  }
  return { todos, analise: [...det.values()], filtros: bi.filtros };
}

// Motivo da análise pelo StatusPS do People: até 20 é comercial, 30 ou mais é logístico.
// Se as linhas do pedido tiverem status diferentes, vale o menor (o comercial segura o pedido antes).
function statusPSNum(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = num(v);
  return isFinite(n) ? n : null;
}
const MOTIVOS_PS = { com: 'Comercial', log: 'Logístico', out: 'Outro status' };
function motivoPS(sps) {
  if (sps == null) return null;
  const k = sps <= 20 ? 'com' : sps >= 30 ? 'log' : 'out';
  return { k, nome: MOTIVOS_PS[k], sps };
}
const motivoPSHtml = (m, daCarteira) => m
  ? `<span class="an-mot ${m.k}" title="${daCarteira ? 'StatusPS puxado da PS × WMS (carteira). ' : ''}StatusPS ${fmt(m.sps)}: ${m.k === 'com' ? 'até 20 é motivo comercial' : m.k === 'log' ? '30 ou mais é motivo logístico' : 'fora das faixas comercial e logística'}">${m.nome} <small>${fmt(m.sps)}</small></span>`
  : '<span class="muted" title="Sem StatusPS: o pedido não está na PS × WMS carregada">—</span>';

// Motivo do atraso de um pedido em análise, pelo que a PS × WMS traz (mesmas regras da carteira).
// Volta a lista de motivos, do mais forte para o mais fraco. Vazio = a planilha não explica.
const MOTIVOS_ATRASO = {
  agnp: 'Agotado e não aceita parcial', ag: 'Item agotado (aceita parcial)', fila: 'Sem estoque na fila', ret: 'Retido',
  agend: 'Aguardando agendamento', dreq: 'Entrega na data requerida (indústria)', pal: 'Paletizado',
  obs: 'Anotação na planilha', sem: 'Sem motivo na planilha',
};
function motivosAtraso(p) {
  if (!p || !p.itensAgot) return null;   // retrato antigo, sem esses dados
  const m = [];
  const itens = p.itensAgot.map(([prod, falta, um, baixo]) => baixo != null
    ? `${prod} (estoque de ${fmt(baixo)}${um ? ' ' + um : ''}, ${ESTOQUE_MINIMO} ou menos)`
    : `${prod} (faltam ${fmt(falta)}${um ? ' ' + um : ''})`).join(', ');
  const n = p.itensAgot.length;
  if (n && !p.parcial) m.push(['agnp', `Agotado e não aceita parcial: ${n} de ${p.linhas} ${p.linhas === 1 ? 'linha' : 'linhas'} sem estoque, o pedido inteiro fica parado. Faltando: ${itens}.`, `Faltando: ${itens}`]);
  else if (n) m.push(['ag', `Item agotado: ${n} de ${p.linhas} ${p.linhas === 1 ? "linha agotada" : "linhas agotadas"}. Faltando: ${itens}.`, `Faltando: ${itens}`]);
  if (p.itensFila?.length) {
    const f = p.itensFila.map(([prod, falta, um]) => `${prod} (faltam ${fmt(falta)}${um ? ' ' + um : ''})`).join(', ');
    m.push(['fila', `Sem estoque na fila por data de entrega: o estoque existe, mas pedidos com entrega antes já usam tudo. Faltando: ${f}.`, `Fila: ${f}`]);
  }
  if (p.ret.length) m.push(['ret', `Retido: ${p.ret.join(', ')}.`, p.ret.join(', ')]);
  if (p.agend) m.push(['agend', 'Cliente exige agenda e o pedido ainda não tem data marcada (cita).']);
  if (p.dreq) m.push(['dreq', 'Canal indústria: entrega na data requerida.']);
  if (p.pal) m.push(['pal', 'Cliente de carga paletizada.']);
  if (p.obs.length) m.push(['obs', `Anotação: ${p.obs.join(' / ')}`, `"${p.obs.join(' / ')}"`]);
  if (!m.length) m.push(['sem', 'A planilha não traz agotado, retenção, agenda nem anotação para este pedido.']);
  return m;
}
const motivosAtrasoHtml = ms => !ms ? '<span class="muted" title="Carregue a Pedidos Abertos de novo para ver o motivo">—</span>'
  : ms.map(([k, txt, det]) => `<span class="an-mat ${k}" title="${esc(txt)}">${esc(MOTIVOS_ATRASO[k])}</span>${det ? `<div class="an-mat-det">${esc(det)}</div>` : ''}`).join(' ');

// Atraso de um pedido em cada fonte, no dia do retrato.
function atrasoPS(p, dia) {
  if (!p) return null;
  if (p.atr) return { tipo: 'atrasado', dias: p.dias };
  if (p.lim === dia) return { tipo: 'hoje', dias: 0 };
  return { tipo: 'prazo', dias: 0 };
}
function atrasoBI(p, dia) {
  if (!p) return null;
  if (!p.lim) return { tipo: 'prazo', dias: 0 };
  if (p.lim === dia) return { tipo: 'hoje', dias: 0 };
  if (p.lim < dia) return { tipo: 'atrasado', dias: diasEntre(p.lim, dia) };
  return { tipo: 'prazo', dias: 0 };
}

// Números do dia de uma fonte (os mesmos que vão para o histórico).
// No BI, "atrasados" já inclui os que vencem hoje; na PS × WMS, quem vence hoje ainda está no prazo.
function resumoFonte(f, r, dia) {
  const at = r.analise.map(p => f === 'ps' ? atrasoPS(p, dia) : atrasoBI(p, dia));
  const hoje = at.filter(a => a.tipo === 'hoje').length, atrasados = at.filter(a => a.tipo === 'atrasado').length;
  return {
    analise: r.analise.length,
    atrasados: f === 'bi' ? atrasados + hoje : atrasados,
    venceHoje: hoje,
    noPrazo: at.filter(a => a.tipo === 'prazo').length,
    pedidosArquivo: Object.keys(r.todos).length,
    ...(f === 'ps' ? resumoMotivos(r.analise, at) : {}),
  };
}
// Pedidos em análise na PS × WMS por motivo (comercial ou logístico), com os atrasados de cada um.
function resumoMotivos(analise, at) {
  const m = { comercial: 0, logistico: 0, outros: 0, comercialAtr: 0, logisticoAtr: 0, porStatus: {} };
  analise.forEach((p, i) => {
    const mo = motivoPS(p.sps);
    if (!mo) return;
    const campo = mo.k === 'com' ? 'comercial' : mo.k === 'log' ? 'logistico' : 'outros';
    m[campo]++;
    if (at[i].tipo === 'atrasado' && campo !== 'outros') m[campo + 'Atr']++;
    m.porStatus[p.sps] = (m.porStatus[p.sps] || 0) + 1;
  });
  return m;
}

// ===================== SALVAR NO FIREBASE =====================
const cargaEhDeHoje = () => !!(LINHAS.length && INFO_CARGA?.em?.toDate && diaISO(INFO_CARGA.em.toDate()) === hojeISO());

async function salvarAnalise({ ps = false, psNova = false, bi = null }) {
  const dia = hojeISO();
  const dados = { dia }, resumo = { dia, versao: Date.now() };
  if (ps && LINHAS.length) {
    const r = retratoPS();
    // carteira recém-carregada: agora e por quem carregou; senão, os dados da carga que está na tela
    const em = !psNova && INFO_CARGA?.em?.toDate ? INFO_CARGA.em.toDate() : null;
    dados.ps = JSON.stringify(r);
    dados.psInfo = {
      arquivo: NOME_PED || INFO_CARGA?.nomePedidos || '',
      por: em ? INFO_CARGA.por : SESSAO.perfil.nome,
      em: em ? `${diaISO(em)} ${em.toTimeString().slice(0, 5)}` : agoraTexto(),
    };
    resumo.ps = resumoFonte('ps', r, dia);
    resumo.idsPs = r.analise.map(p => p.p);
  }
  if (bi) {
    const r = retratoBI(bi);
    dados.bi = JSON.stringify(r);
    dados.biInfo = { arquivo: bi.nome, por: SESSAO.perfil.nome, em: agoraTexto() };
    resumo.bi = resumoFonte('bi', r, dia);
    resumo.idsBi = r.analise.map(p => p.p);
  }
  if (!dados.ps && !dados.bi) return;
  await setDoc(doc(db, 'analise', dia), dados, { merge: true });
  await setDoc(doc(db, 'analiseDias', dia), resumo, { merge: true });
}

// ===================== LEITURA EM TEMPO REAL =====================
// Escuta o resumo dos últimos 90 dias. O retrato completo só é baixado para o dia mais recente.
function ouvirAnalise() {
  ANALISE.unsub?.();
  ANALISE.unsub = onSnapshot(query(collection(db, 'analiseDias'), orderBy('dia', 'desc'), limit(90)), async snap => {
    ANALISE.dias = snap.docs.map(d => d.data()).sort((a, b) => b.dia.localeCompare(a.dia));
    const d0 = ANALISE.dias[0];
    const chave = d0 ? `${d0.dia}|${d0.versao}` : '';
    if (chave !== ANALISE.docVersao) {
      ANALISE.docVersao = chave;
      ANALISE.doc = null;
      if (d0) {
        try {
          const s = await getDoc(doc(db, 'analise', d0.dia));
          const x = s.exists() ? s.data() : {};
          ANALISE.doc = { dia: d0.dia, ps: x.ps ? JSON.parse(x.ps) : null, bi: x.bi ? JSON.parse(x.bi) : null, psInfo: x.psInfo, biInfo: x.biInfo };
        } catch (e) { console.error(e); toast('Erro ao baixar os pedidos em análise: ' + authMsg(e), true); }
      }
    }
    if (tabAtual === 'analise' && !$('#app').hidden) render();
  }, err => { console.error(err); if (tabAtual === 'analise') toast('Sem acesso aos pedidos em análise: ' + authMsg(err), true); });
}

// ===================== CÁLCULO DA TELA =====================
// Motivo de um pedido estar em uma fonte e não na outra, ou de o atraso ser diferente.
function filtrosDoBI(texto) {
  const fretes = (texto.match(/Frete é ([^\n]+)/)?.[1] || '').split(/ ou |, /).map(s => norm(s)).filter(Boolean);
  const canais = [...texto.matchAll(/CUST_CHANNEL não é ([^\n]+)/g)].flatMap(m => m[1].split(/ ou |, /)).map(s => norm(s)).filter(s => s && s !== '(EM BRANCO)');
  return { fretes, canais, semAgenda: /Data Agenda é \(Em branco\)/.test(texto) };
}

function motivo(it, dia, ctx) {
  const { ps, bi } = it;
  if (ps && bi) {
    if (it.aBI.tipo !== 'prazo' && it.aPS.tipo !== 'atrasado' && bi.lim === dia) return ['Vence hoje', 'Vence hoje: o BI já conta como atraso; a PS × WMS ainda considera no prazo porque compara a hora.'];
    const atrBI = it.aBI.tipo !== 'prazo', atrPS = it.aPS.tipo === 'atrasado';
    if (atrBI !== atrPS) return ['Atraso diferente', `Data-limite diferente: PS × WMS ${brData(ps.lim) || 'sem data'}, BI ${brData(bi.lim) || 'sem data'}.`];
    return ['', ''];
  }
  if (ps && !bi) {
    if (!ctx.biCarregado) return ['', ''];
    const noBI = ctx.biTodos[ps.p];
    if (noBI) return ['Status diferente no BI', `No BI está como "${noBI[0]}". As planilhas foram extraídas em horários diferentes.`];
    const f = ctx.filtrosBI;
    if (ps.dped === dia) return ['Pedido de hoje', 'Pedido criado hoje e ainda não aparece no BI.'];
    if (ps.lib === dia) return ['Liberado hoje', `Pedido de ${brData(ps.dped)} liberado hoje (DataLiberPed) e ainda não aparece no BI.`];
    if (f.fretes.length && ps.frete && !f.fretes.includes(norm(ps.frete))) return ['Frete fora do BI', `Frete ${ps.frete}: o BI só traz ${f.fretes.join(' e ')}.`];
    if (f.canais.includes(norm(ps.canal))) return ['Canal fora do BI', `Canal ${ps.canal} fica fora do filtro do BI.`];
    if (f.semAgenda && ps.cita) return ['Tem agenda', `Tem agenda marcada (${brData(ps.cita)}): o BI só traz pedidos sem agenda.`];
    return ['Fora dos filtros do BI', 'Não aparece no BI. Os filtros do BI estão na aba Resumo do Excel exportado.'];
  }
  if (!ctx.psCarregado) return ['', ''];
  const naPS = ctx.psTodos[bi.p];
  if (naPS) return ['Status diferente na PS × WMS', `Na PS × WMS está como "${naPS[0]}". As planilhas foram extraídas em horários diferentes.`];
  return ['Fora da PS × WMS', 'Não está na carteira PS × WMS (pode já ter sido faturado ou cancelado).'];
}

// Nome do cliente pelo pedido, na carteira que está na tela (para os pedidos que saíram da análise).
let _nomes = null, _nomesDe = null;
function NOMES_CARTEIRA() {
  if (_nomesDe !== LINHAS) { _nomes = new Map(LINHAS.map(l => [l.pedido, l.nome])); _nomesDe = LINHAS; }
  return _nomes;
}

// Há quantos dias o pedido aparece em análise, seguidos, nos dias carregados (qualquer uma das fontes).
function emAnaliseDesde(pedido) {
  let desde = '', todoHistorico = true;
  for (const d of ANALISE.dias) {
    if ((d.idsPs || []).includes(pedido) || (d.idsBi || []).includes(pedido)) desde = d.dia;
    else { todoHistorico = false; break; }
  }
  return { desde, todoHistorico };
}

function calcularAnalise() {
  const D = ANALISE.dias[0], X = ANALISE.doc, dia = D.dia;
  const ps = X?.ps || null, bi = X?.bi || null;
  const ctx = {
    psCarregado: !!ps, biCarregado: !!bi,
    psTodos: ps?.todos || {}, biTodos: bi?.todos || {},
    filtrosBI: filtrosDoBI(bi?.filtros || ''),
  };
  // movimento de cada fonte em relação ao dia anterior em que ela foi carregada
  const fontes = {};
  for (const f of ['ps', 'bi']) {
    const r = f === 'ps' ? ps : bi;
    if (!r) { fontes[f] = null; continue; }
    const idsCampo = f === 'ps' ? 'idsPs' : 'idsBi';
    const ant = ANALISE.dias.slice(1).find(x => x[idsCampo]) || null;
    const ids = new Set(r.analise.map(p => p.p));
    const idsAnt = ant ? new Set(ant[idsCampo]) : null;
    fontes[f] = {
      r, ant, resumo: D[f] || resumoFonte(f, r, dia), resumoAnt: ant ? ant[f] : null,
      entraram: idsAnt ? [...ids].filter(p => !idsAnt.has(p)) : [],
      sairam: idsAnt ? [...idsAnt].filter(p => !ids.has(p)) : [],
      continuam: idsAnt ? [...ids].filter(p => idsAnt.has(p)) : [],
    };
  }
  // lista única de pedidos em análise (das duas fontes)
  const mapa = new Map();
  for (const p of ps?.analise || []) mapa.set(p.p, { pedido: p.p, ps: p, bi: null });
  for (const p of bi?.analise || []) { const it = mapa.get(p.p) || { pedido: p.p, ps: null, bi: null }; it.bi = p; mapa.set(p.p, it); }
  const itens = [...mapa.values()].map(it => {
    it.aPS = atrasoPS(it.ps, dia); it.aBI = atrasoBI(it.bi, dia);
    it.nome = it.ps?.nome || it.bi?.nome || ''; it.canal = it.ps?.canal || it.bi?.canal || '';
    it.uf = it.ps?.uf || it.bi?.uf || ''; it.cid = it.ps?.cid || it.bi?.cid || ''; it.frete = it.ps?.frete || it.bi?.frete || '';
    it.lim = it.ps?.lim || it.bi?.lim || '';
    it.mat = motivosAtraso(it.ps);
    it.mot = motivoPS(it.ps ? it.ps.sps : ctx.psTodos[it.pedido]?.[4] ?? null);
    [it.motivoCurto, it.motivo] = motivo(it, dia, ctx);
    it.fonte = it.ps && it.bi ? 'ambos' : it.ps ? 'ps' : 'bi';
    it.novoPS = !!fontes.ps?.entraram.includes(it.pedido); it.novoBI = !!fontes.bi?.entraram.includes(it.pedido);
    Object.assign(it, emAnaliseDesde(it.pedido));
    it.maxAtraso = Math.max(it.aPS?.dias || 0, it.aBI?.dias || 0);
    return it;
  }).sort((a, b) => b.maxAtraso - a.maxAtraso || a.pedido.localeCompare(b.pedido));

  // pedidos que saíram da análise e onde estão agora
  const sairam = [];
  for (const f of ['ps', 'bi']) for (const p of fontes[f]?.sairam || []) {
    const todos = f === 'ps' ? ctx.psTodos : ctx.biTodos;
    const agora = todos[p] ? `Agora está como "${todos[p][0]}"` : f === 'ps' ? 'Saiu da carteira (faturado ou cancelado)' : 'Não está mais na planilha do BI';
    sairam.push({ pedido: p, fonte: f, agora, desde: fontes[f].ant.dia, nome: NOMES_CARTEIRA().get(p) || '' });
  }

  // atrasos de todos os pedidos do BI, contados pelas duas regras
  let comp = null;
  if (ps && bi) {
    comp = { total: 0, biAtr: 0, psAtr: 0, soBIhoje: 0, soBIoutros: 0, soPS: 0, foraPS: 0 };
    for (const [p, [, lim]] of Object.entries(bi.todos)) {
      comp.total++;
      const bAtr = !!lim && lim <= dia, t = ps.todos[p];
      if (!t) { comp.foraPS++; if (bAtr) comp.biAtr++; continue; }
      const pAtr = t[3] === 1;
      if (bAtr) comp.biAtr++;
      if (pAtr) comp.psAtr++;
      if (bAtr && !pAtr) lim === dia ? comp.soBIhoje++ : comp.soBIoutros++;
      if (pAtr && !bAtr) comp.soPS++;
    }
  }
  return { dia, D, X, ps, bi, ctx, fontes, itens, sairam, comp };
}

// ===================== TELA =====================
const deltaHtml = (atual, ant, diaAnt) => {
  if (ant == null) return '<span class="an-delta neutro">sem dia anterior</span>';
  const d = atual - ant;
  const cls = d > 0 ? 'sobe' : d < 0 ? 'desce' : 'neutro';
  const txt = d > 0 ? `▲ ${fmt(d)}` : d < 0 ? `▼ ${fmt(-d)}` : '= igual';
  return `<span class="an-delta ${cls}" title="Era ${fmt(ant)} em ${brData(diaAnt)}">${txt} vs ${brDiaMes(diaAnt)}</span>`;
};
const atrasoHtml = (a, carregado) => {
  if (!carregado) return '<span class="muted">não carregado</span>';
  if (!a) return '<span class="muted">—</span>';
  if (a.tipo === 'atrasado') return `<span class="late">${a.dias} ${a.dias === 1 ? 'dia' : 'dias'}</span>`;
  if (a.tipo === 'hoje') return '<span class="warn">vence hoje</span>';
  return '<span class="muted">no prazo</span>';
};

function cartaoFonte(f, c) {
  const nome = FONTE_NOME[f];
  const info = c.X?.[f + 'Info'];
  const F = c.fontes[f];
  const ultimo = ANALISE.dias.find(d => d[f]);
  if (!F) {
    return `<div class="an-card" style="--c:var(--fonte-${f})"><div class="an-card-t">${nome}</div>
      <p class="an-vazio">${icone('circle-alert')}Não carregada em ${brData(c.dia)}.${ultimo ? ` Última carga: ${brData(ultimo.dia)}.` : ''}<br>
      ${f === 'bi' ? 'Carregue a planilha "Linhas Pedido" do BI.' : 'Carregue a planilha de Pedidos Abertos (a mesma da carteira).'}</p></div>`;
  }
  const r = F.resumo, a = F.resumoAnt, diaAnt = F.ant?.dia;
  const mov = F.ant ? `<div class="an-mov">
      <button data-filtro="ent-${f}"><b>${fmt(F.entraram.length)}</b> entraram</button>
      <button data-filtro="sai-${f}"><b>${fmt(F.sairam.length)}</b> saíram</button>
      <button data-filtro="cont-${f}"><b>${fmt(F.continuam.length)}</b> continuam</button>
      <span class="muted">desde ${brDiaMes(diaAnt)}</span></div>`
    : '<div class="an-mov"><span class="muted">O movimento (entraram e saíram) aparece a partir do próximo dia carregado.</span></div>';
  const regra = f === 'ps'
    ? 'Atrasado = StatusEntrega_Transit "Atrasado" (compara data e hora). Quem vence hoje ainda conta como no prazo.'
    : 'Atrasado = data-limite até hoje, inclusive. Os que vencem hoje já estão somados em atrasados.';
  return `<div class="an-card" style="--c:var(--fonte-${f})">
    <div class="an-card-t">${nome}<span class="an-card-info" title="${esc(info?.arquivo || '')}">${info ? `carregada ${esc(brData(info.em))} ${esc(info.em.slice(11))} por ${esc(info.por)}` : ''}</span></div>
    <div class="an-grande" data-filtro="${f}"><b>${fmt(r.analise)}</b><span>pedidos em análise</span>${deltaHtml(r.analise, a?.analise, diaAnt)}</div>
    <div class="an-nums">
      <div data-filtro="atr-${f}"><b class="late">${fmt(r.atrasados)}</b><span>atrasados</span>${deltaHtml(r.atrasados, a?.atrasados, diaAnt)}</div>
      <div><b class="warn">${fmt(r.venceHoje)}</b><span>${f === 'bi' ? 'vencem hoje (já nos atrasados)' : 'vencem hoje (no prazo)'}</span></div>
      <div><b>${fmt(r.noPrazo)}</b><span>no prazo</span></div>
    </div>
    ${mov}
    <p class="an-regra">${icone('info')}${regra}</p>
  </div>`;
}

// Motivo da análise (StatusPS) na PS × WMS: comercial ou logístico.
function painelMotivos(c) {
  const F = c.fontes.ps;
  if (!F) return '';
  const m = resumoMotivos(F.r.analise, F.r.analise.map(p => atrasoPS(p, c.dia)));
  if (!m.comercial && !m.logistico && !m.outros) return `<div class="panel"><h2>${icone('tags')}Motivo da análise (StatusPS)</h2>
    <p class="note" style="margin:0">A planilha carregada não traz o StatusPS. Carregue a Pedidos Abertos de novo para ver o motivo.</p></div>`;
  const a = F.resumoAnt, diaAnt = F.ant?.dia, total = m.comercial + m.logistico + m.outros;
  const codigos = k => Object.entries(m.porStatus).filter(([n]) => motivoPS(+n).k === k).sort((x, y) => x[0] - y[0])
    .map(([n, q]) => `<li data-sps="=${n}" title="Ver só o StatusPS ${n}">StatusPS <b>${fmt(+n)}</b>: ${fmt(q)} ${q === 1 ? 'pedido' : 'pedidos'}</li>`).join('');
  // motivo do atraso dentro de cada grupo (um pedido pode ter mais de um motivo)
  const porMotivo = k => {
    const q = {};
    let semDados = 0;
    for (const p of F.r.analise) {
      if (motivoPS(p.sps)?.k !== k) continue;
      const ms = motivosAtraso(p);
      if (!ms) { semDados++; continue; }
      for (const [mk] of ms) q[mk] = (q[mk] || 0) + 1;
    }
    if (semDados) return '<p class="note" style="margin:4px 0 0">Carregue a Pedidos Abertos de novo para ver o motivo do atraso.</p>';
    const itens = Object.keys(MOTIVOS_ATRASO).filter(mk => q[mk])
      .map(mk => `<li data-mat="${mk}" data-grupo="${k}" title="Ver estes pedidos na lista"><span class="an-mat ${mk}">${MOTIVOS_ATRASO[mk]}</span> <b>${fmt(q[mk])}</b></li>`).join('');
    return itens ? `<div class="an-mat-lista"><span>Motivo do atraso</span><ul>${itens}</ul></div>` : '';
  };
  const bloco = (k, campo, regra) => `<div class="an-mot-bloco ${k}" data-sps="${k}" title="Ver só estes pedidos na lista">
      <div class="an-mot-t">${MOTIVOS_PS[k]}<span>${regra}</span></div>
      <div class="an-mot-n"><b>${fmt(m[campo])}</b><span>pedidos · ${total ? Math.round(m[campo] / total * 100) : 0}%</span>${deltaHtml(m[campo], a?.[campo], diaAnt)}</div>
      <div class="an-mot-atr"><b class="late">${fmt(m[campo + 'Atr'])}</b> atrasados</div>
      <ul>${codigos(k)}</ul>
      ${porMotivo(k)}
    </div>`;
  return `<div class="panel"><h2>${icone('tags')}Motivo da análise (StatusPS) · ${brData(c.dia)}</h2>
    <div class="an-mot-grade">
      ${bloco('com', 'comercial', 'StatusPS até 20')}
      ${bloco('log', 'logistico', 'StatusPS 30 ou mais')}
    </div>
    ${(() => { const q = Object.entries(m.porStatus).filter(([n]) => +n >= 40).reduce((t, [, v]) => t + v, 0);
      return `<p class="an-texto" style="margin:10px 0 0"><button class="btn sm" data-sps="ge40">${icone('filter')}StatusPS 40 ou mais: <b>${fmt(q)}</b> ${q === 1 ? 'pedido' : 'pedidos'}</button></p>`; })()}
    ${m.outros ? `<p class="note" style="margin:8px 0 0">${fmt(m.outros)} pedidos com StatusPS entre 21 e 29, fora das duas faixas.</p>` : ''}
    <p class="an-regra">${icone('info')}Motivo do atraso, pela PS × WMS: agotado (Qtde_Status_DISPO menor que o Backorder, ou estoque no WMS de ${ESTOQUE_MINIMO} ou menos), com ou sem parcial (SHIP_PARTIAL_FLAG); sem estoque na fila (o estoque do item é dividido por data de entrega e os pedidos mais antigos já usam tudo); retenção (RetencaoPedido e RetencaoLinha); cliente que exige agenda sem cita; indústria; paletizado; e a anotação manual da planilha (OBS ou Coluna1). Um pedido pode ter mais de um motivo.</p>
    <p class="an-regra">${icone('info')}Vem da coluna StatusPS da planilha Pedidos Abertos (People). Só a PS × WMS tem essa coluna; para os pedidos que estão só no BI, a lista mostra o StatusPS que o pedido tem na carteira.</p>
  </div>`;
}

function painelComparacao(c) {
  if (!c.ps || !c.bi) return `<div class="panel"><h2>${icone('git-compare')}PS × WMS e BI lado a lado</h2>
    <p class="note" style="margin:0">Carregue as duas planilhas no mesmo dia para comparar.</p></div>`;
  const nos2 = c.itens.filter(i => i.fonte === 'ambos').length;
  const soPS = c.itens.filter(i => i.fonte === 'ps'), soBI = c.itens.filter(i => i.fonte === 'bi');
  const agrupar = lista => Object.entries(lista.reduce((m, i) => (m[i.motivoCurto || 'Sem motivo identificado'] = (m[i.motivoCurto || 'Sem motivo identificado'] || 0) + 1, m), {}))
    .sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><b>${fmt(n)}</b> ${esc(k)}</li>`).join('');
  const k = c.comp;
  return `<div class="panel"><h2>${icone('git-compare')}PS × WMS e BI lado a lado · ${brData(c.dia)}</h2>
    <div class="an-comp">
      <div data-filtro="ambos"><b>${fmt(nos2)}</b><span>em análise nas duas</span></div>
      <div data-filtro="so-ps" style="--c:var(--fonte-ps)"><b>${fmt(soPS.length)}</b><span>só na PS × WMS</span>${soPS.length ? `<ul>${agrupar(soPS)}</ul>` : ''}</div>
      <div data-filtro="so-bi" style="--c:var(--fonte-bi)"><b>${fmt(soBI.length)}</b><span>só no BI</span>${soBI.length ? `<ul>${agrupar(soBI)}</ul>` : ''}</div>
    </div>
    <h3 class="an-sub">Atrasos em todos os pedidos do BI (não só em análise)</h3>
    <p class="an-texto">O BI tem <b>${fmt(k.total)}</b> pedidos. Pela regra do BI, <b>${fmt(k.biAtr)}</b> estão atrasados;
      a PS × WMS conta <b>${fmt(k.psAtr)}</b> atrasados nesses mesmos pedidos.</p>
    <ul class="an-lista">
      <li><b>${fmt(k.soBIhoje)}</b> vencem hoje: o BI já conta como atraso e a PS × WMS ainda não (compara a hora).</li>
      ${k.soBIoutros ? `<li><b>${fmt(k.soBIoutros)}</b> atrasados no BI e no prazo na PS × WMS por data-limite diferente.</li>` : ''}
      ${k.soPS ? `<li><b>${fmt(k.soPS)}</b> atrasados na PS × WMS e no prazo no BI.</li>` : ''}
      ${k.foraPS ? `<li><b>${fmt(k.foraPS)}</b> pedidos do BI não estão na PS × WMS.</li>` : ''}
    </ul>
  </div>`;
}

function graficoEvolucao() {
  const dias = ANALISE.dias.slice(0, 20).reverse();
  if (dias.length < 2) return `<div class="panel"><h2>${icone('chart-column')}Evolução diária</h2>
    <p class="note" style="margin:0">O gráfico aparece a partir do segundo dia carregado. Hoje é o primeiro dia do histórico (${brData(ANALISE.dias[0].dia)}).</p></div>`;
  const max = Math.max(1, ...dias.flatMap(d => [d.ps?.analise || 0, d.bi?.analise || 0]));
  const W = 46, H = 150, T = 18;   // T: espaço no topo para o número da barra mais alta
  const barras = dias.map((d, i) => {
    const x = i * W + 6;
    const bar = (v, dx, f) => v == null ? '' : `<rect x="${x + dx}" y="${T + H - v / max * H}" width="15" height="${Math.max(1, v / max * H)}" rx="3" fill="var(--fonte-${f})"><title>${FONTE_NOME[f]} ${brData(d.dia)}: ${v} em análise</title></rect>
      <text x="${x + dx + 7.5}" y="${T + H - v / max * H - 4}" text-anchor="middle" class="an-g-v">${v}</text>`;
    return bar(d.ps?.analise, 0, 'ps') + bar(d.bi?.analise, 17, 'bi') + `<text x="${x + 16}" y="${T + H + 16}" text-anchor="middle" class="an-g-d">${brDiaMes(d.dia)}</text>`;
  }).join('');
  const linhas = ANALISE.dias.slice(0, 15).map(d => `<tr><td>${brData(d.dia)}</td>
    <td class="num">${d.ps ? fmt(d.ps.analise) : '—'}</td><td class="num">${d.ps?.comercial != null ? fmt(d.ps.comercial) : '—'}</td><td class="num">${d.ps?.logistico != null ? fmt(d.ps.logistico) : '—'}</td><td class="num">${d.ps ? fmt(d.ps.atrasados) : '—'}</td>
    <td class="num">${d.bi ? fmt(d.bi.analise) : '—'}</td><td class="num">${d.bi ? fmt(d.bi.atrasados) : '—'}</td></tr>`).join('');
  return `<div class="panel"><h2>${icone('chart-column')}Evolução diária: pedidos em análise</h2>
    <div class="an-legenda"><span style="--c:var(--fonte-ps)">PS × WMS</span><span style="--c:var(--fonte-bi)">BI</span></div>
    <div class="an-grafico"><svg viewBox="0 0 ${dias.length * W + 12} ${T + H + 24}" width="${dias.length * W + 12}" height="${T + H + 24}">${barras}</svg></div>
    <div class="wrap"><table class="an-hist"><thead><tr><th>Dia</th><th class="num">PS × WMS em análise</th><th class="num">Comercial</th><th class="num">Logístico</th><th class="num">PS × WMS atrasados</th><th class="num">BI em análise</th><th class="num">BI atrasados</th></tr></thead><tbody>${linhas}</tbody></table></div>
  </div>`;
}

const FILTROS_ANALISE = {
  todos: ['Todos', () => true],
  ambos: ['Nas duas', i => i.fonte === 'ambos'],
  'so-ps': ['Só PS × WMS', i => i.fonte === 'ps'],
  'so-bi': ['Só BI', i => i.fonte === 'bi'],
  atrasados: ['Atrasados', i => i.aPS?.tipo === 'atrasado' || (i.aBI && i.aBI.tipo !== 'prazo')],
  diferenca: ['Com diferença', i => !!i.motivoCurto],
  novos: ['Entraram hoje', i => i.novoPS || i.novoBI],
};
const filtroExtra = {
  ps: i => !!i.ps, bi: i => !!i.bi,
  'atr-ps': i => i.aPS?.tipo === 'atrasado', 'atr-bi': i => !!i.aBI && i.aBI.tipo !== 'prazo',
  'ent-ps': i => i.novoPS, 'ent-bi': i => i.novoBI,
  'cont-ps': i => !!i.ps && !i.novoPS && !!ANALISE.dias.slice(1).find(x => x.idsPs),
  'cont-bi': i => !!i.bi && !i.novoBI && !!ANALISE.dias.slice(1).find(x => x.idsBi),
};
const NOME_FILTRO_EXTRA = { ps: 'Em análise na PS × WMS', bi: 'Em análise no BI', 'atr-ps': 'Atrasados na PS × WMS', 'atr-bi': 'Atrasados no BI',
  'ent-ps': 'Entraram na PS × WMS', 'ent-bi': 'Entraram no BI', 'cont-ps': 'Continuam na PS × WMS', 'cont-bi': 'Continuam no BI' };

// Filtro por StatusPS: os códigos marcados (vazio = todos). Vale para os pedidos do BI também:
// o StatusPS deles vem da PS × WMS (carteira). 'sem' = pedido sem StatusPS.
const chaveSPS = i => i.mot ? String(i.mot.sps) : 'sem';
const filtroSPS = i => !ANALISE.sps.length || ANALISE.sps.includes(chaveSPS(i));
const nomeFiltroSPS = () => !ANALISE.sps.length ? '' : 'StatusPS ' + ANALISE.sps.map(k => k === 'sem' ? 'sem status' : k).join(', ');
// Atalhos do quadro "Motivo da análise": viram a lista de códigos correspondente.
function codigosDoAtalho(atalho, c) {
  const cods = [...new Set(c.itens.map(chaveSPS))].filter(k => k !== 'sem').map(Number);
  const pega = fn => cods.filter(fn).sort((a, b) => a - b).map(String);
  if (atalho === 'com') return pega(n => n <= 20);
  if (atalho === 'log') return pega(n => n >= 30);
  if (atalho === 'ge40') return pega(n => n >= 40);
  return [atalho.slice(1)];
}

const nomeFiltroLista = (f = ANALISE.filtro) => FILTROS_ANALISE[f]?.[0] || NOME_FILTRO_EXTRA[f]
  || (f.startsWith('mt-') ? `Motivo do atraso: ${MOTIVOS_ATRASO[f.slice(3)]}` : 'Todos');

function itensFiltrados(c) {
  const f = ANALISE.filtro, b = norm(ANALISE.busca);
  const fn = FILTROS_ANALISE[f]?.[1] || filtroExtra[f] || (f.startsWith('mt-') ? i => !!i.mat?.some(([k]) => k === f.slice(3)) : () => true);
  const lista = ANALISE.lista.length ? new Set(ANALISE.lista) : null;
  return c.itens.filter(i => fn(i) && filtroSPS(i) && (!lista || lista.has(i.pedido)) && (!b || norm(`${i.pedido} ${i.nome} ${i.cid} ${i.canal} ${i.uf} ${i.mot?.nome || ''} ${(i.mat || []).map(([k]) => MOTIVOS_ATRASO[k]).join(' ')}`).includes(b)));
}

// Chips de StatusPS: cada código que aparece nos pedidos em análise, com a quantidade.
function seletorSPS(c) {
  const qtd = {};
  for (const i of c.itens) qtd[chaveSPS(i)] = (qtd[chaveSPS(i)] || 0) + 1;
  const cods = Object.keys(qtd).sort((a, b) => (a === 'sem') - (b === 'sem') || a - b);
  const chip = k => {
    const m = k === 'sem' ? null : motivoPS(+k);
    return `<button class="chip an-sps-chip ${m ? m.k : ''} ${ANALISE.sps.includes(k) ? 'on' : ''}" data-sps-cod="${k}" title="${m ? `${m.nome}: StatusPS ${k}` : 'Pedidos sem StatusPS (não estão na PS × WMS)'}">${k === 'sem' ? 'Sem status' : k} <small>${fmt(qtd[k])}</small></button>`;
  };
  return `<div class="an-sps-barra">${icone('tags')}<span class="rot">StatusPS</span>
    <button class="chip ${!ANALISE.sps.length ? 'on' : ''}" data-sps-cod="">Todos</button>${cods.map(chip).join('')}
    <span class="an-sps-sep"></span>
    <button class="chip" data-sps="com" title="Marca os códigos até 20">Comercial</button><button class="chip" data-sps="log" title="Marca os códigos 30 ou mais">Logístico</button><button class="chip" data-sps="ge40" title="Marca os códigos 40 ou mais">40 ou mais</button>
  </div>`;
}

// Resultado da lista colada: quantos estão em análise e onde estão os que não estão.
function quadroLista(c) {
  if (!ANALISE.lista.length) return '';
  const emAnalise = new Set(c.itens.map(i => i.pedido));
  const achados = ANALISE.lista.filter(p => emAnalise.has(p)), fora = ANALISE.lista.filter(p => !emAnalise.has(p));
  const onde = p => {
    const ps = c.ctx.psTodos[p]?.[0], bi = c.ctx.biTodos[p]?.[0];
    if (!ps && !bi) return 'não está na carteira nem no BI (faturado, cancelado ou número errado)';
    return [c.ctx.psCarregado ? `PS × WMS: ${ps || 'não está'}` : '', c.ctx.biCarregado ? `BI: ${bi || 'não está'}` : ''].filter(Boolean).join(' · ');
  };
  return `<div class="an-lista-colada">
    <div class="an-lc-t">${icone('clipboard-list')}<b>Lista colada: ${fmt(ANALISE.lista.length)} pedidos</b>
      <span class="an-mat" style="--c:var(--st-agok)">${fmt(achados.length)} em análise</span>
      ${fora.length ? `<span class="an-mat ret">${fmt(fora.length)} não estão em análise</span>` : ''}
      <button class="btn sm" id="anListaLimpa">${icone('x')}Tirar lista</button></div>
    ${fora.length ? `<ul>${fora.map(p => `<li><b>${esc(p)}</b>: ${esc(onde(p))}</li>`).join('')}</ul>` : ''}
  </div>`;
}

function tabelaAnalise(c) {
  const lista = itensFiltrados(c);
  const chips = Object.entries(FILTROS_ANALISE).map(([k, [n]]) => `<button class="chip ${ANALISE.filtro === k ? 'on' : ''}" data-filtro="${k}">${n}</button>`).join('')
    + (filtroExtra[ANALISE.filtro] || ANALISE.filtro.startsWith('mt-') ? `<button class="chip on" data-filtro="todos" title="Tirar este filtro">${nomeFiltroLista()} ✕</button>` : '');
  const linhas = lista.map(i => `<tr>
    <td><b>${esc(i.pedido)}</b>${i.novoPS || i.novoBI ? ' <span class="an-novo" title="Entrou em análise desde o dia anterior">novo</span>' : ''}</td>
    <td class="cli" title="${esc(i.nome)}">${esc(i.nome)}</td><td>${motivoPSHtml(i.mot, !i.ps)}</td><td class="an-mat-td">${i.ps ? motivosAtrasoHtml(i.mat) : '<span class="muted" title="Só a PS × WMS traz esses dados">—</span>'}</td><td>${esc(i.canal)}</td><td>${esc(i.uf)}</td><td>${esc(i.frete)}</td>
    <td>${c.ctx.psCarregado ? (i.ps ? '<span class="an-sim" style="--c:var(--fonte-ps)">sim</span>' : `<span class="muted">${esc(c.ctx.psTodos[i.pedido]?.[0] || 'não está')}</span>`) : '<span class="muted">não carregada</span>'}</td>
    <td>${c.ctx.biCarregado ? (i.bi ? '<span class="an-sim" style="--c:var(--fonte-bi)">sim</span>' : `<span class="muted">${esc(c.ctx.biTodos[i.pedido]?.[0] || 'não está')}</span>`) : '<span class="muted">não carregado</span>'}</td>
    <td>${i.ps ? atrasoHtml(i.aPS, true) : '<span class="muted">—</span>'}</td>
    <td>${i.bi ? atrasoHtml(i.aBI, true) : '<span class="muted">—</span>'}</td>
    <td>${brData(i.lim)}</td>
    <td title="${i.todoHistorico ? 'Desde o primeiro dia do histórico' : ''}">${brData(i.desde)}${i.todoHistorico && ANALISE.dias.length > 1 ? ' ou antes' : ''}${i.desde && i.desde !== c.dia ? ` <span class="muted">(${diasEntre(i.desde, c.dia)} d)</span>` : ''}</td>
    <td class="num">${i.ps ? i.ps.linhas : i.bi.linhas}</td>
    <td class="num">${i.ps ? brl(i.ps.valor) : '<span class="muted">—</span>'}</td>
    <td class="an-obs">${esc(i.motivo)}</td></tr>`).join('');
  return `<div class="panel" id="anLista"><div class="an-lista-cab"><h2>${icone('list')}Pedidos em análise · ${brData(c.dia)}</h2>
    <button class="btn sm primary" id="btnExportLista" ${lista.length ? '' : 'disabled'} title="Baixa só os pedidos que estão na lista, com os filtros aplicados">${icone('file-down')}Exportar esta lista (${fmt(lista.length)})</button></div>
    ${seletorSPS(c)}
    <div class="an-filtros">${chips}<button class="btn sm" id="anColarBtn" title="Cole a lista de pedidos que o comercial mandou (Teams, e-mail, Excel)">${icone('clipboard-paste')}Colar lista de pedidos</button>
      <div class="busca an-busca">${icone('search')}<input id="anBusca" type="search" placeholder="Buscar pedido, cliente, cidade… ou colar lista" value="${esc(ANALISE.busca)}"></div></div>
    <div class="an-colar" id="anColar" hidden>
      <textarea id="anColarTxt" rows="5" placeholder="Cole aqui os pedidos, um por linha ou separados por espaço, vírgula ou ponto e vírgula. Ex.:&#10;DBP0608444&#10;DBP0608540"></textarea>
      <div><button class="btn sm primary" id="anColarOk">${icone('filter')}Filtrar estes pedidos</button> <button class="btn sm" id="anColarCancela">Cancelar</button></div>
    </div>
    ${quadroLista(c)}
    <div class="note" style="margin:0 0 8px">${fmt(lista.length)} de ${fmt(c.itens.length)} pedidos${ANALISE.sps.length ? ` · ${esc(nomeFiltroSPS())}` : ''} · ordenados pelo maior atraso</div>
    <div class="wrap an-rolagem"><table class="ped an-tab"><thead><tr>
      <th>Pedido</th><th>Cliente</th><th title="StatusPS do People: até 20 comercial, 30 ou mais logístico">Motivo</th><th title="Pela PS × WMS: agotado, retenção, agenda, indústria, paletizado, anotação">Motivo do atraso</th><th>Canal</th><th>UF</th><th>Frete</th><th>PS × WMS</th><th>BI</th>
      <th>Atraso PS × WMS</th><th>Atraso BI</th><th>Data-limite</th><th>Em análise desde</th><th class="num">Linhas</th><th class="num">Valor pend.</th><th>Observação</th>
    </tr></thead><tbody>${linhas || `<tr><td colspan="16" class="muted">Nenhum pedido neste filtro.</td></tr>`}</tbody></table></div>
  </div>`;
}

function tabelaSairam(c) {
  if (!c.sairam.length) return '';
  return `<div class="panel" id="anSairam"><h2>${icone('log-out')}Saíram da análise</h2>
    <div class="wrap"><table class="an-tab"><thead><tr><th>Pedido</th><th>Cliente</th><th>Fonte</th><th>Em análise em</th><th>Situação em ${brData(c.dia)}</th></tr></thead><tbody>
    ${c.sairam.map(s => `<tr><td><b>${esc(s.pedido)}</b></td><td>${esc(s.nome) || '<span class="muted">não está mais na carteira</span>'}</td><td><span class="an-sim" style="--c:var(--fonte-${s.fonte})">${FONTE_NOME[s.fonte]}</span></td><td>${brData(s.desde)}</td><td>${esc(s.agora)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

function renderAnalise() {
  const el = $('#tab-analise');
  const pode = podeAtualizar();
  const carregar = pode ? `<label class="btn sm" title="Selecione a planilha Linhas Pedido do BI. Pode selecionar junto a Pedidos Abertos.">${icone('upload')}Carregar planilhas
    <input type="file" id="fileAnalise" accept=".xlsx,.xlsm,.xls" multiple hidden></label>` : '';
  const vazio = !ANALISE.dias.length;
  const c = vazio ? null : calcularAnalise();
  el.innerHTML = `<div class="an-cab">
      <div><h2>${icone('file-search')}Pedidos em análise</h2>
        <p class="note">${vazio ? 'Nenhum dia carregado ainda.' : `Retrato de <b>${brData(c.dia)}</b>${ANALISE.dias.length > 1 ? ` · ${ANALISE.dias.length} dias no histórico` : ' · primeiro dia do histórico'}`}</p></div>
      <div class="an-acoes">${carregar}<button class="btn sm primary" id="btnExportAnalise" ${vazio ? 'disabled' : ''}>${icone('file-down')}Exportar Excel</button></div>
    </div>
    ${vazio ? `<div class="panel"><p class="an-texto">${pode
      ? 'Clique em <b>Carregar planilhas</b> e escolha a <b>Linhas Pedido</b> do BI. A PS × WMS é a mesma Pedidos Abertos da carteira: se ela já foi carregada hoje, entra sozinha na comparação.'
      : 'Assim que o setor de Carteira carregar as planilhas do dia, os pedidos em análise aparecem aqui.'}</p></div>`
    : `<div class="an-fontes">${cartaoFonte('ps', c)}${cartaoFonte('bi', c)}</div>
       ${painelMotivos(c)}${painelComparacao(c)}${graficoEvolucao()}${tabelaAnalise(c)}${tabelaSairam(c)}`}`;

  $('#fileAnalise') && ($('#fileAnalise').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = ''));
  $('#btnExportAnalise').onclick = exportarAnalise;
  $('#btnExportLista') && ($('#btnExportLista').onclick = exportarLista);
  el.querySelectorAll('[data-filtro]').forEach(b => b.onclick = () => {
    if (b.dataset.filtro.startsWith('sai-')) return $('#anSairam')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ANALISE.filtro = b.dataset.filtro; render(true);
    if (!b.classList.contains('chip')) $('#anLista')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el.querySelectorAll('[data-mat]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    ANALISE.filtro = 'mt-' + b.dataset.mat; ANALISE.sps = codigosDoAtalho(b.dataset.grupo, c); render(true);
    $('#anLista')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el.querySelectorAll('[data-sps]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    ANALISE.sps = codigosDoAtalho(b.dataset.sps, c); render(true);
    $('#anLista')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el.querySelectorAll('[data-sps-cod]').forEach(b => b.onclick = () => {
    const k = b.dataset.spsCod;
    ANALISE.sps = !k ? [] : ANALISE.sps.includes(k) ? ANALISE.sps.filter(x => x !== k) : [...ANALISE.sps, k].sort((a, b) => (a === 'sem') - (b === 'sem') || a - b);
    render(true);
  });
  // lista de pedidos colada
  const aplicarLista = peds => { ANALISE.lista = peds; ANALISE.filtro = 'todos'; ANALISE.sps = []; ANALISE.busca = ''; render(true); $('#anLista')?.scrollIntoView({ block: 'start' }); };
  if ($('#anColarBtn')) {
    $('#anColarBtn').onclick = () => { $('#anColar').hidden = !$('#anColar').hidden; if (!$('#anColar').hidden) $('#anColarTxt').focus(); };
    $('#anColarCancela').onclick = () => { $('#anColar').hidden = true; };
    $('#anColarOk').onclick = () => {
      const peds = pedidosDoTexto($('#anColarTxt').value);
      if (!peds.length) return toast('Nenhum número de pedido encontrado no texto colado', true);
      aplicarLista(peds);
    };
    colarLista($('#anBusca'), aplicarLista);
  }
  $('#anListaLimpa') && ($('#anListaLimpa').onclick = () => { ANALISE.lista = []; render(true); });
  const busca = $('#anBusca');
  if (busca) {
    let t; busca.oninput = () => { clearTimeout(t); t = setTimeout(() => { ANALISE.busca = busca.value; render(true); const n = $('#anBusca'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  }
}

// ===================== EXPORTAÇÃO =====================
// Filtros da lista em texto, para o cabeçalho do Excel.
function textoFiltrosLista() {
  const f = [];
  if (ANALISE.filtro !== 'todos') f.push(nomeFiltroLista());
  if (ANALISE.sps.length) f.push(nomeFiltroSPS());
  if (ANALISE.busca) f.push(`busca "${ANALISE.busca}"`);
  if (ANALISE.lista.length) f.push(`lista colada (${ANALISE.lista.length} pedidos)`);
  return f.length ? f.join(' · ') : 'nenhum (todos os pedidos em análise)';
}

// Excel resumido: só os pedidos da lista, como estão filtrados na tela, em uma aba.
async function exportarLista() {
  if (!ANALISE.dias.length) return;
  const c = calcularAnalise(), lista = itensFiltrados(c);
  if (!lista.length) return toast('Nenhum pedido na lista para exportar', true);
  const atraso = i => {
    const a = i.ps ? i.aPS : i.aBI;
    return !a ? '' : a.tipo === 'atrasado' ? `${a.dias} ${a.dias === 1 ? 'dia' : 'dias'}` : a.tipo === 'hoje' ? 'vence hoje' : 'no prazo';
  };
  const onde = i => i.fonte === 'ambos' ? 'PS × WMS e BI' : i.fonte === 'ps' ? 'Só PS × WMS' : 'Só BI';
  const cab = ['Pedido', 'Cliente', 'Motivo da análise', 'StatusPS', 'Motivo do atraso', 'Detalhe do atraso', 'Atraso', 'Data-limite',
    'Em análise desde', 'Em análise em', 'Canal', 'UF', 'Cidade', 'Frete', 'Linhas', 'Valor pendente'];
  const linhas = lista.map(i => [
    i.pedido, i.nome, i.mot ? i.mot.nome : '', i.mot ? i.mot.sps : '',
    i.mat ? i.mat.map(([k]) => MOTIVOS_ATRASO[k]).join(' + ') : '',
    i.mat ? i.mat.map(([k, , det]) => det).filter(Boolean).join(' · ') : '',
    atraso(i), brData(i.lim), brData(i.desde), onde(i), i.canal, i.uf, i.cid, i.frete,
    i.ps ? i.ps.linhas : i.bi.linhas, i.ps ? i.ps.valor : '',
  ]);
  const topo = [
    [`Pedidos em análise · ${brData(c.dia)}`],
    [`Filtros: ${textoFiltrosLista()}`],
    [`${fmt(lista.length)} de ${fmt(c.itens.length)} pedidos · atraso pela PS × WMS (pelo BI quando o pedido só está no BI)`],
    [],
  ];
  const ws = XLSX.utils.aoa_to_sheet([...topo, cab, ...linhas]);
  ws['!cols'] = [12, 34, 16, 9, 30, 50, 11, 12, 15, 15, 14, 5, 18, 7, 7, 14].map(wch => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: topo.length, c: 0 }, e: { r: topo.length + linhas.length, c: cab.length - 1 } }) };
  formatarTabela(ws, { cab: topo.length });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
  await gravarExcel(wb, `pedidos_em_analise_${c.dia}_lista.xlsx`);
  toast(`Exportados ${fmt(lista.length)} pedidos da lista`);
}

async function exportarAnalise() {
  if (!ANALISE.dias.length) return;
  const c = calcularAnalise();
  const txtAtraso = a => !a ? '' : a.tipo === 'atrasado' ? `${a.dias} dias` : a.tipo === 'hoje' ? 'vence hoje' : 'no prazo';
  const lista = itensFiltrados(c);
  const abaPedidos = lista.map(i => ({
    Pedido: i.pedido, Cliente: i.nome,
    'Motivo da análise': i.mot ? i.mot.nome : '', 'Status PS': i.mot ? i.mot.sps : '',
    Canal: i.canal, UF: i.uf, Cidade: i.cid, Frete: i.frete,
    'Em análise na PS × WMS': c.ctx.psCarregado ? (i.ps ? 'Sim' : (c.ctx.psTodos[i.pedido]?.[0] || 'Não está')) : 'Não carregada',
    'Em análise no BI': c.ctx.biCarregado ? (i.bi ? 'Sim' : (c.ctx.biTodos[i.pedido]?.[0] || 'Não está')) : 'Não carregado',
    'Atraso PS × WMS': i.ps ? txtAtraso(i.aPS) : '', 'Dias atraso PS × WMS': i.ps ? i.aPS.dias : '',
    'Atraso BI': i.bi ? txtAtraso(i.aBI) : '', 'Dias atraso BI': i.bi ? i.aBI.dias : '',
    'Data-limite PS × WMS': brData(i.ps?.lim), 'Data-limite BI': brData(i.bi?.lim),
    'Em análise desde': brData(i.desde), 'Entrou hoje': i.novoPS || i.novoBI ? 'Sim' : '',
    Linhas: i.ps ? i.ps.linhas : i.bi.linhas, 'Valor pendente (PS × WMS)': i.ps ? i.ps.valor : '',
    'Motivo do atraso': i.mat ? i.mat.map(([k]) => MOTIVOS_ATRASO[k]).join(' + ') : '',
    'Detalhe do motivo do atraso': i.mat ? i.mat.map(([, t]) => t).join(' ') : '',
    Observação: i.motivo,
  }));
  const abaSairam = c.sairam.map(s => ({ Pedido: s.pedido, Cliente: s.nome, Fonte: FONTE_NOME[s.fonte], 'Em análise em': brData(s.desde), [`Situação em ${brData(c.dia)}`]: s.agora }));
  const abaHist = ANALISE.dias.map(d => ({
    Dia: brData(d.dia),
    'PS × WMS em análise': d.ps?.analise ?? '', 'PS × WMS comercial': d.ps?.comercial ?? '', 'PS × WMS logístico': d.ps?.logistico ?? '', 'PS × WMS atrasados': d.ps?.atrasados ?? '', 'PS × WMS vencem hoje': d.ps?.venceHoje ?? '', 'PS × WMS no prazo': d.ps?.noPrazo ?? '',
    'BI em análise': d.bi?.analise ?? '', 'BI atrasados (inclui vencem hoje)': d.bi?.atrasados ?? '', 'BI vencem hoje': d.bi?.venceHoje ?? '', 'BI no prazo': d.bi?.noPrazo ?? '',
  }));
  const mot = c.fontes.ps ? resumoMotivos(c.fontes.ps.r.analise, c.fontes.ps.r.analise.map(p => atrasoPS(p, c.dia))) : null;
  const linha = (f, campo) => c.fontes[f] ? c.fontes[f].resumo[campo] : 'não carregada';
  const resumo = [
    ['Pedidos em análise', brData(c.dia)], [],
    ['', 'PS × WMS', 'BI'],
    ['Carregada em', c.X?.psInfo ? `${brData(c.X.psInfo.em)} ${c.X.psInfo.em.slice(11)} por ${c.X.psInfo.por}` : 'não carregada', c.X?.biInfo ? `${brData(c.X.biInfo.em)} ${c.X.biInfo.em.slice(11)} por ${c.X.biInfo.por}` : 'não carregado'],
    ['Arquivo', c.X?.psInfo?.arquivo || '', c.X?.biInfo?.arquivo || ''],
    ['Pedidos em análise', linha('ps', 'analise'), linha('bi', 'analise')],
    ['Motivo comercial (StatusPS até 20)', mot ? mot.comercial : 'não carregada', 'o BI não tem StatusPS'],
    ['Motivo logístico (StatusPS 30 ou mais)', mot ? mot.logistico : 'não carregada', ''],
    ['Atrasados', linha('ps', 'atrasados'), linha('bi', 'atrasados')],
    ['Vencem hoje', linha('ps', 'venceHoje'), linha('bi', 'venceHoje')],
    ['No prazo', linha('ps', 'noPrazo'), linha('bi', 'noPrazo')],
    ['Entraram desde o dia anterior', c.fontes.ps?.ant ? c.fontes.ps.entraram.length : '', c.fontes.bi?.ant ? c.fontes.bi.entraram.length : ''],
    ['Saíram desde o dia anterior', c.fontes.ps?.ant ? c.fontes.ps.sairam.length : '', c.fontes.bi?.ant ? c.fontes.bi.sairam.length : ''],
    ['Dia anterior comparado', brData(c.fontes.ps?.ant?.dia), brData(c.fontes.bi?.ant?.dia)], [],
    ['Regra de atraso'],
    ['PS × WMS', 'StatusEntrega_Transit = "Atrasado" (compara data e hora). Quem vence hoje ainda conta como no prazo.'],
    ['BI', 'Data-limite até o dia, inclusive. Quem vence hoje já conta como atrasado.'], [],
    ['Filtro da lista', textoFiltrosLista()],
    ...(ANALISE.lista.length ? [['Pedidos colados', ANALISE.lista.join(', ')]] : []),
    [], ['Filtros do BI (do próprio arquivo)'], ...String(c.bi?.filtros || '').split('\n').filter(Boolean).map(l => ['', l]),
  ];
  const wb = XLSX.utils.book_new();
  const folha = (rows, vazio) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [vazio]);
    ws['!cols'] = Object.keys(rows[0] || vazio).map(k => ({ wch: ({ Cliente: 36, Observação: 70, 'Motivo do atraso': 34, 'Detalhe do motivo do atraso': 80 })[k] || Math.max(10, k.length + 2) }));
    if (rows.length) ws['!autofilter'] = { ref: ws['!ref'] };
    return formatarTabela(ws);
  };
  const wr = XLSX.utils.aoa_to_sheet(resumo); wr['!cols'] = [{ wch: 38 }, { wch: 45 }, { wch: 45 }];
  formatarResumo(wr, {
    cabecalhos: [resumo.findIndex(l => l[1] === 'PS × WMS')],
    secoes: resumo.map((l, i) => l.length === 1 && i > 0 ? i : -1).filter(i => i > 0),
  });
  XLSX.utils.book_append_sheet(wb, wr, 'Resumo');
  XLSX.utils.book_append_sheet(wb, folha(abaPedidos, { Pedido: 'Nenhum pedido' }), 'Em análise');
  XLSX.utils.book_append_sheet(wb, folha(abaSairam, { Pedido: 'Nenhum pedido saiu (ou não há dia anterior)' }), 'Saíram');
  XLSX.utils.book_append_sheet(wb, folha(abaHist, { Dia: '' }), 'Histórico');
  await gravarExcel(wb, `pedidos_em_analise_${c.dia}.xlsx`);
  toast(`Exportados ${fmt(abaPedidos.length)} pedidos em análise`);
}
