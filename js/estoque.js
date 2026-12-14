/* Aba Controle de estoque: planilha de estoque disponível do WMS (Item, Uom, Quantidade), carregada todo dia.
 *
 * estoque/{AAAA-MM-DD}   itens do dia em JSON [[item, um, quantidade]], quem carregou e quando
 *
 * - Entrada (produção): a planilha não tem data; o sistema compara cada carga com a anterior.
 *   Se a quantidade de um item subiu, registra "entrada de +N" naquele dia.
 * - Quem pode cumprir: o estoque do WMS é dividido entre as linhas com backorder na ordem da data de entrega
 *   (a mesma fila da carteira; todos os pedidos abertos consomem). Estoque de 10 ou menos não conta (regra do agotado).
 * - A lista mostra as linhas que estão agotadas na carteira e se o estoque de hoje já cobre cada uma.
 */
"use strict";

const EST = { dias: [], unsub: null, ouvindo: false, filtro: 'todos', busca: '', soNP: false };
let ESTOQUE_LIDO = null;   // planilha de estoque lida e ainda não salva

// ---------- leitura ----------
function numEstoque(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim();
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,5000 -> 1234.5
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}
function lerEstoque(wb) {
  for (const nome of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, defval: '', blankrows: false });
    const h = rows.slice(0, 5).findIndex(r => { const c = r.map(x => norm(x)); return c.includes('ITEM') && c.includes('QUANTIDADE'); });
    if (h < 0) continue;
    const cab = rows[h].map(x => norm(x));
    const ci = cab.indexOf('ITEM'), cq = cab.indexOf('QUANTIDADE'), cu = cab.findIndex(x => x === 'UOM' || x === 'UM' || x === 'UNIDADE');
    const mapa = new Map();
    for (const r of rows.slice(h + 1)) {
      const item = String(r[ci] ?? '').trim();
      if (!item) continue;
      const a = mapa.get(item);
      if (a) a[2] += numEstoque(r[cq]);
      else mapa.set(item, [item, cu >= 0 ? String(r[cu] ?? '').trim() : '', numEstoque(r[cq])]);
    }
    return { itens: [...mapa.values()] };
  }
  return null;
}

// ---------- nuvem ----------
async function salvarEstoque(lido) {
  const dia = hojeISO();
  const itens = JSON.stringify(lido.itens);
  if (itens.length > 900000) throw new Error('A planilha de estoque é grande demais para um dia (mais de 900 mil caracteres).');
  await setDoc(doc(db, 'estoque', dia), {
    dia, itens, n: lido.itens.length, arquivo: lido.nome || '',
    por: SESSAO.perfil.nome, porUid: SESSAO.perfil.uid, em: serverTimestamp(),
  });
  return { dia, n: lido.itens.length };
}

// Só começa a escutar quando alguém abre a aba (são até 30 dias de estoque).
function ouvirEstoque() {
  if (EST.ouvindo) return;
  EST.ouvindo = true;
  EST.unsub = onSnapshot(query(collection(db, 'estoque'), orderBy('dia', 'desc'), limit(30)), snap => {
    EST.dias = snap.docs.map(d => d.data()).sort((a, b) => b.dia.localeCompare(a.dia))
      .map(d => ({ ...d, mapa: new Map(JSON.parse(d.itens || '[]').map(([i, u, q]) => [i, { um: u, q }])) }));
    EST._calc = null;
    if (tabAtual === 'estoque' && !$('#app').hidden) renderEstoque();
  }, err => { console.error(err); EST.ouvindo = false; if (tabAtual === 'estoque') toast('Sem acesso ao controle de estoque: ' + authMsg(err), true); });
}

// ---------- cálculo ----------
const disponivelEstoque = q => q <= ESTOQUE_MINIMO ? 0 : q;   // 10 ou menos não conta (erros do WMS)
const SIT_EST = {
  pode: ['Pode cumprir', 'var(--st-agok)', 'O estoque do WMS cobre todas as linhas agotadas do pedido'],
  parcial: ['Cumpre em parte', 'var(--st-agend)', 'O estoque cobre só algumas das linhas agotadas'],
  sem: ['Sem estoque', 'var(--st-agnp)', 'O estoque do WMS ainda não cobre nenhuma linha agotada'],
};

function calcularEstoque() {
  const d0 = EST.dias[0];
  if (!d0) return null;
  const chave = `${d0.dia}|${d0.em?.seconds || ''}|${EST.dias.length}|${VERSAO}|${LINHAS.length}`;
  if (EST._calc?.chave === chave) return EST._calc;

  // entradas: dia em que a quantidade subiu em relação à carga anterior
  const asc = [...EST.dias].reverse(), entradas = new Map();
  for (let i = 1; i < asc.length; i++) {
    const ant = asc[i - 1].mapa;
    for (const [item, { q }] of asc[i].mapa) {
      const antes = ant.get(item)?.q || 0;
      if (q > antes) {
        if (!entradas.has(item)) entradas.set(item, []);
        entradas.get(item).push({ dia: asc[i].dia, qtd: q - antes, antes, depois: q });
      }
    }
  }
  const ultimaEntrada = item => entradas.get(item)?.at(-1) || null;

  // fila por data de entrega com o estoque de hoje
  const porProduto = new Map();
  for (const l of LINHAS) {
    if (!l.produto || l.backorder <= 0) continue;
    if (!porProduto.has(l.produto)) porProduto.set(l.produto, []);
    porProduto.get(l.produto).push(l);
  }
  const t = d => d ? d.getTime() : Infinity;
  const info = new Map();   // linha -> { est, disp, pos, cobre, falta, consumoAntes, ent }
  for (const [prod, lista] of porProduto) {
    lista.sort((a, b) => t(a.dataEntrega) - t(b.dataEntrega) || a.pedido.localeCompare(b.pedido) || a.linha - b.linha);
    const est = d0.mapa.get(prod)?.q || 0, disp = disponivelEstoque(est);
    let usado = 0;
    lista.forEach((l, i) => {
      const falta = Math.max(0, Math.min(l.backorder, usado + l.backorder - disp));
      info.set(l, { est, disp, pos: i + 1, n: lista.length, consumoAntes: usado, cobre: falta === 0, falta, ent: ultimaEntrada(prod) });
      usado += l.backorder;
    });
  }

  // pedidos com linha agotada na carteira
  const peds = new Map();
  for (const l of LINHAS) {
    if (!l.agotado) continue;
    let p = peds.get(l.pedido);
    if (!p) peds.set(l.pedido, p = { pedido: l.pedido, cliente: l.cliente, nome: l.nome, estado: l.estado, cidade: l.cidade,
      parcial: l.parcial, dataEntrega: l.dataEntrega, diasAtraso: 0, linhas: [] });
    p.diasAtraso = Math.max(p.diasAtraso, l.diasAtraso || 0);
    p.linhas.push({ l, ...info.get(l) });
  }
  const ordem = { pode: 0, parcial: 1, sem: 2 };
  const pedidos = [...peds.values()].map(p => {
    const n = p.linhas.filter(x => x.cobre).length;
    p.sit = n === p.linhas.length ? 'pode' : n ? 'parcial' : 'sem';
    p.linhas.sort((a, b) => a.l.linha - b.l.linha);
    p.temEntrada = p.linhas.some(x => x.ent);
    return p;
  }).sort((a, b) => ordem[a.sit] - ordem[b.sit] || t(a.dataEntrega) - t(b.dataEntrega) || a.pedido.localeCompare(b.pedido));

  // entradas da última carga, com quantos pedidos agotados esperam o item
  const esperando = new Map();
  for (const p of pedidos) for (const x of p.linhas) {
    const e = esperando.get(x.l.produto) || { peds: new Set(), cobre: 0, linhas: 0 };
    e.peds.add(p.pedido); e.linhas++; if (x.cobre) e.cobre++;
    esperando.set(x.l.produto, e);
  }
  const doDia = [...entradas].map(([item, es]) => ({ item, e: es.at(-1), um: d0.mapa.get(item)?.um || '' }))
    .filter(x => x.e.dia === d0.dia)
    .map(x => ({ ...x, esp: esperando.get(x.item) }))
    .sort((a, b) => (b.esp?.linhas || 0) - (a.esp?.linhas || 0) || b.e.qtd - a.e.qtd);

  EST._calc = { chave, d0, pedidos, entradasDia: doDia, nEntradas: entradas.size, temAnterior: EST.dias.length > 1 };
  return EST._calc;
}

// ---------- tela ----------
const brDataObj = d => d ? d.toLocaleDateString('pt-BR') : '';
const quandoCarga = d => { const em = d?.em?.toDate ? d.em.toDate() : null; return em ? `${em.toLocaleDateString('pt-BR')} ${em.toTimeString().slice(0, 5)}` : brData(d?.dia); };
const sitTag = k => `<span class="an-mat" style="--c:${SIT_EST[k][1]}" title="${SIT_EST[k][2]}">${SIT_EST[k][0]}</span>`;
const entradaTxt = e => e ? `+${fmt(e.qtd)} em ${brDiaMes(e.dia)}` : '';

function estoqueFiltrado(c) {
  const b = norm(EST.busca);
  return c.pedidos.filter(p => (EST.filtro === 'todos' || p.sit === EST.filtro || (EST.filtro === 'entrada' && p.temEntrada))
    && (!EST.soNP || !p.parcial)
    && (!b || norm(`${p.pedido} ${p.nome} ${p.cliente} ${p.cidade} ${p.estado} ${p.linhas.map(x => x.l.produto).join(' ')}`).includes(b)));
}

function renderEstoque() {
  ouvirEstoque();
  const el = $('#tab-estoque'), pode = podeAtualizar();
  const carregar = pode ? `<label class="btn sm" title="Selecione a planilha de estoque disponível do WMS (Item, Uom, Quantidade)">${icone('upload')}Carregar estoque do WMS
    <input type="file" id="fileEstoque" accept=".xlsx,.xlsm,.xls,.csv" hidden></label>` : '';
  const c = calcularEstoque();
  const cab = `<div class="an-cab">
      <div><h2>${icone('warehouse')}Controle de estoque</h2>
        <p class="note">${c ? `Estoque do WMS de <b>${brData(c.d0.dia)}</b> · carregado em ${quandoCarga(c.d0)} por ${esc(c.d0.por)} · ${fmt(c.d0.n)} itens${c.d0.arquivo ? ' · ' + esc(c.d0.arquivo) : ''}
          · comparado com a carteira de ${INFO_CARGA?.em?.toDate ? brDataObj(INFO_CARGA.em.toDate()) : '…'}` : 'Nenhuma planilha de estoque carregada ainda.'}</p></div>
      <div class="an-acoes">${carregar}<button class="btn sm primary" id="btnExportEstoque" ${c?.pedidos.length ? '' : 'disabled'}>${icone('file-down')}Exportar Excel</button></div>
    </div>`;
  if (!c) {
    el.innerHTML = cab + `<div class="panel"><p class="an-texto">${pode
      ? 'Todo dia, tire do WMS a planilha de estoque disponível (colunas <b>Item</b>, <b>Uom</b> e <b>Quantidade</b>) e clique em <b>Carregar estoque do WMS</b>. O sistema mostra quais pedidos agotados o estoque já consegue cumprir.'
      : 'Assim que o setor de Carteira carregar a planilha de estoque do WMS, ela aparece aqui.'}</p></div>`;
    ligarEstoque(); return;
  }
  const cont = k => c.pedidos.filter(p => p.sit === k).length;
  const linhasCobre = c.pedidos.reduce((s, p) => s + p.linhas.filter(x => x.cobre).length, 0);
  const card = (k, n, rot, sub, cor, ic) => `<button class="est-card ${EST.filtro === k ? 'on' : ''}" data-est-filtro="${k}" style="--c:${cor}">
      ${icone(ic)}<span><b>${fmt(n)}</b>${rot}<small>${sub}</small></span></button>`;
  const lista = estoqueFiltrado(c);
  const LIM = 300, vis = lista.slice(0, LIM);
  const corpo = vis.map(p => p.linhas.map((x, i) => {
    const l = x.l, pri = i === 0, rs = p.linhas.length;
    return `<tr class="${pri ? 'est-pri' : ''} ${x.cobre ? 'est-ok' : ''}">
      ${pri ? `<td rowspan="${rs}"><b>${esc(p.pedido)}</b></td><td rowspan="${rs}" class="cli" title="${esc(p.cliente)} · ${esc(p.nome)}">${esc(p.nome)}</td>
        <td rowspan="${rs}">${esc(p.estado)}</td><td rowspan="${rs}">${brDataObj(p.dataEntrega)}${p.diasAtraso > 0 ? ` <span class="late">(${p.diasAtraso} d)</span>` : ''}</td>
        <td rowspan="${rs}">${p.parcial ? 'Sim' : '<span class="nao">Não</span>'}</td><td rowspan="${rs}">${sitTag(p.sit)}</td>` : ''}
      <td>${esc(l.produto)}</td><td>${esc(l.um)}</td><td class="num">${fmt(l.backorder)}</td><td class="num">${fmt(l.dispo)}</td>
      <td class="num"><b>${fmt(x.est)}</b>${x.est > 0 && x.disp === 0 ? ` <span class="warn" title="${ESTOQUE_MINIMO} ou menos não conta (margem para erros do WMS)">≤${ESTOQUE_MINIMO}</span>` : ''}</td>
      <td class="est-ent">${x.ent ? `<span class="an-mat" style="--c:var(--st-agok)" title="Estoque subiu de ${fmt(x.ent.antes)} para ${fmt(x.ent.depois)} na carga de ${brData(x.ent.dia)}">${icone('package-plus')}${entradaTxt(x.ent)}</span>` : ''}</td>
      <td class="num" title="${x.pos}º de ${x.n} linhas na fila deste produto. Pedidos com entrega antes usam ${fmt(x.consumoAntes)}.">${x.pos}º de ${x.n}</td>
      <td>${x.cobre ? '<span class="an-mat" style="--c:var(--st-agok)">Estoque cobre</span>' : `<span class="an-mat" style="--c:var(--st-agnp)">Faltam ${fmt(x.falta)}</span>`}</td></tr>`;
  }).join('')).join('');

  const ent = c.entradasDia;
  const tabEnt = !c.temAnterior
    ? `<p class="an-texto">A data de produção aparece a partir da segunda carga: o sistema compara o estoque de um dia com o da carga anterior e registra o que subiu.</p>`
    : !ent.length ? '<p class="an-texto">Nenhum item subiu de estoque em relação à carga anterior.</p>'
    : `<div class="wrap rolagem est-rolagem-ent"><table class="ped"><thead><tr><th>Item</th><th>UM</th><th class="num">Entrada</th><th class="num">Antes</th><th class="num">Agora</th><th class="num">Pedidos agotados esperando</th><th class="num">Linhas que o estoque cobre</th></tr></thead><tbody>
        ${ent.map(x => `<tr><td><b>${esc(x.item)}</b></td><td>${esc(x.um)}</td><td class="num"><span class="an-mat" style="--c:var(--st-agok)">+${fmt(x.e.qtd)}</span></td><td class="num">${fmt(x.e.antes)}</td><td class="num">${fmt(x.e.depois)}</td>
          <td class="num">${x.esp ? `<a href="#" data-est-item="${esc(x.item)}">${fmt(x.esp.peds.size)}</a>` : '<span class="muted">—</span>'}</td><td class="num">${x.esp ? `${fmt(x.esp.cobre)} de ${fmt(x.esp.linhas)}` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;

  el.innerHTML = cab + `
    <div class="est-cards">
      ${card('todos', c.pedidos.length, 'pedidos com item agotado', `${fmt(c.pedidos.reduce((s, p) => s + p.linhas.length, 0))} linhas agotadas na carteira`, 'var(--marca)', 'clipboard-list')}
      ${card('pode', cont('pode'), 'podem ser cumpridos', `${fmt(linhasCobre)} linhas já têm estoque`, 'var(--st-agok)', 'circle-check')}
      ${card('parcial', cont('parcial'), 'cumprem em parte', 'só algumas linhas têm estoque', 'var(--st-agend)', 'circle-dot')}
      ${card('sem', cont('sem'), 'ainda sem estoque', 'nenhuma linha coberta', 'var(--st-agnp)', 'circle-x')}
      ${card('entrada', c.pedidos.filter(p => p.temEntrada).length, 'com entrada de produção', c.temAnterior ? `${fmt(ent.length)} itens subiram na última carga` : 'a partir da 2ª carga', 'var(--fonte-bi)', 'package-plus')}
    </div>
    <div class="panel">
      <div class="an-lista-cab"><h2>${icone('list')}Pedidos com item agotado × estoque do WMS</h2></div>
      <div class="an-filtros">
        <button class="chip ${EST.soNP ? 'on' : ''}" id="estSoNP" title="Clientes que não aceitam parcial: o pedido só sai quando todas as linhas têm estoque">Só não aceita parcial</button>
        <div class="busca an-busca">${icone('search')}<input id="estBusca" type="search" placeholder="Buscar pedido, cliente, produto…" value="${esc(EST.busca)}"></div>
      </div>
      <div class="note" style="margin:0 0 8px">${fmt(lista.length)} pedidos${lista.length > LIM ? ` (mostrando ${LIM}; use os filtros ou exporte)` : ''} · o estoque é dividido na ordem da data de entrega, como a fila da carteira · ${ESTOQUE_MINIMO} ou menos não conta</div>
      ${lista.length ? `<div class="wrap rolagem"><table class="ped est-tab"><thead><tr><th>Pedido</th><th>Cliente</th><th>UF</th><th>Entrega</th><th>Aceita parcial</th><th>Situação do pedido</th>
        <th>Produto</th><th>UM</th><th class="num">Backorder</th><th class="num" title="Disponível na planilha de pedidos (carteira)">Disp. carteira</th><th class="num" title="Quantidade na planilha de estoque do WMS">Estoque WMS</th>
        <th>Entrada (produção)</th><th class="num">Fila</th><th>Item</th></tr></thead><tbody>${corpo}</tbody></table></div>` : '<p class="an-texto">Nenhum pedido com esses filtros.</p>'}
    </div>
    <div class="panel"><h2>${icone('package-plus')}Entradas na carga de ${brData(c.d0.dia)}${c.temAnterior ? ` <small class="muted" style="font-weight:500">comparado com ${brData(EST.dias[1].dia)}</small>` : ''}</h2>${tabEnt}</div>`;
  ligarEstoque();
}

function ligarEstoque() {
  $('#fileEstoque') && ($('#fileEstoque').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = ''));
  $('#btnExportEstoque') && ($('#btnExportEstoque').onclick = exportarEstoque);
  document.querySelectorAll('[data-est-filtro]').forEach(b => b.onclick = () => { EST.filtro = b.dataset.estFiltro; render(true); });
  $('#estSoNP') && ($('#estSoNP').onclick = () => { EST.soNP = !EST.soNP; render(true); });
  document.querySelectorAll('[data-est-item]').forEach(a => a.onclick = ev => {
    ev.preventDefault(); EST.filtro = 'todos'; EST.busca = a.dataset.estItem; render();
    $('#tab-estoque .est-tab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const busca = $('#estBusca');
  if (busca) {
    let t; busca.oninput = () => { clearTimeout(t); t = setTimeout(() => { EST.busca = busca.value; render(true); const n = $('#estBusca'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  }
}

// ---------- exportação ----------
async function exportarEstoque() {
  const c = calcularEstoque();
  if (!c) return toast('Nenhuma planilha de estoque carregada', true);
  const lista = estoqueFiltrado(c);
  if (!lista.length) return toast('Nenhum pedido com os filtros atuais', true);
  const cab = ['Pedido', 'Cliente', 'Nome', 'UF', 'Cidade', 'Data entrega', 'Dias atraso', 'Aceita parcial', 'Situação do pedido',
    'Produto', 'UM', 'Backorder', 'Disp. carteira', 'Estoque WMS', 'Entrada (produção)', 'Fila', 'Situação do item'];
  const linhas = lista.flatMap(p => p.linhas.map(x => [
    p.pedido, p.cliente, p.nome, p.estado, p.cidade, brDataObj(p.dataEntrega), p.diasAtraso || '', p.parcial ? 'Sim' : 'Não', SIT_EST[p.sit][0],
    x.l.produto, x.l.um, x.l.backorder, x.l.dispo, x.est, entradaTxt(x.ent), `${x.pos}º de ${x.n}`, x.cobre ? 'Estoque cobre' : `Faltam ${fmt(x.falta)}`,
  ]));
  const filtros = [EST.filtro !== 'todos' && (EST.filtro === 'entrada' ? 'com entrada de produção' : SIT_EST[EST.filtro][0]), EST.soNP && 'só não aceita parcial', EST.busca && `busca "${EST.busca}"`].filter(Boolean).join(' · ') || 'nenhum';
  const topo = [[`Controle de estoque · WMS de ${brData(c.d0.dia)}`], [`Filtros: ${filtros}`],
    [`${fmt(lista.length)} pedidos com item agotado · estoque dividido na ordem da data de entrega · ${ESTOQUE_MINIMO} ou menos não conta`], []];
  const ws = XLSX.utils.aoa_to_sheet([...topo, cab, ...linhas]);
  ws['!cols'] = [12, 12, 34, 5, 18, 12, 10, 12, 17, 18, 6, 11, 12, 12, 17, 10, 16].map(wch => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: topo.length, c: 0 }, e: { r: topo.length + linhas.length, c: cab.length - 1 } }) };
  formatarTabela(ws, { cab: topo.length });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Estoque x agotados');
  await gravarExcel(wb, `controle_estoque_${c.d0.dia}.xlsx`);
  toast(`Exportados ${fmt(lista.length)} pedidos`);
}
