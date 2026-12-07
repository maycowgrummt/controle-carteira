/* Controle de Carteira — Pedidos Abertos
 * Lê a planilha Pedidos_Abertos_LOG (aba Consulta1) e a planilha "Clientes com agenda",
 * aplica as regras da gestão e mostra um painel por status.
 */

// ===================== REGRAS DE NEGÓCIO =====================
// Ordem = prioridade. A linha recebe o primeiro status que se aplica;
// todos os que se aplicam aparecem como "tags".
const STATUS = {
  AGNP:  { nome: 'Agotado · não aceita parcial', cor: 'var(--st-agnp)', icone: 'octagon-x',
           desc: 'Pedido de cliente que NÃO aceita parcial com pelo menos 1 linha agotada. Todas as linhas do pedido ficam travadas.' },
  AG:    { nome: 'Agotado', cor: 'var(--st-ag)', icone: 'package-x',
           desc: 'Linha sem estoque (Disponível − Backorder < 0). Cliente aceita parcial: as demais linhas podem seguir.' },
  PAL:   { nome: 'Paletizados', cor: 'var(--st-pal)', icone: 'layers',
           desc: 'Clientes-chave: Sonda, Irmãos Boa, Cia Beal, Condor, SDB, Muffato, Angeloni, Koch.' },
  AGEND: { nome: 'Aguardando agendamento', cor: 'var(--st-agend)', icone: 'calendar-clock',
           desc: 'Cliente precisa de cita (planilha de agenda) e ainda está SEM_CITA.' },
  AGOK:  { nome: 'Agendado', cor: 'var(--st-agok)', icone: 'calendar-check',
           desc: 'Cliente precisa de cita e já tem data de agendamento.' },
  DREQ:  { nome: 'Entrega data requerida', cor: 'var(--st-dreq)', icone: 'factory',
           desc: 'Canal INDÚSTRIA: entregar na data requerida pelo cliente.' },
  OK:    { nome: 'Fluxo normal', cor: 'var(--st-ok)', icone: 'circle-check',
           desc: 'Nenhuma regra especial. Segue o status do WMS.' },
};
const ORDEM = Object.keys(STATUS);

// Clientes paletizados (busca pelo nome — pega todas as filiais/códigos)
const PALETIZADOS = [
  /SONDA SUPERMERCADOS/, /\bIRMAOS BOA\b/, /CIA\.? BEAL/, /\bCONDOR\b/,
  /\bSDB\b/, /MUFFATO/, /ANGELONI/, /\bKOCH\b/,
];

// Volume com densidade < 1 kg/m³ é impossível → cadastro de volume errado.
const DENSIDADE_MIN = 1;

// ===================== ESTADO =====================
let LINHAS = [];          // linhas tratadas
let AGENDA = null;        // Map Cliente -> {nf, obs}
let PEDIDOS_RAW = null;
let NOME_PED = '', NOME_AG = '';
let FILTRADAS = [];
let tabAtual = 'resumo';
const abertos = new Set(); // pedidos expandidos
let ordenacao = { col: 'diasAtraso', dir: -1 };

// ===================== UTIL =====================
const $ = s => document.querySelector(s);
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : 0; };
const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const brlCurto = v => v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : brl(v);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toDate(v) {
  if (v instanceof Date) return isNaN(v) ? null : v;
  if (typeof v === 'number') return new Date(Math.round((v - 25569) * 864e5));
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return new Date(v.slice(0, 10) + 'T00:00:00');
  return null;
}
const diaISO = d => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
const fdata = d => d ? d.toLocaleDateString('pt-BR') : '';
const pill = k => `<span class="et" style="--c:${STATUS[k].cor}">${STATUS[k].nome}</span>`;
const tag = k => `<span class="tag" style="--c:${STATUS[k].cor}">${STATUS[k].nome}</span>`;

// ===================== ÍCONES E TEMA (padrão Darnel) =====================
const icone = (nome, extra = '') => `<i data-lucide="${nome}" ${extra}></i>`;
(function iniciarIcones() {
  if (!window.lucide) return;
  let agendado = false;
  const desenhar = () => { agendado = false; if (document.querySelector('i[data-lucide]')) lucide.createIcons(); };
  new MutationObserver(() => { if (!agendado) { agendado = true; requestAnimationFrame(desenhar); } })
    .observe(document.body, { childList: true, subtree: true });
  desenhar();
})();
function temaAtual() {
  let t = null; try { t = localStorage.getItem('carteira_tema'); } catch {}
  if (t === 'claro' || t === 'escuro') return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro';
}
function aplicarTema(tema, guardar = true) {
  const escuro = tema === 'escuro';
  document.documentElement.setAttribute('data-theme', escuro ? 'dark' : 'light');
  if (guardar) try { localStorage.setItem('carteira_tema', tema); } catch {}
  document.querySelectorAll('[data-acao="tema"]').forEach(b => {
    b.classList.toggle('ligado', escuro); b.setAttribute('aria-checked', String(escuro));
    b.title = escuro ? 'Modo escuro ligado. Clique para o modo claro.' : 'Modo claro ligado. Clique para o modo escuro.';
  });
}
document.querySelectorAll('[data-acao="tema"]').forEach(b => {
  b.innerHTML = `${icone('sun', 'class="tema-sol"')}${icone('moon', 'class="tema-lua"')}<span class="tema-bola"></span>`;
  b.addEventListener('click', () => aplicarTema(temaAtual() === 'escuro' ? 'claro' : 'escuro'));
});
aplicarTema(temaAtual(), false);

// ===================== LEITURA DOS ARQUIVOS =====================
function lerPlanilha(file) {
  return file.arrayBuffer().then(buf => XLSX.read(buf, { type: 'array', cellDates: true }));
}
function acharAba(wb, colunasObrig) {
  for (const nome of wb.SheetNames) {
    const ws = wb.Sheets[nome];
    const head = (XLSX.utils.sheet_to_json(ws, { header: 1, range: 0, blankrows: false })[0] || []).map(String);
    if (colunasObrig.every(c => head.includes(c))) return XLSX.utils.sheet_to_json(ws, { defval: null });
  }
  return null;
}

async function carregarArquivo(file) {
  const wb = await lerPlanilha(file);
  const ped = acharAba(wb, ['Pedido', 'SHIP_PARTIAL_FLAG', 'StatusWMS', 'Backorder']);
  if (ped) { PEDIDOS_RAW = ped; NOME_PED = file.name; $('#lblPedidos').textContent = file.name; return 'pedidos'; }
  const ag = acharAba(wb, ['Cliente', 'AGENDA']);
  if (ag) {
    AGENDA = new Map();
    for (const r of ag) {
      if (!r.Cliente || norm(r.AGENDA) !== 'SIM') continue;
      AGENDA.set(norm(r.Cliente), { nf: r.NF, obs: r.OBS, nome: r.Nome });
    }
    NOME_AG = file.name; $('#lblAgenda').textContent = file.name; return 'agenda';
  }
  throw new Error(`"${file.name}" não parece nenhuma das planilhas esperadas.`);
}

// Só Administrador e Carteira carregam planilhas. Depois de ler, envia a carteira para o Firebase
// e todos os usuários passam a ver a mesma versão.
async function receberArquivos(files) {
  const st = $('#dropStatus');
  if (!files.length) return;
  if (!podeAtualizar()) { toast('Seu perfil é só de consulta: quem carrega as planilhas é o perfil Carteira ou Administrador.', true); return; }
  const antes = { PEDIDOS_RAW, AGENDA, NOME_PED, NOME_AG };
  let leu = false;
  for (const f of files) {
    try { await carregarArquivo(f); leu = true; } catch (e) { st.textContent = e.message; toast(e.message, true); }
  }
  if (!leu) return;
  if (!PEDIDOS_RAW) { st.textContent = 'Falta a planilha de Pedidos Abertos.'; return; }
  try {
    await enviarNuvem();
    processar();
    toast('Carteira atualizada para todos os usuários');
  } catch (e) {
    console.error(e);
    ({ PEDIDOS_RAW, AGENDA, NOME_PED, NOME_AG } = antes);  // volta ao que estava
    mostrarInfoCarga();
    toast('Não foi possível enviar a carteira: ' + authMsg(e), true);
  } finally { ocupado(false); }
}

// ===================== PROCESSAMENTO =====================
function processar() {
  const agenda = AGENDA || new Map();
  LINHAS = PEDIDOS_RAW.filter(r => r.Pedido).map(r => {
    const dispo = num(r.Qtde_Status_DISPO), back = num(r.Backorder);
    const saldo = dispo - back;                       // mesma conta da coluna "qtd"
    const vol = num(r.VolumeTotal), peso = num(r.PesoTotal);
    const qPed = num(r.QuantidadePedido);
    const cita = toDate(r.SituacaoCita);
    const nomeN = norm(r.Nome);
    return {
      pedido: String(r.Pedido), linha: num(r.LinhaPedido),
      unidade: r.UnidadeNegocio || '', cliente: String(r.Cliente || ''), nome: r.Nome || '',
      parcial: norm(r.SHIP_PARTIAL_FLAG) !== 'N',
      canal: r.Canal || '', rep: r.Representante || '', estado: r.Estado || '', cidade: r.Cidade || '',
      frete: r.Frete || '', dataPedido: toDate(r.DataPedido), dataEntrega: toDate(r.DataEntrega),
      statusEntrega: r.StatusEntrega_Transit || r.StatusEntrega || '',
      diasAtraso: num(r.DiasAtraso_Transit),
      produto: r.Produto || '', um: r.UnidadeMedida || '',
      qPed, qEnv: num(r.QuantidadeEnviada), backorder: back, dispo, saldo,
      agotado: saldo < 0,
      valorPend: qPed ? num(r.PrecoTotal) * back / qPed : 0,
      peso, vol,
      volSuspeito: vol > 0.5 && peso / vol < DENSIDADE_MIN,
      retPed: norm(r.RetencaoPedido) === 'NAO' ? '' : String(r.RetencaoPedido || '').trim(),
      retLin: norm(r.RetencaoLinha) === 'NAO' ? '' : String(r.RetencaoLinha || '').trim(),
      statusPS: r.StatusPS, wms: r.StatusWMS || '',
      cita, semCita: !cita,
      calendario: r['Calendarização'] && r['Calendarização'] !== '#N/A' ? r['Calendarização'] : '',
      precisaAgenda: agenda.has(norm(r.Cliente)),
      agendaInfo: agenda.get(norm(r.Cliente)) || null,
      paletizado: PALETIZADOS.some(rx => rx.test(nomeN)),
      industria: norm(r.Canal) === 'INDUSTRIA',
    };
  });

  // Regra 1: pedido que não aceita parcial e tem alguma linha agotada → todas as linhas
  const pedTravado = new Set(LINHAS.filter(l => !l.parcial && l.agotado).map(l => l.pedido));

  for (const l of LINHAS) {
    const t = [];
    if (pedTravado.has(l.pedido)) t.push('AGNP');
    if (l.agotado && l.parcial) t.push('AG');
    if (l.paletizado) t.push('PAL');
    if (l.precisaAgenda) t.push(l.semCita ? 'AGEND' : 'AGOK');
    if (l.industria) t.push('DREQ');
    if (!t.length) t.push('OK');
    l.tags = t;
    l.status = t[0];
  }

  montarFiltros();
  $('#drop').hidden = true;
  $('#app').hidden = false;
  $('#btnExport').disabled = false;
  $('#btnExcluir').disabled = !podeAtualizar();
  render();
}

// ===================== FILTROS =====================
function opcoes(sel, valores, rotulo) {
  const el = $(sel), atual = el.value;
  el.innerHTML = `<option value="">${rotulo}: todos</option>` +
    valores.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  if (valores.includes(atual)) el.value = atual;
}
function montarFiltros() {
  const uniq = k => [...new Set(LINHAS.map(l => l[k]).filter(Boolean))].sort();
  limitesPeriodo();
  opcoes('#fUnidade', uniq('unidade'), 'Unidade');
  opcoes('#fCanal', uniq('canal'), 'Canal');
  opcoes('#fEstado', uniq('estado'), 'Estado');
  opcoes('#fWms', uniq('wms'), 'Status WMS');
  const g = $('#fGestao'), atual = g.value;
  g.innerHTML = '<option value="">Status gestão: todos</option>' +
    ORDEM.map(k => `<option value="${k}">${STATUS[k].nome}</option>`).join('');
  g.value = atual;
}
// calendário só oferece datas que existem nos dados do campo escolhido
function limitesPeriodo() {
  const dias = LINHAS.map(l => diaISO(l[$('#fDataCampo').value])).filter(Boolean).sort();
  ['#fDataDe', '#fDataAte'].forEach(s => { $(s).min = dias[0] || ''; $(s).max = dias[dias.length - 1] || ''; });
}
function aplicarFiltros() {
  const u = $('#fUnidade').value, c = $('#fCanal').value, e = $('#fEstado').value,
        w = $('#fWms').value, g = $('#fGestao').value, b = norm($('#fBusca').value);
  // período: compara só o dia (AAAA-MM-DD), sem hora
  const campo = $('#fDataCampo').value, de = $('#fDataDe').value, ate = $('#fDataAte').value;
  const noPeriodo = l => {
    if (!de && !ate) return true;
    const d = diaISO(l[campo]);
    return !!d && (!de || d >= de) && (!ate || d <= ate);
  };
  FILTRADAS = LINHAS.filter(l =>
    (!u || l.unidade === u) && (!c || l.canal === c) && (!e || l.estado === e) &&
    (!w || l.wms === w) && (!g || l.tags.includes(g)) && noPeriodo(l) &&
    (!b || norm(`${l.pedido} ${l.cliente} ${l.nome} ${l.produto} ${l.cidade} ${l.rep}`).includes(b)));
}
const volConta = l => ($('#fVolSusp').checked && l.volSuspeito) ? 0 : l.vol;

// ===================== AGRUPAMENTO POR PEDIDO =====================
function agruparPedidos(linhas) {
  const m = new Map();
  for (const l of linhas) {
    let p = m.get(l.pedido);
    if (!p) {
      p = { pedido: l.pedido, cliente: l.cliente, nome: l.nome, estado: l.estado, cidade: l.cidade,
            canal: l.canal, unidade: l.unidade, rep: l.rep, parcial: l.parcial, frete: l.frete,
            dataEntrega: l.dataEntrega, statusEntrega: l.statusEntrega, diasAtraso: l.diasAtraso,
            cita: l.cita, precisaAgenda: l.precisaAgenda, calendario: l.calendario,
            linhas: [], nAgot: 0, vol: 0, peso: 0, valor: 0, wms: new Set(), tags: new Set(), volSusp: false };
      m.set(l.pedido, p);
    }
    p.linhas.push(l);
    if (l.agotado) p.nAgot++;
    p.vol += volConta(l); p.peso += l.peso; p.valor += l.valorPend;
    p.wms.add(l.wms); l.tags.forEach(t => p.tags.add(t));
    p.diasAtraso = Math.max(p.diasAtraso, l.diasAtraso);
    if (l.volSuspeito) p.volSusp = true;
  }
  for (const p of m.values()) {
    p.status = ORDEM.find(k => p.tags.has(k));
    p.linhas.sort((a, b) => a.linha - b.linha);
  }
  return [...m.values()];
}

// ===================== RENDER =====================
// manterRolagem: ao abrir/fechar um pedido ou ordenar, a tabela fica onde estava
function render(manterRolagem = false) {
  const sel = `#tab-${tabAtual} .rolagem`;
  const antes = manterRolagem && document.querySelector(sel);
  const pos = antes ? [antes.scrollTop, antes.scrollLeft] : null;
  aplicarFiltros();
  renderKpis();
  ({ resumo: renderResumo, agotados: renderAgotados, m3: renderM3, pedidos: renderPedidos })[tabAtual]();
  const depois = pos && document.querySelector(sel);
  if (depois) [depois.scrollTop, depois.scrollLeft] = pos;
  ajustarAltura();
}

// A tabela de pedidos tem rolagem própria. A altura é calculada pela tela real para que,
// mesmo com a página rolada até o fim, o cabeçalho da tabela nunca passe por baixo da barra do topo.
function ajustarAltura() {
  const w = document.querySelector(`#tab-${tabAtual} .rolagem`);
  if (!w) return;
  const topo = $('.topo').getBoundingClientRect().height;
  const abaixo = document.documentElement.scrollHeight - (w.getBoundingClientRect().bottom + window.scrollY);
  w.style.maxHeight = Math.max(240, window.innerHeight - topo - abaixo - 12) + 'px';
}
window.addEventListener('resize', ajustarAltura);

function renderKpis() {
  const peds = agruparPedidos(FILTRADAS);
  const pub = FILTRADAS.filter(l => l.wms === 'Publicado');
  const cont = k => peds.filter(p => p.tags.has(k)).length;
  const valor = FILTRADAS.reduce((s, l) => s + l.valorPend, 0);
  // [rótulo, valor, subtítulo, ícone, cor, status (clique filtra)]
  const k = [
    ['Pedidos abertos', fmt(peds.length), `${fmt(FILTRADAS.length)} linhas`, 'clipboard-list', 'var(--marca)'],
    ['Valor pendente', brlCurto(valor), brl(valor), 'banknote', 'var(--st-agok)'],
    ['m³ Publicado', fmt(pub.reduce((s, l) => s + volConta(l), 0), 1), `${fmt(new Set(pub.map(l => l.pedido)).size)} pedidos`, 'box', 'var(--marca-clara)'],
    ...[['AGNP', 'Travados s/ parcial'], ['AGEND', 'Sem agendamento'], ['PAL', 'Paletizados'], ['DREQ', 'Data requerida']].map(([st, rot]) =>
      [rot, fmt(cont(st)), 'pedidos', STATUS[st].icone, STATUS[st].cor, st]),
  ];
  $('#kpis').innerHTML = k.map(([l, v, s, ic, cor, st]) =>
    `<div class="kpi" style="--k:${cor}" ${st ? `data-status="${st}" title="Ver pedidos: ${STATUS[st].nome}"` : ''}>
      <div class="kpi-icone">${icone(ic)}</div>
      <div class="kpi-textos"><span class="kpi-rotulo">${l}</span><span class="kpi-valor">${v}</span><span class="kpi-sub">${s}</span></div>
    </div>`).join('');
  document.querySelectorAll('.kpi[data-status]').forEach(c => c.onclick = () => {
    if (c.dataset.status === 'AGNP') return trocarAba('agotados');
    $('#fGestao').value = c.dataset.status; trocarAba('pedidos');
  });
  $('#cntAgnp').textContent = cont('AGNP') || '';
}

function renderResumo() {
  const peds = agruparPedidos(FILTRADAS);
  const cards = ORDEM.map(k => {
    const ps = peds.filter(p => p.status === k);
    const ls = FILTRADAS.filter(l => l.status === k);
    return `<div class="scard" style="--c:${STATUS[k].cor}" data-status="${k}">
      <div class="t">${icone(STATUS[k].icone)}${STATUS[k].nome}</div>
      <div class="d">${STATUS[k].desc}</div>
      <div class="n"><div><b>${fmt(ps.length)}</b>pedidos</div><div><b>${fmt(ls.length)}</b>linhas</div>
      <div><b>${fmt(ls.reduce((s, l) => s + volConta(l), 0), 1)}</b>m³</div></div></div>`;
  }).join('');

  // Status gestão × Status WMS (pedidos)
  const wmsList = [...new Set(FILTRADAS.map(l => l.wms))].sort();
  const linhasTab = ORDEM.map(k => {
    const ls = FILTRADAS.filter(l => l.status === k);
    if (!ls.length) return '';
    const cel = wmsList.map(w => { const n = new Set(ls.filter(l => l.wms === w).map(l => l.pedido)).size; return `<td class="num">${n ? fmt(n) : ''}</td>`; }).join('');
    return `<tr><td>${pill(k)}</td>${cel}</tr>`;
  }).join('');

  $('#tab-resumo').innerHTML = `
    <div class="cards">${cards}</div>
    <div class="panel"><h2>${icone('table-2')}Pedidos por status de gestão × status WMS</h2>
      <div class="wrap"><table><thead><tr><th>Status gestão</th>${wmsList.map(w => `<th class="num">${esc(w)}</th>`).join('')}</tr></thead>
      <tbody>${linhasTab}</tbody></table></div>
      <p class="note">Cada pedido entra no status de maior prioridade (ordem dos cartões acima). Clique num cartão para ver os pedidos.</p>
    </div>`;
  document.querySelectorAll('.scard').forEach(c => c.onclick = () => {
    $('#fGestao').value = c.dataset.status; trocarAba('pedidos');
  });
}

function renderAgotados() {
  const peds = agruparPedidos(FILTRADAS.filter(l => l.tags.includes('AGNP')));
  $('#tab-agotados').innerHTML = `<div class="panel">
    <h2 style="color:var(--st-agnp)">${icone('octagon-x', 'style="color:var(--st-agnp)"')}Pedidos travados: agotado em cliente que não aceita parcial</h2>
    <p class="note" style="margin-top:0">Todas as linhas do pedido são exibidas. Linhas em vermelho estão agotadas; as demais têm estoque, mas não podem ser enviadas sozinhas.</p>
    ${tabelaPedidos(peds, true)}</div>`;
  ligarTabela('#tab-agotados');
}

function renderM3() {
  const pub = FILTRADAS.filter(l => l.wms === 'Publicado');
  const por = new Map();
  for (const l of pub) {
    let e = por.get(l.estado);
    if (!e) por.set(l.estado, e = { uf: l.estado, vol: 0, peso: 0, valor: 0, peds: new Set(), linhas: 0, susp: 0 });
    e.vol += volConta(l); e.peso += l.peso; e.valor += l.valorPend; e.peds.add(l.pedido); e.linhas++;
    if (l.volSuspeito) e.susp++;
  }
  const arr = [...por.values()].sort((a, b) => b.vol - a.vol);
  const max = Math.max(...arr.map(e => e.vol), 1);
  const total = arr.reduce((s, e) => s + e.vol, 0);
  const susp = pub.filter(l => l.volSuspeito);

  $('#tab-m3').innerHTML = `<div class="panel">
    <h2>${icone('box')}Metros cúbicos por estado · Status WMS = Publicado</h2>
    <div class="bars">${arr.map(e => `
      <div class="row" data-uf="${esc(e.uf)}"><div class="uf">${esc(e.uf)}</div>
        <div class="track"><div class="fill" style="width:${(e.vol / max * 100).toFixed(1)}%"></div></div>
        <div class="meta"><b>${fmt(e.vol, 1)} m³</b> · ${fmt(e.peds.size)} ped · ${fmt(e.peso / 1000, 1)} t${e.susp ? ` · <span class="warn">${e.susp} vol. suspeito</span>` : ''}</div>
      </div>`).join('')}</div>
    <p class="note">Total: <b>${fmt(total, 1)} m³</b> em ${fmt(new Set(pub.map(l => l.pedido)).size)} pedidos. Clique num estado para filtrar.</p>
    </div>
    ${susp.length ? `<div class="panel"><h2 class="warn">${icone('triangle-alert', 'style="color:var(--st-agend)"')}Volumes suspeitos (cadastro de volume provavelmente errado)</h2>
      <p class="note" style="margin-top:0">Peso/volume abaixo de ${DENSIDADE_MIN} kg/m³. ${$('#fVolSusp').checked ? 'Estão <b>fora</b> do total acima.' : 'Estão <b>somados</b> no total acima.'} Desmarque/marque a opção “Ignorar volumes suspeitos” nos filtros.</p>
      <div class="wrap"><table><thead><tr><th>Pedido</th><th>Cliente</th><th>UF</th><th>Produto</th><th class="num">Backorder</th><th class="num">Vol. unit.</th><th class="num">Vol. total</th><th class="num">Peso total</th></tr></thead>
      <tbody>${susp.map(l => `<tr><td>${l.pedido}</td><td>${esc(l.nome)}</td><td>${l.estado}</td><td>${esc(l.produto)}</td><td class="num">${fmt(l.backorder)}</td><td class="num">${fmt(l.vol / (l.backorder || 1), 3)}</td><td class="num">${fmt(l.vol, 1)}</td><td class="num">${fmt(l.peso, 1)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
  document.querySelectorAll('#tab-m3 .row').forEach(r => r.onclick = () => {
    $('#fEstado').value = r.dataset.uf; $('#fWms').value = 'Publicado'; trocarAba('pedidos');
  });
}

function renderPedidos() {
  const peds = agruparPedidos(FILTRADAS);
  $('#tab-pedidos').innerHTML = `<div class="panel">${tabelaPedidos(peds, false)}</div>`;
  ligarTabela('#tab-pedidos');
}

const COLS = [
  ['pedido', 'Pedido'], ['nome', 'Cliente'], ['estado', 'UF'], ['cidade', 'Cidade'], ['canal', 'Canal'],
  ['parcial', 'Parcial'], ['status', 'Status gestão'], ['wms', 'WMS'], ['cita', 'Cita'],
  ['dataEntrega', 'Entrega'], ['diasAtraso', 'Atraso (d)', 1], ['nLinhas', 'Linhas', 1], ['nAgot', 'Agot.', 1],
  ['vol', 'm³', 1], ['valor', 'Valor pend.', 1],
];
function tabelaPedidos(peds, expandirTudo) {
  const { col, dir } = ordenacao;
  const val = p => col === 'nLinhas' ? p.linhas.length : col === 'status' ? ORDEM.indexOf(p.status)
    : col === 'wms' ? [...p.wms].join() : p[col] instanceof Date ? p[col].getTime() : p[col] ?? '';
  peds.sort((a, b) => { const x = val(a), y = val(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });

  const LIM = 400;
  const corpo = peds.slice(0, LIM).map(p => {
    const aberto = expandirTudo || abertos.has(p.pedido);
    const outras = [...p.tags].filter(t => t !== p.status).map(tag).join('');
    let h = `<tr class="ord ${aberto ? 'aberto' : ''}" data-ped="${p.pedido}" style="--c:${STATUS[p.status].cor}">
      <td><span class="seta">›</span> <b>${p.pedido}</b></td><td class="cli" title="${esc(p.cliente)} · ${esc(p.nome)}">${esc(p.nome)}</td>
      <td>${esc(p.estado)}</td><td class="cid" title="${esc(p.cidade)}">${esc(p.cidade)}</td><td>${esc(p.canal)}</td>
      <td>${p.parcial ? 'Sim' : '<span class="nao">Não</span>'}</td>
      <td class="st">${pill(p.status)} ${outras}</td><td>${[...p.wms].map(esc).join(', ')}</td>
      <td>${p.cita ? fdata(p.cita) : (p.precisaAgenda ? '<span class="warn">SEM CITA</span>' : '')}</td>
      <td>${fdata(p.dataEntrega)}</td><td class="num ${p.diasAtraso > 0 ? 'late' : ''}">${p.diasAtraso || ''}</td>
      <td class="num">${p.linhas.length}</td><td class="num ${p.nAgot ? 'late' : ''}">${p.nAgot || ''}</td>
      <td class="num">${fmt(p.vol, 2)}${p.volSusp ? ' <span class="warn" title="Volume suspeito em alguma linha">!</span>' : ''}</td>
      <td class="num">${brl(p.valor)}</td></tr>`;
    if (aberto) {
      h += `<tr class="det"><td colspan="${COLS.length}"><table><thead><tr>
        <th>Ln</th><th>Produto</th><th>UM</th><th class="num">Pedido</th><th class="num">Enviado</th><th class="num">Backorder</th>
        <th class="num">Disponível</th><th class="num">Saldo</th><th>WMS</th><th>PS</th><th>Retenção</th><th class="num">m³</th><th class="num">Valor pend.</th></tr></thead><tbody>
        ${p.linhas.map(l => `<tr class="${l.agotado ? 'agot' : ''}"><td>${l.linha}</td><td>${esc(l.produto)}</td><td>${esc(l.um)}</td>
          <td class="num">${fmt(l.qPed)}</td><td class="num">${fmt(l.qEnv)}</td><td class="num">${fmt(l.backorder)}</td>
          <td class="num">${fmt(l.dispo)}</td><td class="num ${l.agotado ? 'late' : ''}">${fmt(l.saldo)}${l.agotado ? ' AGOTADO' : ''}</td>
          <td>${esc(l.wms)}</td><td>${esc(l.statusPS)}</td><td>${esc([l.retPed, l.retLin].filter(Boolean).join(' '))}</td>
          <td class="num">${fmt(l.vol, 3)}${l.volSuspeito ? ' <span class="warn">!</span>' : ''}</td><td class="num">${brl(l.valorPend)}</td></tr>`).join('')}
        </tbody></table></td></tr>`;
    }
    return h;
  }).join('');

  return `<div class="note" style="margin:0 0 8px">${fmt(peds.length)} pedidos${peds.length > LIM ? ` (mostrando ${LIM}; use os filtros ou exporte)` : ''} · clique no pedido para ver as linhas</div>
    <div class="wrap rolagem"><table class="ped"><thead><tr>${COLS.map(([k, n, isNum]) =>
      `<th data-col="${k}" class="${isNum ? 'num' : ''}">${n}${col === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
    <tbody>${corpo}</tbody></table></div>`;
}
function ligarTabela(sel) {
  document.querySelectorAll(`${sel} table.ped > thead th`).forEach(th => th.onclick = () => {
    const c = th.dataset.col;
    ordenacao = { col: c, dir: ordenacao.col === c ? -ordenacao.dir : 1 };
    render(true);
  });
  document.querySelectorAll(`${sel} tr.ord`).forEach(tr => tr.onclick = () => {
    const p = tr.dataset.ped;
    abertos.has(p) ? abertos.delete(p) : abertos.add(p);
    render(true);
  });
}

function trocarAba(t) {
  tabAtual = t;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(s => s.hidden = s.id !== 'tab-' + t);
  render();
}

// ===================== EXPORTAÇÃO =====================
function exportar() {
  const rows = FILTRADAS.map(l => ({
    Pedido: l.pedido, Linha: l.linha, 'Status gestão': STATUS[l.status].nome,
    'Todas as regras': l.tags.map(t => STATUS[t].nome).join(' | '),
    Cliente: l.cliente, Nome: l.nome, 'Aceita parcial': l.parcial ? 'Y' : 'N', Canal: l.canal,
    Representante: l.rep, Estado: l.estado, Cidade: l.cidade, Frete: l.frete, Unidade: l.unidade,
    'Data entrega': l.dataEntrega, 'Status entrega': l.statusEntrega, 'Dias atraso': l.diasAtraso,
    Produto: l.produto, UM: l.um, 'Qtd pedido': l.qPed, 'Qtd enviada': l.qEnv, Backorder: l.backorder,
    Disponível: l.dispo, Saldo: l.saldo, Agotado: l.agotado ? 'AGOTADO' : '',
    'Status WMS': l.wms, 'Status PS': l.statusPS, 'Cita': l.cita || (l.precisaAgenda ? 'SEM_CITA' : ''),
    'Precisa agenda': l.precisaAgenda ? 'SIM' : '', 'Retenção pedido': l.retPed, 'Retenção linha': l.retLin,
    'Volume m³': l.vol, 'Volume suspeito': l.volSuspeito ? 'SIM' : '', 'Peso kg': l.peso, 'Valor pendente': l.valorPend,
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Linhas');
  const d = new Date();
  XLSX.writeFile(wb, `carteira_filtrada_${d.toISOString().slice(0, 10)}.xlsx`);
}

// ===================== NUVEM (Firebase) =====================
// carteira/atual            -> quem enviou, quando, nomes dos arquivos, agenda e qual versão vale
// cargas/{versao}/blocos/{i} -> as linhas da planilha em blocos (JSON), só as colunas que o painel usa
// Troca segura: grava os blocos novos, aponta carteira/atual para a versão nova e só então apaga a antiga.
const CAMPOS_NUVEM = ['Pedido', 'LinhaPedido', 'UnidadeNegocio', 'Cliente', 'Nome', 'SHIP_PARTIAL_FLAG', 'Canal',
  'Representante', 'Estado', 'Cidade', 'Frete', 'DataPedido', 'DataEntrega', 'StatusEntrega_Transit', 'StatusEntrega',
  'DiasAtraso_Transit', 'Produto', 'UnidadeMedida', 'QuantidadePedido', 'QuantidadeEnviada', 'Backorder',
  'Qtde_Status_DISPO', 'PrecoTotal', 'VolumeTotal', 'PesoTotal', 'RetencaoPedido', 'RetencaoLinha', 'StatusPS',
  'StatusWMS', 'SituacaoCita', 'Calendarização'];
const MAX_BLOCO = 400000;          // caracteres por bloco (limite do Firestore é ~1 MB por documento)
let VERSAO = null;                 // versão que está na tela
let INFO_CARGA = null;             // dados do documento carteira/atual
let unsubCarteira = null;

const dataTexto = v => v instanceof Date ? `${diaISO(v)}T${v.toTimeString().slice(0, 8)}` : v;

function ocupado(on, texto = '') {
  $('#ocupado').hidden = !on;
  $('#ocupadoTexto').textContent = texto;
}

async function enviarNuvem() {
  ocupado(true, 'Enviando a carteira para o Firebase…');
  // monta os blocos
  const blocos = []; let atual = [], tam = 0;
  for (const r of PEDIDOS_RAW) {
    if (!r.Pedido) continue;
    const linha = CAMPOS_NUVEM.map(c => dataTexto(r[c] ?? null));
    const t = JSON.stringify(linha).length + 1;
    if (tam + t > MAX_BLOCO && atual.length) { blocos.push(atual); atual = []; tam = 0; }
    atual.push(linha); tam += t;
  }
  if (atual.length) blocos.push(atual);

  const versao = Date.now().toString(36);
  const anterior = INFO_CARGA?.versao;
  for (let i = 0; i < blocos.length; i++) {
    ocupado(true, `Enviando a carteira para o Firebase… bloco ${i + 1} de ${blocos.length}`);
    await setDoc(doc(db, 'cargas', versao, 'blocos', String(i).padStart(3, '0')), { i, dados: JSON.stringify(blocos[i]) });
  }
  VERSAO = versao;   // quem enviou já tem os dados: não precisa baixar de novo
  await setDoc(doc(db, 'carteira', 'atual'), {
    versao, nBlocos: blocos.length, campos: CAMPOS_NUVEM,
    linhas: blocos.reduce((s, b) => s + b.length, 0),
    nomePedidos: NOME_PED || '', nomeAgenda: NOME_AG || '',
    agenda: JSON.stringify(AGENDA ? [...AGENDA] : []),
    por: SESSAO.perfil.nome, porUid: SESSAO.perfil.uid, em: serverTimestamp(),
  });
  if (anterior && anterior !== versao) apagarVersao(anterior).catch(e => console.warn('limpeza', e));
}

async function apagarVersao(v) {
  const snap = await getDocs(collection(db, 'cargas', v, 'blocos'));
  await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
}

// todos os usuários ficam ouvindo carteira/atual: quando alguém carrega planilhas novas, a tela atualiza sozinha
function ouvirNuvem() {
  unsubCarteira?.();
  telaVazia('carregando');
  unsubCarteira = onSnapshot(doc(db, 'carteira', 'atual'), async snap => {
    if (!snap.exists()) { INFO_CARGA = null; VERSAO = null; limparTela(); telaVazia(); return; }
    INFO_CARGA = snap.data({ serverTimestamps: 'estimate' });
    mostrarInfoCarga();
    if (INFO_CARGA.versao === VERSAO) return;
    try {
      const v = INFO_CARGA.versao;
      if (!PEDIDOS_RAW) telaVazia('carregando');
      const blocos = await getDocs(collection(db, 'cargas', v, 'blocos'));
      if (blocos.size < INFO_CARGA.nBlocos) return;   // versão ainda chegando
      const campos = INFO_CARGA.campos || CAMPOS_NUVEM;
      const linhas = blocos.docs.map(d => d.data()).sort((a, b) => a.i - b.i).flatMap(b => JSON.parse(b.dados));
      PEDIDOS_RAW = linhas.map(a => Object.fromEntries(campos.map((c, i) => [c, a[i]])));
      AGENDA = new Map(JSON.parse(INFO_CARGA.agenda || '[]'));
      NOME_PED = INFO_CARGA.nomePedidos; NOME_AG = INFO_CARGA.nomeAgenda;
      VERSAO = v;
      const novaDeOutro = VERSAO && INFO_CARGA.porUid !== SESSAO.perfil?.uid && LINHAS.length;
      processar();
      if (novaDeOutro) toast(`Carteira atualizada por ${INFO_CARGA.por}`);
    } catch (e) { console.error(e); toast('Erro ao baixar a carteira: ' + authMsg(e), true); telaVazia(); }
  }, err => { console.error(err); toast('Sem acesso à carteira: ' + authMsg(err), true); telaVazia(); });
}

function mostrarInfoCarga() {
  const i = INFO_CARGA;
  $('#lblPedidos').textContent = NOME_PED || i?.nomePedidos || 'Nenhum arquivo';
  $('#lblAgenda').textContent = NOME_AG || i?.nomeAgenda || 'Nenhum arquivo';
  const em = i?.em?.toDate ? i.em.toDate() : null;
  $('#infoCarga').innerHTML = i
    ? `${icone('cloud-check')}Carteira de <b>${em ? em.toLocaleDateString('pt-BR') + ' ' + em.toTimeString().slice(0, 5) : '…'}</b> · por ${esc(i.por)}`
    : '';
}

// tela sem carteira: quem pode carregar vê o botão; consulta vê um aviso
function telaVazia(modo = 'vazio') {
  const pode = podeAtualizar();
  $('#app').hidden = true; $('#drop').hidden = false;
  $('#dropCarregando').hidden = modo !== 'carregando';
  $('#dropCarregar').hidden = modo === 'carregando' || !pode;
  $('#dropConsulta').hidden = modo === 'carregando' || pode;
  $('#btnExport').disabled = true; $('#btnExcluir').disabled = true;
}

function limparTela() {
  LINHAS = []; FILTRADAS = []; AGENDA = null; PEDIDOS_RAW = null; NOME_PED = ''; NOME_AG = '';
  abertos.clear();
  ['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fBusca', '#fDataDe', '#fDataAte'].forEach(s => $(s).value = '');
  $('#dropStatus').textContent = '';
  mostrarInfoCarga();
  trocarAba('resumo');
}

async function excluirDados() {
  if (!podeAtualizar()) return;
  if (!confirm('Excluir a carteira carregada?\n\nOs dados serão apagados do Firebase para TODOS os usuários. Depois você pode carregar as planilhas novamente.')) return;
  try {
    ocupado(true, 'Excluindo a carteira…');
    const v = INFO_CARGA?.versao;
    await deleteDoc(doc(db, 'carteira', 'atual'));
    if (v) await apagarVersao(v);
    toast('Carteira excluída');
  } catch (e) { toast('Não foi possível excluir: ' + authMsg(e), true); }
  finally { ocupado(false); }
}

// ===================== EVENTOS =====================
$('#filePedidos').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#fileAgenda').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#fileAmbos').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#btnExcluir').onclick = excluirDados;
$('#btnExport').onclick = exportar;
['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fVolSusp', '#fDataDe', '#fDataAte'].forEach(s => $(s).onchange = render);
$('#fDataCampo').onchange = () => { limitesPeriodo(); render(); };
let tBusca; $('#fBusca').oninput = () => { clearTimeout(tBusca); tBusca = setTimeout(render, 200); };
$('#btnLimpar').onclick = () => {
  ['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fBusca', '#fDataDe', '#fDataAte'].forEach(s => $(s).value = '');
  render();
};
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => trocarAba(b.dataset.tab));

const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
document.addEventListener('drop', e => { if (SESSAO.perfil) receberArquivos([...e.dataTransfer.files]); });

// chamado pelo js/auth.js depois do login
function iniciarApp() {
  const pode = podeAtualizar();
  $('.arquivos').hidden = !pode;          // consulta não carrega planilhas
  $('#btnExcluir').hidden = !pode;
  ouvirNuvem();
}
