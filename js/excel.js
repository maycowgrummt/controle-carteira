/* Formatação dos Excel exportados: cabeçalho colorido, linhas zebradas, números formatados
 * e destaque nas informações que importam (status, atraso, agotado, motivo).
 *
 * A biblioteca de leitura (lib/xlsx.full.min.js) não grava estilos. Para gravar, usamos a
 * xlsx-js-style (lib/xlsx-estilo.min.js), carregada só na primeira exportação. Ela também se
 * chama XLSX, então guardamos a dela à parte e devolvemos a original.
 */
"use strict";

let XLSX_ESTILO = null;
function carregarXlsxEstilo() {
  if (XLSX_ESTILO) return Promise.resolve(XLSX_ESTILO);
  return new Promise((ok, erro) => {
    const original = window.XLSX;
    const s = document.createElement('script');
    s.src = 'lib/xlsx-estilo.min.js';
    s.onload = () => { XLSX_ESTILO = window.XLSX; window.XLSX = original; ok(XLSX_ESTILO); };
    s.onerror = () => { window.XLSX = original; erro(new Error('Não foi possível carregar a biblioteca do Excel')); };
    document.head.appendChild(s);
  });
}

// Grava o arquivo com estilos. Se a biblioteca de estilos falhar, grava sem formatação.
async function gravarExcel(wb, nome) {
  try { (await carregarXlsxEstilo()).writeFile(wb, nome, { cellStyles: true }); }
  catch (e) { console.error(e); XLSX.writeFile(wb, nome); }
}

// ---------- cores (padrão Darnel) ----------
const XL = {
  marca: '0072BC', marcaEscura: '004F86', branco: 'FFFFFF', texto: '1F2937', cinza: '6B7280',
  zebra: 'F3F7FB', borda: 'D5DCE5', rotulo: 'EAF2FA',
};
// [fundo, texto] de cada destaque
const XL_TOM = {
  vermelho: ['FDE2E2', 'B42318'], laranja: ['FFEDD5', 'C2410C'], roxo: ['EDE9FE', '6D28D9'],
  ambar: ['FEF3C7', '92400E'], verde: ['DCFCE7', '166534'], azul: ['DBEAFE', '1D4ED8'],
  cinza: ['F1F3F6', '4B5563'], teal: ['CCFBF1', '0F766E'],
};
const XL_STATUS = { AGNP: 'vermelho', AG: 'laranja', PAL: 'roxo', AGEND: 'ambar', AGOK: 'verde', DREQ: 'azul', OK: 'cinza' };
const XL_MOTIVO_ATRASO = { agnp: 'vermelho', ag: 'laranja', fila: 'ambar', ret: 'vermelho', agend: 'ambar', dreq: 'azul', pal: 'roxo', obs: 'azul', sem: 'cinza' };

const xlBorda = { style: 'thin', color: { rgb: XL.borda } };
const xlBordas = { top: xlBorda, bottom: xlBorda, left: xlBorda, right: xlBorda };
const xlFonte = (extra = {}) => ({ name: 'Calibri', sz: 10, color: { rgb: XL.texto }, ...extra });
const xlTom = (nome, negrito = true) => {
  const [fundo, cor] = XL_TOM[nome];
  return { fill: { patternType: 'solid', fgColor: { rgb: fundo } }, font: xlFonte({ bold: negrito, color: { rgb: cor } }) };
};

// Destaque de uma célula pelo nome da coluna e pelo valor. Devolve parte do estilo, ou null.
function xlDestaque(col, v) {
  if (v == null || v === '') return null;
  const t = String(v);
  if (col === 'Status gestão' || col === 'Status') {
    const k = Object.keys(STATUS).find(k => STATUS[k].nome === t);
    return k ? xlTom(XL_STATUS[k]) : null;
  }
  if (col === 'Outras regras' || col === 'Todas as regras') return { font: xlFonte({ color: { rgb: XL.cinza }, italic: true }) };
  if (col === 'Agotado' && t.startsWith('AGOTADO')) return xlTom('vermelho');
  if (col === 'Linhas agotadas' && +v > 0) return xlTom('vermelho');
  if ((col === 'Linhas sem estoque na fila' || col === 'Falta na fila') && +v > 0) return xlTom('ambar');
  if (col === 'Saldo na fila' && +v < 0) return { font: xlFonte({ bold: true, color: { rgb: XL_TOM.ambar[1] } }) };
  if (col === 'Aceita parcial' && t === 'Não') return { font: xlFonte({ bold: true, color: { rgb: XL_TOM.vermelho[1] } }) };
  if (col === 'Cita' && t === 'SEM CITA') return xlTom('ambar');
  if (col === 'Volume suspeito' && t === 'Sim') return xlTom('laranja');
  if (/^Dias atraso/.test(col) && +v > 0) return { font: xlFonte({ bold: true, color: { rgb: XL_TOM.vermelho[1] } }) };
  if (col === 'Status entrega' && /atrasad/i.test(t)) return { font: xlFonte({ bold: true, color: { rgb: XL_TOM.vermelho[1] } }) };
  if (/^Atraso/.test(col)) {
    if (/dia/.test(t)) return xlTom('vermelho');
    if (/vence hoje/.test(t)) return xlTom('ambar');
    if (/no prazo/.test(t)) return { font: xlFonte({ color: { rgb: XL_TOM.verde[1] } }) };
  }
  if (col === 'Motivo da análise') return t === 'Comercial' ? xlTom('roxo') : t === 'Logístico' ? xlTom('ambar') : null;
  if (col === 'Motivo do atraso') {
    const k = Object.keys(MOTIVOS_ATRASO).find(k => t.startsWith(MOTIVOS_ATRASO[k]));
    return k ? xlTom(XL_MOTIVO_ATRASO[k]) : null;
  }
  if (/^Em análise (na|no) /.test(col)) return t === 'Sim' ? xlTom('verde') : { font: xlFonte({ color: { rgb: XL.cinza } }) };
  if (col === 'Em análise em') return t === 'PS × WMS e BI' ? xlTom('verde', false) : t === 'Só BI' ? xlTom('teal', false) : xlTom('azul', false);
  if (col === 'Entrou hoje' && t === 'Sim') return xlTom('ambar');
  if (col === 'Pedido' || col === 'Cliente') return { font: xlFonte({ bold: true }) };
  if (col === 'Particularidades') return xlTom('ambar', false);
  if (col === 'Marcações') return xlTom('azul', false);
  if (col === 'Prospecto' && t === 'Sim') return xlTom('cinza', false);
  if (col === 'Origem' && t === 'Cadastro manual') return xlTom('roxo', false);
  if (col === 'Situação do pedido') return t === 'Pode cumprir' ? xlTom('verde') : t === 'Cumpre em parte' ? xlTom('ambar') : t === 'Sem estoque' ? xlTom('vermelho') : null;
  if (col === 'Situação do item') return t === 'Estoque cobre' ? xlTom('verde', false) : /^Faltam/.test(t) ? xlTom('vermelho', false) : null;
  if (col === 'Entrada (produção)') return xlTom('verde', false);
  if (col === 'Origem' && t === 'Planilha + edição') return xlTom('teal', false);
  return null;
}

// Formato de número pelo nome da coluna.
function xlFormato(col) {
  if (/^Valor/.test(col)) return '"R$" #,##0.00';
  if (/Volume m³/.test(col)) return '#,##0.000';
  if (/Peso kg/.test(col)) return '#,##0.0';
  if (/^(Dias|Linhas|Pedidos|Qtd|Backorder|Disponível|Saldo)/.test(col)) return '#,##0';
  return null;
}

/* Formata uma tabela: a linha `cab` é o cabeçalho e o resto até o fim são os dados.
 * Linhas acima do cabeçalho (título, filtros) ficam como título e subtítulo. */
function formatarTabela(ws, { cab = 0, titulo = true } = {}) {
  const X = XLSX.utils;
  if (!ws['!ref']) return ws;
  const R = X.decode_range(ws['!ref']);
  const nomes = [];
  for (let c = R.s.c; c <= R.e.c; c++) nomes[c] = String(ws[X.encode_cell({ r: cab, c })]?.v ?? '');

  // título e linhas de informação acima do cabeçalho
  for (let r = 0; r < cab; r++) {
    const cel = ws[X.encode_cell({ r, c: 0 })];
    if (!cel) continue;
    cel.s = r === 0 && titulo
      ? { font: xlFonte({ sz: 14, bold: true, color: { rgb: XL.marcaEscura } }) }
      : { font: xlFonte({ italic: true, color: { rgb: XL.cinza } }) };
  }
  // cabeçalho
  for (let c = R.s.c; c <= R.e.c; c++) {
    const a = X.encode_cell({ r: cab, c });
    ws[a] = ws[a] || { t: 's', v: '' };
    ws[a].s = {
      fill: { patternType: 'solid', fgColor: { rgb: XL.marca } },
      font: xlFonte({ bold: true, color: { rgb: XL.branco } }),
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      border: { ...xlBordas, bottom: { style: 'medium', color: { rgb: XL.marcaEscura } } },
    };
  }
  // dados
  for (let r = cab + 1; r <= R.e.r; r++) {
    const zebra = (r - cab) % 2 === 0;
    for (let c = R.s.c; c <= R.e.c; c++) {
      const a = X.encode_cell({ r, c });
      const cel = ws[a] = ws[a] || { t: 's', v: '' };
      const base = {
        font: xlFonte(),
        border: xlBordas,
        alignment: { vertical: 'top', wrapText: /Detalhe|Observação|Motivo do atraso|Situação/.test(nomes[c]) },
        ...(zebra ? { fill: { patternType: 'solid', fgColor: { rgb: XL.zebra } } } : {}),
      };
      const fmt = cel.t === 'n' ? (cel.z || xlFormato(nomes[c])) : null;
      if (fmt) { cel.z = fmt; base.numFmt = fmt; base.alignment.horizontal = 'right'; }
      const d = xlDestaque(nomes[c], cel.v);
      cel.s = d ? { ...base, ...d, alignment: { ...base.alignment, ...(d.alignment || {}) } } : base;
    }
  }
  ws['!rows'] = ws['!rows'] || [];
  ws['!rows'][cab] = { hpt: 30 };
  if (titulo && cab > 0) ws['!rows'][0] = { hpt: 22 };
  return ws;
}

/* Formata uma aba de resumo (rótulo na coluna A, valores ao lado).
 * `cabecalhos`: índices das linhas que são cabeçalho de quadro; `secoes`: linhas de seção. */
function formatarResumo(ws, { cabecalhos = [], secoes = [] } = {}) {
  const X = XLSX.utils;
  if (!ws['!ref']) return ws;
  const R = X.decode_range(ws['!ref']);
  for (let r = R.s.r; r <= R.e.r; r++) {
    for (let c = R.s.c; c <= R.e.c; c++) {
      const a = X.encode_cell({ r, c });
      const cel = ws[a];
      if (r === 0) { if (cel) cel.s = { font: xlFonte({ sz: 14, bold: true, color: { rgb: XL.marcaEscura } }) }; continue; }
      if (cabecalhos.includes(r)) {
        ws[a] = cel || { t: 's', v: '' };
        ws[a].s = { fill: { patternType: 'solid', fgColor: { rgb: XL.marca } }, font: xlFonte({ bold: true, color: { rgb: XL.branco } }), border: xlBordas, alignment: { horizontal: c ? 'center' : 'left' } };
        continue;
      }
      if (!cel) continue;
      if (secoes.includes(r)) { cel.s = { font: xlFonte({ sz: 11, bold: true, color: { rgb: XL.marca } }) }; continue; }
      cel.s = c === 0
        ? { fill: { patternType: 'solid', fgColor: { rgb: XL.rotulo } }, font: xlFonte({ bold: true }), border: xlBordas, alignment: { vertical: 'top' } }
        : { font: xlFonte(cel.t === 'n' ? { bold: true } : {}), border: xlBordas, alignment: { vertical: 'top', wrapText: true, horizontal: cel.t === 'n' ? 'center' : 'left' } };
    }
  }
  return ws;
}
