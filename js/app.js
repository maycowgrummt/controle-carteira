/* Controle de Carteira: painel de pedidos abertos.
 * Lê a Pedidos_Abertos_LOG (aba Consulta1) e a "Clientes com agenda", aplica as regras
 * da gestora e monta o painel. A gravação no Firebase fica em js/nuvem.js.
 */

// ===================== REGRAS DE NEGÓCIO =====================
// A ordem abaixo é a prioridade: a linha fica com o primeiro status que se aplica
// e os outros aparecem como etiquetas ao lado.
const STATUS = {
  AGNP:  { nome: 'Agotado · não aceita parcial', cor: 'var(--st-agnp)', icone: 'octagon-x',
           desc: 'Pedido de cliente que NÃO aceita parcial com pelo menos 1 linha agotada. Todas as linhas do pedido ficam travadas.' },
  AG:    { nome: 'Agotado', cor: 'var(--st-ag)', icone: 'package-x',
           desc: 'Linha sem estoque (Disponível − Backorder < 0) ou com estoque no WMS de 10 ou menos. Cliente aceita parcial: as demais linhas podem seguir.' },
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

// Clientes paletizados. A busca é pelo nome para pegar todas as filiais e códigos.
const PALETIZADOS = [
  /SONDA SUPERMERCADOS/, /\bIRMAOS BOA\b/, /CIA\.? BEAL/, /\bCONDOR\b/,
  /\bSDB\b/, /MUFFATO/, /ANGELONI/, /\bKOCH\b/,
];

// Menos de 1 kg por m³ não existe na prática: indica volume cadastrado errado no produto.
const DENSIDADE_MIN = 1;
// Estoque disponível no WMS (Qtde_Status_DISPO) igual ou abaixo deste valor já conta como agotado.
// Margem de segurança para erros de inventário do WMS (pedido da gestão).
const ESTOQUE_MINIMO = 10;

// ===================== ESTADO =====================
let LINHAS = [];          // linhas já com status e etiquetas
let AGENDA = null;        // Map: código do cliente -> {nf, obs, nome}
let PEDIDOS_RAW = null;
let NOME_PED = '', NOME_AG = '';
let FILTRADAS = [];
let tabAtual = 'resumo';
const abertos = new Set(); // pedidos abertos na tabela (linhas visíveis)
let ordenacao = { col: 'diasAtraso', dir: -1 };
const FRETES = new Set();   // fretes marcados no filtro (vazio = todos)

// ===================== UTIL =====================
const $ = s => document.querySelector(s);
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : 0; };
const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const brlCurto = v => v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : brl(v);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

// ===================== ÍCONES E TEMA CLARO/ESCURO =====================
// Os ícones Lucide são desenhados sempre que aparece um <i data-lucide> novo na página.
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
// dense e sem HTML/estilos: gasta bem menos memória (o cadastro de clientes tem ~100 mil linhas)
function lerPlanilha(file) {
  return file.arrayBuffer().then(buf => XLSX.read(buf, { type: 'array', cellDates: true, dense: true, cellHTML: false, cellStyles: false }));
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
  const bi = lerBI(wb);   // js/analise.js
  if (bi) { BI_LIDO = { ...bi, nome: file.name }; return 'bi'; }
  const est = lerEstoque(wb);    // js/estoque.js
  if (est) { ESTOQUE_LIDO = { ...est, nome: file.name }; return 'estoque'; }
  const cli = lerClientes(wb);   // js/clientes.js
  if (cli) { CLIENTES_LIDOS.push({ ...cli, nome: file.name }); return 'clientes'; }
  throw new Error(`"${file.name}" não parece nenhuma das planilhas esperadas.`);
}

// Só os perfis Administrador e Carteira carregam planilhas. Depois de ler os arquivos,
// envia a carteira para o Firebase e todos os usuários passam a ver a mesma versão.
// Se o envio falhar, a tela volta para a carteira que estava antes.
// A planilha do BI (Linhas Pedido) vai para a aba Pedidos em análise; a carteira carregada
// também atualiza o retrato do dia dessa aba.
async function receberArquivos(files) {
  const st = $('#dropStatus');
  if (!files.length) return;
  if (!podeAtualizar()) { toast('Seu perfil é só de consulta: quem carrega as planilhas é o perfil Carteira ou Administrador.', true); return; }
  const antes = { PEDIDOS_RAW, AGENDA, NOME_PED, NOME_AG };
  let leuCarteira = false, bi = null, carteiraNova = false;
  BI_LIDO = null; CLIENTES_LIDOS = []; ESTOQUE_LIDO = null;
  for (const f of files) {
    try {
      ocupado(true, `Lendo ${f.name}…`);
      await new Promise(r => setTimeout(r, 60));   // deixa o aviso aparecer antes de a leitura travar a tela
      const tipo = await carregarArquivo(f);
      if (tipo === 'bi') bi = BI_LIDO; else if (tipo !== 'clientes' && tipo !== 'estoque') leuCarteira = true;
    } catch (e) { st.textContent = e.message; toast(e.message, true); }
  }
  ocupado(false);
  // estoque do WMS (aba Controle de estoque): não mexe na carteira
  if (ESTOQUE_LIDO) {
    const lido = ESTOQUE_LIDO; ESTOQUE_LIDO = null;
    try {
      ocupado(true, 'Salvando o estoque do WMS…');
      const r = await salvarEstoque(lido);
      toast(`Estoque do WMS de ${brData(r.dia)} carregado: ${fmt(r.n)} itens`);
      if (!$('#app').hidden) trocarAba('estoque');
    } catch (e) { console.error(e); toast('Não foi possível salvar o estoque: ' + authMsg(e), true); }
    finally { ocupado(false); }
  }
  // cadastro de clientes (aba Clientes): não mexe na carteira
  if (CLIENTES_LIDOS.length) {
    const lidos = CLIENTES_LIDOS; CLIENTES_LIDOS = [];
    try {
      ocupado(true, 'Enviando o cadastro de clientes…');
      const n = await salvarClientes(lidos);
      const inativos = lidos.reduce((s, l) => s + l.inativos, 0);
      toast(`Cadastro de clientes atualizado: ${fmt(n)} clientes ativos` + (inativos ? ` (${fmt(inativos)} linhas inativas ignoradas)` : '')
        + (lidos.some(l => l.cortado) ? '. Atenção: a planilha veio cortada pelo PeopleSoft.' : ''), lidos.some(l => l.cortado));
      if (!$('#app').hidden) trocarAba('clientes');
    } catch (e) { console.error(e); toast('Não foi possível salvar o cadastro de clientes: ' + authMsg(e), true); }
    finally { ocupado(false); }
  }
  if (leuCarteira && !PEDIDOS_RAW) { st.textContent = 'Falta a planilha de Pedidos Abertos.'; ({ AGENDA, NOME_AG } = antes); leuCarteira = false; }
  if (leuCarteira) {
    try {
      await enviarNuvem();
      processar();
      carteiraNova = true;
      toast('Carteira atualizada para todos os usuários');
    } catch (e) {
      console.error(e);
      ({ PEDIDOS_RAW, AGENDA, NOME_PED, NOME_AG } = antes);
      mostrarInfoCarga();
      toast('Não foi possível enviar a carteira: ' + authMsg(e), true);
    } finally { ocupado(false); }
  }
  if (!bi && !carteiraNova) return;
  try {
    ocupado(true, 'Atualizando os pedidos em análise…');
    await salvarAnalise({ ps: carteiraNova || cargaEhDeHoje(), psNova: carteiraNova, bi });
    salvarResumoAlerta();   // alertas.js: cartão do lembrete no Teams (não espera)
    if (bi) {
      toast(LINHAS.length ? 'Planilha do BI carregada' : 'Planilha do BI carregada. Carregue também a Pedidos Abertos para comparar.');
      if (!$('#app').hidden) trocarAba('analise');
    }
  } catch (e) {
    console.error(e);
    toast('Não foi possível salvar os pedidos em análise: ' + authMsg(e), true);
  } finally { ocupado(false); BI_LIDO = null; }
}

// ===================== PROCESSAMENTO =====================
// Anotação manual da planilha: coluna OBS (planilhas novas) ou Coluna1 (antigas).
// "AGOTADO" sozinho não entra: a planilha escreve isso quando BACK ORDER é negativo, e o sistema já calcula.
function obsDaPlanilha(r) {
  const t = String(r.OBS ?? r.Coluna1 ?? '').trim();
  return norm(t) === 'AGOTADO' ? '' : t;
}

/* Fila de estoque por data de entrega.
 * O disponível de cada produto (Qtde_Status_DISPO) é dividido entre todas as linhas abertas, da DataEntrega
 * mais antiga para a mais nova (empate: pedido e linha). A linha que chega quando o estoque já acabou fica
 * "sem estoque na fila", mesmo que sozinha coubesse no estoque. É informação extra: não muda o agotado da gestão. */
function calcularFila(linhas) {
  const porProduto = new Map();
  for (const l of linhas) {
    l.saldoFila = l.dispo - l.backorder; l.faltaFila = 0; l.posFila = 0; l.consumoAntes = 0;
    if (!l.produto || l.backorder <= 0) continue;
    if (!porProduto.has(l.produto)) porProduto.set(l.produto, []);
    porProduto.get(l.produto).push(l);
  }
  const t = d => d ? d.getTime() : Infinity;
  for (const lista of porProduto.values()) {
    lista.sort((a, b) => t(a.dataEntrega) - t(b.dataEntrega) || a.pedido.localeCompare(b.pedido) || a.linha - b.linha);
    let usado = 0;
    lista.forEach((l, i) => {
      l.posFila = i + 1;
      l.consumoAntes = usado;
      usado += l.backorder;
      l.saldoFila = l.dispo - usado;
      l.faltaFila = l.saldoFila < 0 ? Math.min(l.backorder, -l.saldoFila) : 0;
    });
  }
}

function processar() {
  const agenda = AGENDA || new Map();
  LINHAS = PEDIDOS_RAW.filter(r => r.Pedido).map(r => {
    const dispo = num(r.Qtde_Status_DISPO), back = num(r.Backorder);
    const saldo = dispo - back;                       // mesma conta da coluna "qtd" da planilha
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
      diasAtraso: num(r.DiasAtraso_Transit), limite: toDate(r.DataLimite_Transit), liberPed: toDate(r.DataLiberPed),
      produto: r.Produto || '', um: r.UnidadeMedida || '',
      qPed, qEnv: num(r.QuantidadeEnviada), backorder: back, dispo, saldo,
      agotado: back > 0 && (saldo < 0 || dispo <= ESTOQUE_MINIMO),
      estoqueBaixo: back > 0 && saldo >= 0 && dispo <= ESTOQUE_MINIMO,   // agotado só pela margem de segurança
      valorPend: qPed ? num(r.PrecoTotal) * back / qPed : 0,
      peso, vol,
      volSuspeito: vol > 0.5 && peso / vol < DENSIDADE_MIN,
      retPed: norm(r.RetencaoPedido) === 'NAO' ? '' : String(r.RetencaoPedido || '').trim(),
      retLin: norm(r.RetencaoLinha) === 'NAO' ? '' : String(r.RetencaoLinha || '').trim(),
      statusPS: r.StatusPS, wms: r.StatusWMS || '',
      obs: obsDaPlanilha(r),
      cita, semCita: !cita,
      calendario: r['Calendarização'] && r['Calendarização'] !== '#N/A' ? r['Calendarização'] : '',
      precisaAgenda: agenda.has(norm(r.Cliente)),
      agendaInfo: agenda.get(norm(r.Cliente)) || null,
      paletizado: PALETIZADOS.some(rx => rx.test(nomeN)),
      industria: norm(r.Canal) === 'INDUSTRIA',
    };
  });

  calcularFila(LINHAS);

  // Regra da gestora: se o cliente não aceita parcial e uma linha está agotada,
  // o pedido inteiro fica travado e todas as linhas entram no status AGNP.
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
  montarFretes(uniq('frete'));
  const g = $('#fGestao'), atual = g.value;
  g.innerHTML = '<option value="">Status gestão: todos</option>' +
    '<option value="AGOTADOS">Agotado (todos)</option>' +
    ORDEM.map(k => `<option value="${k}">${STATUS[k].nome}</option>`).join('') +
    '<option value="FILA">Sem estoque na fila (data de entrega)</option>';
  g.value = atual;
}
// Botões de frete: dá para marcar mais de um. CIF, FOB, FCA e EX vêm primeiro; outros tipos aparecem depois.
function montarFretes(tipos) {
  const ordem = ['CIF', 'FOB', 'FCA', 'EX'];
  tipos.sort((a, b) => ((ordem.indexOf(a) + 1) || 99) - ((ordem.indexOf(b) + 1) || 99) || a.localeCompare(b));
  [...FRETES].forEach(f => { if (!tipos.includes(f)) FRETES.delete(f); });
  $('#fFrete').innerHTML = `${icone('truck')}<span class="rot">Frete</span>` + tipos.map(f =>
    `<button type="button" class="chip ${FRETES.has(f) ? 'on' : ''}" data-frete="${esc(f)}" aria-pressed="${FRETES.has(f)}">${esc(f)}</button>`).join('');
  $('#fFrete').querySelectorAll('.chip').forEach(c => c.onclick = () => {
    const f = c.dataset.frete;
    FRETES.has(f) ? FRETES.delete(f) : FRETES.add(f);
    c.classList.toggle('on', FRETES.has(f)); c.setAttribute('aria-pressed', FRETES.has(f));
    render();
  });
}
// O calendário só deixa escolher datas entre a menor e a maior do campo escolhido.
function limitesPeriodo() {
  const dias = LINHAS.map(l => diaISO(l[$('#fDataCampo').value])).filter(Boolean).sort();
  ['#fDataDe', '#fDataAte'].forEach(s => { $(s).min = dias[0] || ''; $(s).max = dias[dias.length - 1] || ''; });
}
// Lista de pedidos colada (do Teams, e-mail, Excel...): pega tudo que tem cara de número de pedido (ex.: DBP0608444).
const pedidosDoTexto = t => [...new Set(String(t || '').toUpperCase().match(/[A-Z]{2,5}\d{5,}/g) || [])];
// Com 2 ou mais pedidos no campo de busca, a busca vira filtro por lista.
const listaDaBusca = () => { const l = pedidosDoTexto($('#fBusca').value); return l.length >= 2 ? l : null; };
// Ao colar no campo de busca, troca as quebras de linha por espaço (o campo é de uma linha só).
function colarLista(input, aoColar) {
  input.addEventListener('paste', e => {
    const txt = e.clipboardData?.getData('text') || '';
    const peds = pedidosDoTexto(txt);
    if (peds.length < 2) return;
    e.preventDefault();
    aoColar(peds);
  });
}

function aplicarFiltros() {
  const u = $('#fUnidade').value, c = $('#fCanal').value, e = $('#fEstado').value,
        w = $('#fWms').value, g = $('#fGestao').value, b = norm($('#fBusca').value),
        atr = $('#fAtraso').value;
  const noStatus = l => !g || (g === 'AGOTADOS' ? l.tags.includes('AG') || l.tags.includes('AGNP') : g === 'FILA' ? l.faltaFila > 0 : l.tags.includes(g));
  const lista = listaDaBusca(), naLista = lista && new Set(lista);
  const noAtraso = l => !atr || (atr === 'sim' ? l.diasAtraso > 0 : l.diasAtraso <= 0);
  // O período compara só o dia (AAAA-MM-DD) e ignora a hora.
  const campo = $('#fDataCampo').value, de = $('#fDataDe').value, ate = $('#fDataAte').value;
  const noPeriodo = l => {
    if (!de && !ate) return true;
    const d = diaISO(l[campo]);
    return !!d && (!de || d >= de) && (!ate || d <= ate);
  };
  FILTRADAS = LINHAS.filter(l =>
    (!u || l.unidade === u) && (!c || l.canal === c) && (!e || l.estado === e) &&
    (!w || l.wms === w) && (!FRETES.size || FRETES.has(l.frete)) && noStatus(l) && noAtraso(l) && noPeriodo(l) &&
    (naLista ? naLista.has(l.pedido) : (!b || norm(`${l.pedido} ${l.cliente} ${l.nome} ${l.produto} ${l.cidade} ${l.rep}`).includes(b))));
}
const uniqFretes = () => [...new Set(LINHAS.map(l => l.frete).filter(Boolean))];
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
            linhas: [], nAgot: 0, nFila: 0, vol: 0, peso: 0, valor: 0, wms: new Set(), tags: new Set(), volSusp: false };
      m.set(l.pedido, p);
    }
    p.linhas.push(l);
    if (l.agotado) p.nAgot++;
    if (l.faltaFila > 0) p.nFila++;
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
// manterRolagem: ao abrir ou fechar um pedido, ou ao ordenar, a tabela não volta para o topo.
function render(manterRolagem = false) {
  const sel = `#tab-${tabAtual} .rolagem`;
  const antes = manterRolagem && document.querySelector(sel);
  const pos = antes ? [antes.scrollTop, antes.scrollLeft] : null;
  aplicarFiltros();
  renderKpis();
  ({ resumo: renderResumo, agotados: renderAgotados, m3: renderM3, pedidos: renderPedidos, analise: renderAnalise, clientes: baixarClientes, estoque: renderEstoque })[tabAtual]();
  const depois = pos && document.querySelector(sel);
  if (depois) [depois.scrollTop, depois.scrollLeft] = pos;
  ajustarAltura();
  const ex = linhasParaExportar(), nPed = new Set(ex.map(l => l.pedido)).size;
  $('#btnExportFiltro').innerHTML = `${icone('file-down')}Exportar Excel <span class="cnt-ex">${fmt(nPed)} ped.</span>`;
  $('#btnExportFiltro').disabled = !ex.length;
  $('#btnExportFiltro').title = `Baixa em Excel os ${fmt(nPed)} pedidos (${fmt(ex.length)} linhas) que aparecem com os filtros atuais`;
}

// A tabela de pedidos rola por dentro. A altura sai do tamanho da janela, assim o cabeçalho
// da tabela não fica escondido atrás da barra do topo mesmo com a página rolada até o fim.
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
  // [rótulo, valor, subtítulo, ícone, cor, status]. Os cartões com status filtram ao clicar.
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

  // Tabela de pedidos por status de gestão × status WMS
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
      <tbody>${susp.map(l => `<tr><td>${esc(l.pedido)}</td><td>${esc(l.nome)}</td><td>${esc(l.estado)}</td><td>${esc(l.produto)}</td><td class="num">${fmt(l.backorder)}</td><td class="num">${fmt(l.vol / (l.backorder || 1), 3)}</td><td class="num">${fmt(l.vol, 1)}</td><td class="num">${fmt(l.peso, 1)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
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
  ['pedido', 'Pedido'], ['nome', 'Cliente'], ['estado', 'UF'], ['cidade', 'Cidade'], ['canal', 'Canal'], ['frete', 'Frete'],
  ['parcial', 'Parcial'], ['status', 'Status gestão'], ['wms', 'WMS'], ['cita', 'Cita'],
  ['dataEntrega', 'Entrega'], ['diasAtraso', 'Atraso (d)', 1], ['nLinhas', 'Linhas', 1], ['nAgot', 'Agot.', 1], ['nFila', 'Fila', 1],
  ['vol', 'm³', 1], ['valor', 'Valor pend.', 1],
];
// Ordena os pedidos pela coluna clicada na tabela. A exportação usa a mesma ordem.
function ordenarPedidos(peds) {
  const { col, dir } = ordenacao;
  const val = p => col === 'nLinhas' ? p.linhas.length : col === 'status' ? ORDEM.indexOf(p.status)
    : col === 'wms' ? [...p.wms].join() : p[col] instanceof Date ? p[col].getTime() : p[col] ?? '';
  return peds.sort((a, b) => { const x = val(a), y = val(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
}
function tabelaPedidos(peds, expandirTudo) {
  const { col, dir } = ordenacao;
  ordenarPedidos(peds);

  const LIM = 400;
  const corpo = peds.slice(0, LIM).map(p => {
    const aberto = expandirTudo || abertos.has(p.pedido);
    const outras = [...p.tags].filter(t => t !== p.status).map(tag).join('');
    let h = `<tr class="ord ${aberto ? 'aberto' : ''}" data-ped="${esc(p.pedido)}" style="--c:${STATUS[p.status].cor}">
      <td><span class="seta">›</span> <b>${esc(p.pedido)}</b></td><td class="cli" title="${esc(p.cliente)} · ${esc(p.nome)}">${esc(p.nome)}</td>
      <td>${esc(p.estado)}</td><td class="cid" title="${esc(p.cidade)}">${esc(p.cidade)}</td><td>${esc(p.canal)}</td><td>${esc(p.frete)}</td>
      <td>${p.parcial ? 'Sim' : '<span class="nao">Não</span>'}</td>
      <td class="st">${pill(p.status)} ${outras}</td><td>${[...p.wms].map(esc).join(', ')}</td>
      <td>${p.cita ? fdata(p.cita) : (p.precisaAgenda ? '<span class="warn">SEM CITA</span>' : '')}</td>
      <td>${fdata(p.dataEntrega)}</td><td class="num ${p.diasAtraso > 0 ? 'late' : ''}">${p.diasAtraso || ''}</td>
      <td class="num">${p.linhas.length}</td><td class="num ${p.nAgot ? 'late' : ''}">${p.nAgot || ''}</td><td class="num ${p.nFila ? 'warn' : ''}" title="Linhas sem estoque na fila por data de entrega">${p.nFila || ''}</td>
      <td class="num">${fmt(p.vol, 2)}${p.volSusp ? ' <span class="warn" title="Volume suspeito em alguma linha">!</span>' : ''}</td>
      <td class="num">${brl(p.valor)}</td></tr>`;
    if (aberto) {
      h += `<tr class="det"><td colspan="${COLS.length}"><table><thead><tr>
        <th>Ln</th><th>Produto</th><th>UM</th><th class="num">Pedido</th><th class="num">Enviado</th><th class="num">Backorder</th>
        <th class="num">Disponível</th><th class="num">Saldo</th><th class="num" title="Estoque dividido por data de entrega, do pedido mais antigo para o mais novo">Fila (data de entrega)</th><th>WMS</th><th>PS</th><th>Retenção</th><th class="num">m³</th><th class="num">Valor pend.</th></tr></thead><tbody>
        ${p.linhas.map(l => `<tr class="${l.agotado ? 'agot' : ''}"><td>${esc(l.linha)}</td><td>${esc(l.produto)}</td><td>${esc(l.um)}</td>
          <td class="num">${fmt(l.qPed)}</td><td class="num">${fmt(l.qEnv)}</td><td class="num">${fmt(l.backorder)}</td>
          <td class="num">${fmt(l.dispo)}</td><td class="num ${l.agotado ? 'late' : ''}">${fmt(l.saldo)}${l.agotado ? ` <span title="${l.estoqueBaixo ? `Estoque no WMS de ${fmt(l.dispo)}: ${ESTOQUE_MINIMO} ou menos já conta como agotado` : 'Estoque menor que o pedido'}">AGOTADO${l.estoqueBaixo ? ' (estoque ≤ ' + ESTOQUE_MINIMO + ')' : ''}</span>` : ''}</td>
          <td class="num ${l.faltaFila ? 'warn' : ''}" title="${l.posFila ? `${l.posFila}º na fila deste produto. Pedidos com entrega antes usam ${fmt(l.consumoAntes)} de ${fmt(l.dispo)} disponíveis.` : 'Sem backorder'}">${l.faltaFila ? `faltam ${fmt(l.faltaFila)}` : l.posFila ? `ok (sobram ${fmt(l.saldoFila)})` : ''}</td>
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
  // as abas Pedidos em análise e Clientes têm números e filtros próprios
  $('#kpis').hidden = $('.toolbar').hidden = ['analise', 'clientes', 'estoque'].includes(t);
  render();
}

// ===================== EXPORTAÇÃO =====================
// Exporta o que está na tela: filtros, aba aberta e ordem da tabela.
// Na aba "Agotados s/ parcial" saem só os pedidos travados; na aba m³, só as linhas Publicado.
function linhasParaExportar() {
  if (tabAtual === 'agotados') return FILTRADAS.filter(l => l.tags.includes('AGNP'));
  if (tabAtual === 'm3') return FILTRADAS.filter(l => l.wms === 'Publicado');
  return FILTRADAS;
}

// Lista os filtros aplicados, para a aba "Filtros" do Excel e para o nome do arquivo.
function filtrosAtivos() {
  const f = [];
  const txt = s => $(s).selectedOptions[0].textContent;
  const aba = { resumo: 'Resumo por status', agotados: 'Agotados s/ parcial', m3: 'm³ por estado (Publicado)', pedidos: 'Pedidos' }[tabAtual];
  if (tabAtual === 'agotados' || tabAtual === 'm3') f.push(['Aba', aba]);
  const lista = listaDaBusca();
  if (lista) f.push(['Lista de pedidos', `${lista.length} pedidos colados: ${lista.join(', ')}`]);
  else if ($('#fBusca').value.trim()) f.push(['Busca', $('#fBusca').value.trim()]);
  [['#fUnidade', 'Unidade'], ['#fCanal', 'Canal'], ['#fEstado', 'Estado'], ['#fWms', 'Status WMS']]
    .forEach(([sel, nome]) => { if ($(sel).value) f.push([nome, $(sel).value]); });
  if (FRETES.size) f.push(['Frete', [...FRETES].join(' + ')]);
  if ($('#fGestao').value) f.push(['Status gestão', txt('#fGestao')]);
  if ($('#fAtraso').value) f.push(['Atraso', txt('#fAtraso')]);
  const de = $('#fDataDe').value, ate = $('#fDataAte').value;
  const br = v => v.split('-').reverse().join('/');
  if (de || ate) f.push([txt('#fDataCampo'), de && ate ? `${br(de)} até ${br(ate)}` : de ? `a partir de ${br(de)}` : `até ${br(ate)}`]);
  return f;
}

async function exportar() {
  if (tabAtual === 'analise') return exportarAnalise();
  if (tabAtual === 'clientes') return exportarClientes();
  if (tabAtual === 'estoque') return exportarEstoque();
  const linhas = linhasParaExportar();
  if (!linhas.length) return toast('Nenhum pedido com os filtros atuais.', true);
  const peds = ordenarPedidos(agruparPedidos(linhas));
  const dataXl = d => d || '';

  const abaPedidos = peds.map(p => ({
    Pedido: p.pedido, Cliente: p.cliente, Nome: p.nome, UF: p.estado, Cidade: p.cidade, Canal: p.canal, Frete: p.frete,
    Representante: p.rep, Unidade: p.unidade, 'Aceita parcial': p.parcial ? 'Sim' : 'Não',
    'Status gestão': STATUS[p.status].nome,
    'Outras regras': [...p.tags].filter(t => t !== p.status).map(t => STATUS[t].nome).join(' | '),
    'Status WMS': [...p.wms].join(', '),
    Cita: p.cita || (p.precisaAgenda ? 'SEM CITA' : ''), 'Data entrega': dataXl(p.dataEntrega),
    'Dias atraso': p.diasAtraso, Linhas: p.linhas.length, 'Linhas agotadas': p.nAgot, 'Linhas sem estoque na fila': p.nFila,
    'Volume m³': +p.vol.toFixed(3), 'Peso kg': +p.peso.toFixed(1), 'Valor pendente': +p.valor.toFixed(2),
  }));

  const abaLinhas = peds.flatMap(p => p.linhas).map(l => ({
    Pedido: l.pedido, Linha: l.linha, 'Status gestão': STATUS[l.status].nome,
    'Todas as regras': l.tags.map(t => STATUS[t].nome).join(' | '),
    Cliente: l.cliente, Nome: l.nome, 'Aceita parcial': l.parcial ? 'Sim' : 'Não', Canal: l.canal,
    Representante: l.rep, UF: l.estado, Cidade: l.cidade, Frete: l.frete, Unidade: l.unidade,
    'Data pedido': dataXl(l.dataPedido), 'Data entrega': dataXl(l.dataEntrega),
    'Status entrega': l.statusEntrega, 'Dias atraso': l.diasAtraso,
    Produto: l.produto, UM: l.um, 'Qtd pedido': l.qPed, 'Qtd enviada': l.qEnv, Backorder: l.backorder,
    Disponível: l.dispo, Saldo: l.saldo, Agotado: l.agotado ? (l.estoqueBaixo ? `AGOTADO (estoque ${ESTOQUE_MINIMO} ou menos)` : 'AGOTADO') : '',
    'Posição na fila': l.posFila || '', 'Usado antes na fila': l.posFila ? l.consumoAntes : '', 'Saldo na fila': l.posFila ? l.saldoFila : '',
    'Falta na fila': l.faltaFila || '', Observação: l.obs,
    'Status WMS': l.wms, 'Status PS': l.statusPS, Cita: l.cita || (l.precisaAgenda ? 'SEM CITA' : ''),
    'Precisa agenda': l.precisaAgenda ? 'Sim' : '', 'Retenção pedido': l.retPed, 'Retenção linha': l.retLin,
    'Volume m³': l.vol, 'Volume suspeito': l.volSuspeito ? 'Sim' : '', 'Peso kg': l.peso,
    'Valor pendente': +l.valorPend.toFixed(2),
  }));

  const filtros = filtrosAtivos();
  const em = new Date();
  const abaFiltros = [
    ['Exportado em', `${em.toLocaleDateString('pt-BR')} ${em.toTimeString().slice(0, 5)}`],
    ['Exportado por', SESSAO.perfil?.nome || ''],
    ['Carteira carregada', $('#infoCarga').textContent.trim()],
    ['Pedidos', peds.length], ['Linhas', abaLinhas.length],
    ['Ordenado por', `${(COLS.find(c => c[0] === ordenacao.col) || [, ordenacao.col])[1]} (${ordenacao.dir > 0 ? 'crescente' : 'decrescente'})`],
    [], ['Filtro', 'Valor'],
    ...(filtros.length ? filtros : [['(nenhum)', 'carteira inteira']]),
  ];

  const wb = XLSX.utils.book_new();
  const folha = (rows, larguras) => {
    const ws = XLSX.utils.json_to_sheet(rows, { dateNF: 'dd/mm/yyyy' });
    ws['!cols'] = Object.keys(rows[0]).map(k => ({ wch: larguras[k] || Math.max(10, k.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    return formatarTabela(ws);
  };
  const larg = { Nome: 38, Cidade: 20, Representante: 24, 'Status gestão': 26, 'Outras regras': 34, 'Todas as regras': 40, Produto: 18 };
  XLSX.utils.book_append_sheet(wb, folha(abaPedidos, larg), 'Pedidos');
  XLSX.utils.book_append_sheet(wb, folha(abaLinhas, larg), 'Linhas');
  const wf = XLSX.utils.aoa_to_sheet([['Carteira exportada'], ...abaFiltros]); wf['!cols'] = [{ wch: 22 }, { wch: 60 }];
  formatarResumo(wf, { cabecalhos: [abaFiltros.findIndex(r => r[0] === 'Filtro') + 1] });
  XLSX.utils.book_append_sheet(wb, wf, 'Filtros');

  // nome do arquivo com os filtros principais, ex.: carteira_Agotado_RS_2026-12-08.xlsx
  const partes = filtros.filter(([k]) => k !== 'Busca' && k !== 'Lista de pedidos').map(([, v]) => v.split(' (')[0])
    .map(v => v.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, ''))
    .filter(Boolean).slice(0, 4);
  await gravarExcel(wb, `carteira_${partes.length ? partes.join('_') + '_' : ''}${diaISO(em)}.xlsx`);
  toast(`Exportados ${fmt(peds.length)} pedidos (${fmt(abaLinhas.length)} linhas)`);
}

// ===================== MANUAL (botão Ajuda) =====================
// Abre o manual no lugar do painel, sem sair da página. Filtros, aba e ordem continuam como estavam.
// O texto vem do manual.html, assim só existe um manual para manter.
async function abrirManual() {
  const sec = $('#ajuda');
  if (!sec.dataset.ok) {
    try {
      const html = await (await fetch('manual.html', { cache: 'no-cache' })).text();
      const conteudo = new DOMParser().parseFromString(html, 'text/html').querySelector('main.manual');
      sec.innerHTML = `<div class="manual-barra"><button class="btn" id="btnVoltarPainel">${icone('arrow-left')}Voltar ao painel</button></div>` + conteudo.innerHTML;
      sec.querySelectorAll('.indice a').forEach(a => a.onclick = e => {
        e.preventDefault(); sec.querySelector(a.getAttribute('href'))?.scrollIntoView({ behavior: 'smooth' });
      });
      $('#btnVoltarPainel').onclick = fecharManual;
      sec.dataset.ok = '1';
    } catch (e) { console.error(e); return toast('Não foi possível abrir o manual.', true); }
  }
  document.body.classList.add('ver-manual');
  sec.hidden = false;
  $('#btnAjuda').classList.add('ativo');
  window.scrollTo(0, 0);
}
function fecharManual() {
  document.body.classList.remove('ver-manual');
  $('#ajuda').hidden = true;
  $('#btnAjuda').classList.remove('ativo');
  window.scrollTo(0, 0);
  ajustarAltura();
}
$('#btnAjuda').onclick = () => document.body.classList.contains('ver-manual') ? fecharManual() : abrirManual();
document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('ver-manual') && !$('#mdBg')) fecharManual(); });

// ===================== EVENTOS =====================
$('#filePedidos').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#fileAgenda').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#fileAmbos').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = '');
$('#btnExcluir').onclick = excluirDados;
$('#btnExport').onclick = exportar;
$('#btnExportFiltro').onclick = exportar;
['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fAtraso', '#fVolSusp', '#fDataDe', '#fDataAte'].forEach(s => $(s).onchange = render);
$('#fDataCampo').onchange = () => { limitesPeriodo(); render(); };
let tBusca; $('#fBusca').oninput = () => { clearTimeout(tBusca); tBusca = setTimeout(render, 200); };
colarLista($('#fBusca'), peds => {
  $('#fBusca').value = peds.join(' ');
  render();
  const tem = new Set(LINHAS.map(l => l.pedido)), fora = peds.filter(p => !tem.has(p));
  toast(`${fmt(peds.length)} pedidos colados` + (fora.length ? `. ${fmt(fora.length)} ${fora.length === 1 ? 'não está' : 'não estão'} na carteira: ${fora.slice(0, 5).join(', ')}${fora.length > 5 ? '…' : ''}` : ', todos na carteira'), !!fora.length);
});
$('#btnLimpar').onclick = () => {
  ['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fAtraso', '#fBusca', '#fDataDe', '#fDataAte'].forEach(s => $(s).value = '');
  FRETES.clear(); montarFretes(uniqFretes());
  render();
};
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => trocarAba(b.dataset.tab));

const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
document.addEventListener('drop', e => { if (SESSAO.perfil) receberArquivos([...e.dataTransfer.files]); });

// O js/auth.js chama esta função depois do login.
function iniciarApp() {
  const pode = podeAtualizar();
  $('.arquivos').hidden = !pode;          // perfil Consulta não carrega planilhas
  $('#btnExcluir').hidden = !pode;
  ouvirNuvem();
  ouvirAnalise();   // js/analise.js
  ouvirClientes();  // js/clientes.js
}
