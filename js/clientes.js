/* Aba Clientes: cadastro de clientes do PeopleSoft (Enderecos e Notas Cli.) com as particularidades de cada um.
 *
 * clientes/atual                      quem carregou, quando, arquivos e qual versão vale
 * clientesCargas/{versao}/blocos/{i}  clientes em JSON, já agrupados e com os campos juntados
 *
 * Cada linha da planilha é um endereço do cliente; aqui viram um cliente com a lista de endereços.
 * Os blocos só são baixados quando alguém abre a aba.
 */
"use strict";

const CLI = {
  lista: [], info: null, versao: '', baixando: false, unsub: null,
  busca: '', uf: '', vend: '', so: '', marcas: [], mostrar: 120,
};
let CLIENTES_LIDOS = [];   // planilhas de clientes lidas e ainda não salvas

// Marcações SIM/- da planilha (colunas AGENDACOM a ENTQUA). Código desconhecido aparece como veio.
const MARCAS_CLIENTE = {
  AGENDACOM: ['Agenda pelo comercial', 'agenda'], AGENDALOG: ['Agenda pela logística', 'agenda'],
  ENTSEGSEX: ['Entrega seg a sex', 'dia'], ENTSEG: ['Entrega segunda', 'dia'], ENTQUA: ['Entrega quarta', 'dia'],
  ENTQUI: ['Entrega quinta', 'dia'], ENTAM: ['Entrega de manhã', 'dia'], ENTPM: ['Entrega à tarde', 'dia'],
  AJUDANTE: ['Precisa ajudante', 'carga'], PAGADESCAR: ['Paga descarga', 'carga'], PALETIZADO: ['Paletizado', 'carga'],
  CAMINHOPEQ: ['Caminhão pequeno', 'carga'], LAUDO: ['Envia laudo', 'doc'],
};
const nomeMarca = k => MARCAS_CLIENTE[k]?.[0] || k;
const TOM_MARCA = { agenda: 'var(--st-pal)', dia: 'var(--st-dreq)', carga: 'var(--st-ag)', doc: 'var(--fonte-bi)' };

// ---------- leitura da planilha ----------
const soDigitos = s => String(s ?? '').replace(/\D/g, '');
const limpo = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const vazioPS = s => { const t = limpo(s); return !t || t === '-' ? '' : t; };

function formatarFone(prefixo, tel) {
  let d = soDigitos(tel), p = soDigitos(prefixo);
  if (!d) return '';
  if (p === '55') p = '';                      // código do país, não é DDD
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  let ddd = '';
  if (d.length >= 10) { ddd = d.slice(0, 2); d = d.slice(2); }
  else if (p) ddd = p.slice(-2);
  if (d.length !== 8 && d.length !== 9) return limpo(`${prefixo} ${tel}`);
  const num = d.length === 9 ? `${d.slice(0, 5)}-${d.slice(5)}` : `${d.slice(0, 4)}-${d.slice(4)}`;
  return ddd ? `(${ddd}) ${num}` : num;
}
function formatarDoc(tipo, id) {
  const d = soDigitos(id), t = norm(tipo);
  if (t === 'CNJ' && d.length && d.length <= 14) {
    const x = d.padStart(14, '0');
    return `CNPJ ${x.slice(0, 2)}.${x.slice(2, 5)}.${x.slice(5, 8)}/${x.slice(8, 12)}-${x.slice(12)}`;
  }
  if (t === 'CPF' && d.length && d.length <= 11) {
    const x = d.padStart(11, '0');
    return `CPF ${x.slice(0, 3)}.${x.slice(3, 6)}.${x.slice(6, 9)}-${x.slice(9)}`;
  }
  return limpo(`${tipo} ${id}`);
}
const formatarCep = c => { const d = soDigitos(c); return d ? (d.length <= 8 ? d.padStart(8, '0').replace(/(\d{5})(\d{3})/, '$1-$2') : d) : ''; };

// Lê as abas que têm o cadastro. Devolve { clientes, linhas, cortado } ou null se não for essa planilha.
function lerClientes(wb) {
  const mapa = new Map(); let linhas = 0, cortado = false, achou = false;
  for (const nomeAba of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[nomeAba], { header: 1, defval: '', raw: false, blankrows: false });
    const h = rows.slice(0, 6).findIndex(r => r.map(limpo).includes('Cliente') && r.map(limpo).includes('MENSAGEM'));
    if (h < 0) continue;
    achou = true;
    if (rows.slice(0, h).some(r => r.some(c => /muito grande|ultrapassou o tamanho/i.test(String(c))))) cortado = true;
    const cab = rows[h].map(limpo);
    const col = (nome, n = 0) => { let k = -1; for (let i = 0; i <= n; i++) { k = cab.indexOf(nome, k + 1); if (k < 0) return -1; } return k; };
    const C = {
      cod: col('Cliente'), nome: col('Nome'), status: col('Status cadastro'), vend: col('Nome', 1), desc: col('Descrição'),
      rua: col('Endereço 1'), num: col('Endereço 2'), bairro: col('Condado'), cidade: col('Cidade'), uf: col('Est'), cep: col('CEP'),
      pref: col('Prefixo'), tel: col('Telefone'), tipo: col('Tipo', 1), id: col('Nº ID'), ie: col('Núm. IE'), email: col('E-Mail (Para)'),
      msg: col('MENSAGEM'),
    };
    const ini = col('AGENDACOM'), fim = col('OUTROS');
    const colMarcas = ini >= 0 ? cab.map((n, i) => [n, i]).filter(([n, i]) => i >= ini && (fim < 0 ? i < C.msg : i < fim) && n) : [];
    const v = (r, k) => k >= 0 ? limpo(r[k]) : '';
    for (const r of rows.slice(h + 1)) {
      const cod = v(r, C.cod).toUpperCase();
      if (!cod) continue;
      linhas++;
      let c = mapa.get(cod);
      if (!c) mapa.set(cod, c = { c: cod, n: '', s: '', v: '', d: '', ie: '', e: [], m: [], p: false, f: [], end: [] });
      c.n ||= v(r, C.nome); c.s ||= v(r, C.status); c.v ||= v(r, C.vend);
      c.d ||= (v(r, C.id) ? formatarDoc(v(r, C.tipo), v(r, C.id)) : '');
      c.ie ||= v(r, C.ie);
      const email = v(r, C.email);
      if (email) for (const e of email.split(/[;,\s]+/).filter(x => x.includes('@'))) if (!c.e.includes(e)) c.e.push(e);
      // a mensagem mantém as quebras de linha (cada instrução numa linha)
      const msg = vazioPS(C.msg >= 0 ? r[C.msg] : '') && String(r[C.msg]).replace(/\r/g, '').split('\n').map(limpo).filter(Boolean).join('\n');
      if (norm(msg) === 'PROSPECTO') c.p = true;
      else if (msg && !c.m.includes(msg)) c.m.push(msg);
      for (const [n, i] of colMarcas) if (norm(r[i]) === 'SIM' && !c.f.includes(n)) c.f.push(n);
      const rua = [v(r, C.rua), vazioPS(v(r, C.num))].filter(Boolean).join(', ');
      const end = [v(r, C.desc), rua, v(r, C.bairro), v(r, C.cidade), v(r, C.uf).toUpperCase(), formatarCep(v(r, C.cep)), formatarFone(v(r, C.pref), v(r, C.tel))];
      if (!c.end.some(x => x.join('|') === end.join('|'))) c.end.push(end);
    }
  }
  if (!achou) return null;
  return { clientes: [...mapa.values()], linhas, cortado };
}

// Junta as planilhas lidas (cliente repetido em dois arquivos fica com os dados somados).
function juntarClientes(lidos) {
  const mapa = new Map();
  for (const { clientes } of lidos) for (const c of clientes) {
    const a = mapa.get(c.c);
    if (!a) { mapa.set(c.c, c); continue; }
    for (const k of ['e', 'm', 'f']) for (const x of c[k]) if (!a[k].includes(x)) a[k].push(x);
    for (const e of c.end) if (!a.end.some(x => x.join('|') === e.join('|'))) a.end.push(e);
    a.p ||= c.p;
  }
  // ordem alfabética sem o CNPJ/CPF que alguns nomes trazem na frente (ex.: "11.838.830 ZULEICA…")
  const chave = n => n.replace(/^[\d.\-/\s]+/, '');
  return [...mapa.values()].sort((a, b) => chave(a.n).localeCompare(chave(b.n), 'pt-BR'));
}

// ---------- nuvem ----------
async function salvarClientes(lidos) {
  const lista = juntarClientes(lidos);
  if (!lista.length) throw new Error('A planilha de clientes não tem nenhum cliente.');
  const blocos = []; let atual = [], tam = 0;
  for (const c of lista) {
    const t = JSON.stringify(c).length + 1;
    if (tam + t > MAX_BLOCO && atual.length) { blocos.push(atual); atual = []; tam = 0; }
    atual.push(c); tam += t;
  }
  if (atual.length) blocos.push(atual);
  const versao = Date.now().toString(36), anterior = CLI.info?.versao;
  for (let i = 0; i < blocos.length; i++) {
    ocupado(true, `Enviando o cadastro de clientes… bloco ${i + 1} de ${blocos.length}`);
    await setDoc(doc(db, 'clientesCargas', versao, 'blocos', String(i).padStart(3, '0')), { i, dados: JSON.stringify(blocos[i]) });
  }
  CLI.lista = lista; CLI.versao = versao;   // quem carregou já tem os dados e não baixa de novo
  await setDoc(doc(db, 'clientes', 'atual'), {
    versao, nBlocos: blocos.length, total: lista.length,
    arquivos: lidos.map(l => l.nome), cortado: lidos.some(l => l.cortado),
    por: SESSAO.perfil.nome, porUid: SESSAO.perfil.uid, em: serverTimestamp(),
  });
  if (anterior && anterior !== versao) {
    getDocs(collection(db, 'clientesCargas', anterior, 'blocos'))
      .then(s => Promise.all(s.docs.map(d => deleteDoc(d.ref)))).catch(e => console.warn('limpeza clientes', e));
  }
  return lista.length;
}

function ouvirClientes() {
  CLI.unsub?.();
  CLI.unsub = onSnapshot(doc(db, 'clientes', 'atual'), snap => {
    CLI.info = snap.exists() ? snap.data() : null;
    if (!CLI.info) { CLI.lista = []; CLI.versao = ''; }
    if (tabAtual === 'clientes' && !$('#app').hidden) baixarClientes();
  }, err => { console.error(err); if (tabAtual === 'clientes') toast('Sem acesso ao cadastro de clientes: ' + authMsg(err), true); });
}

// Baixa os blocos da versão atual (só quando a aba é aberta).
async function baixarClientes() {
  const v = CLI.info?.versao;
  if (!v || v === CLI.versao) return renderClientes();
  if (CLI.baixando) return;
  CLI.baixando = true; renderClientes();
  try {
    const snap = await getDocs(collection(db, 'clientesCargas', v, 'blocos'));
    const blocos = snap.docs.map(d => d.data()).sort((a, b) => a.i - b.i);
    CLI.lista = blocos.flatMap(b => JSON.parse(b.dados));
    CLI.versao = v;
  } catch (e) { console.error(e); toast('Erro ao baixar o cadastro de clientes: ' + authMsg(e), true); }
  finally { CLI.baixando = false; }
  if (tabAtual === 'clientes') renderClientes();
}

// ---------- tela ----------
const textoBuscaCliente = c => norm([c.c, c.n, c.d, soDigitos(c.d), c.ie, c.v, ...c.e, ...c.m, ...c.end.flat(), c.f.map(nomeMarca).join(' ')].join(' '));
function clientesFiltrados() {
  const b = norm(CLI.busca);
  const termos = b ? b.split(/\s+/) : [];
  return CLI.lista.filter(c =>
    (!CLI.uf || c.end.some(e => e[4] === CLI.uf)) &&
    (!CLI.vend || c.v === CLI.vend) &&
    (CLI.so !== 'part' || c.m.length || c.f.length) &&
    (CLI.so !== 'prosp' || c.p) &&
    CLI.marcas.every(k => c.f.includes(k)) &&
    (!termos.length || (t => termos.every(x => t.includes(x)))(c._t ||= textoBuscaCliente(c))));
}

const telLink = f => f ? `<span class="cli-fone">${icone('phone')}${esc(f)}</span>` : '';
function cartaoCliente(c) {
  const marcas = c.f.map(k => `<span class="an-mat" style="--c:${TOM_MARCA[MARCAS_CLIENTE[k]?.[1]] || 'var(--st-ok)'}" title="Coluna ${esc(k)} = SIM">${esc(nomeMarca(k))}</span>`).join(' ');
  const ends = c.end.map(([desc, rua, bairro, cid, uf, cep, fone]) => `<li>${icone('map-pin')}<div>
      ${desc && c.end.length > 1 ? `<b>${esc(desc)}</b> · ` : ''}${esc([rua, bairro, [cid, uf].filter(Boolean).join('/'), cep && 'CEP ' + cep].filter(Boolean).join(' · '))}
      ${telLink(fone)}</div></li>`).join('');
  return `<article class="cli-card ${c.m.length ? 'tem-msg' : ''}">
    <div class="cli-topo"><span class="cli-cod">${esc(c.c)}</span><b class="cli-nome">${esc(c.n)}</b>
      ${c.s && norm(c.s) !== 'ATIVO' ? `<span class="an-mat" style="--c:var(--perigo)">${esc(c.s)}</span>` : ''}
      ${c.p ? '<span class="an-mat" style="--c:var(--st-ok)" title="Na coluna MENSAGEM consta PROSPECTO">Prospecto</span>' : ''}</div>
    <div class="cli-meta">${[c.d && esc(c.d), c.ie && 'IE ' + esc(c.ie), c.v && `<span class="cli-vend" title="Vendedor">${icone('user')}${esc(c.v)}</span>`].filter(Boolean).join('<span class="cli-sep">·</span>')}</div>
    ${c.m.length ? `<div class="cli-msg">${icone('triangle-alert')}<div><b>Particularidades</b>${c.m.map(m => `<p>${esc(m)}</p>`).join('')}</div></div>` : ''}
    ${marcas ? `<div class="cli-marcas">${marcas}</div>` : ''}
    <ul class="cli-ends">${ends}</ul>
    ${c.e.length ? `<div class="cli-email">${icone('mail')}${c.e.map(esc).join(', ')}</div>` : ''}
  </article>`;
}

function renderClientes() {
  const el = $('#tab-clientes'), pode = podeAtualizar(), i = CLI.info;
  if (!el) return;
  const carregar = pode ? `<label class="btn sm" title="Selecione a planilha de cadastro de clientes do PeopleSoft. Dá para selecionar vários arquivos de uma vez.">${icone('upload')}Carregar planilha
    <input type="file" id="fileClientes" accept=".xls,.xlsx,.xlsm" multiple hidden></label>` : '';
  const em = i?.em?.toDate ? i.em.toDate() : null;
  const sub = !i ? 'Nenhum cadastro carregado ainda.'
    : `${fmt(i.total)} clientes · carregado em <b>${em ? em.toLocaleDateString('pt-BR') + ' ' + em.toTimeString().slice(0, 5) : '…'}</b> por ${esc(i.por)}${i.arquivos?.length ? ` · ${esc(i.arquivos.join(', '))}` : ''}`;
  const pronto = i && CLI.versao === i.versao;
  el.innerHTML = `<div class="an-cab">
      <div><h2>${icone('contact')}Cadastro de clientes</h2><p class="note">${sub}</p></div>
      <div class="an-acoes">${carregar}<button class="btn sm primary" id="btnExportClientes" ${pronto && CLI.lista.length ? '' : 'disabled'}>${icone('file-down')}Exportar Excel</button></div>
    </div>
    ${i?.cortado ? `<div class="cli-aviso">${icone('triangle-alert')}<div><b>A planilha veio cortada pelo PeopleSoft</b> ("consulta muito grande"): faltam clientes.
      Exporte a consulta em partes, por exemplo por estado, e carregue os arquivos juntos (selecione todos de uma vez).</div></div>` : ''}
    ${!i ? `<div class="panel"><p class="an-texto">${pode ? 'Clique em <b>Carregar planilha</b> e escolha a planilha de cadastro de clientes do PeopleSoft (Enderecos e Notas Cli.).'
      : 'Assim que o setor de Carteira carregar o cadastro de clientes, ele aparece aqui.'}</p></div>`
    : !pronto ? `<div class="panel"><p class="an-texto">${CLI.baixando ? 'Baixando o cadastro de clientes…' : 'Carregando…'}</p></div>`
    : `<div class="panel cli-painel">
        <div class="an-filtros">
          <div class="busca an-busca cli-busca">${icone('search')}<input id="cliBusca" type="search" placeholder="Buscar código, nome, CNPJ, cidade, vendedor, particularidade…" value="${esc(CLI.busca)}"></div>
          <select id="cliUf"></select><select id="cliVend"></select>
        </div>
        <div class="an-filtros" id="cliChips"></div>
        <div id="cliResultado"></div>
      </div>`}`;

  $('#fileClientes') && ($('#fileClientes').onchange = e => receberArquivos([...e.target.files]).finally(() => e.target.value = ''));
  $('#btnExportClientes').onclick = exportarClientes;
  if (!pronto) return;
  const ufs = [...new Set(CLI.lista.flatMap(c => c.end.map(e => e[4])).filter(Boolean))].sort();
  const vends = [...new Set(CLI.lista.map(c => c.v).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  $('#cliUf').innerHTML = '<option value="">Estado: todos</option>' + ufs.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
  $('#cliVend').innerHTML = '<option value="">Vendedor: todos</option>' + vends.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  $('#cliUf').value = ufs.includes(CLI.uf) ? CLI.uf : (CLI.uf = '');
  $('#cliVend').value = vends.includes(CLI.vend) ? CLI.vend : (CLI.vend = '');
  $('#cliUf').onchange = () => { CLI.uf = $('#cliUf').value; CLI.mostrar = 120; listaClientes(); };
  $('#cliVend').onchange = () => { CLI.vend = $('#cliVend').value; CLI.mostrar = 120; listaClientes(); };
  let t; $('#cliBusca').oninput = e => { clearTimeout(t); t = setTimeout(() => { CLI.busca = e.target.value; CLI.mostrar = 120; listaClientes(); }, 200); };
  listaClientes();
}

// Só a parte de baixo (chips e cartões): a busca não perde o foco enquanto a pessoa digita.
function listaClientes() {
  const lista = clientesFiltrados();
  const n = k => lista.filter(c => c.f.includes(k)).length;
  const marcasUsadas = [...new Set(CLI.lista.flatMap(c => c.f))].sort((a, b) => nomeMarca(a).localeCompare(nomeMarca(b), 'pt-BR'));
  const nPart = CLI.lista.filter(c => c.m.length || c.f.length).length, nProsp = CLI.lista.filter(c => c.p).length;
  $('#cliChips').innerHTML =
    `<button class="chip ${!CLI.so ? 'on' : ''}" data-so="">Todos</button>
     <button class="chip ${CLI.so === 'part' ? 'on' : ''}" data-so="part" title="Com mensagem na planilha ou alguma marcação">Com particularidades (${fmt(nPart)})</button>
     <button class="chip ${CLI.so === 'prosp' ? 'on' : ''}" data-so="prosp">Prospecto (${fmt(nProsp)})</button>
     <span class="cli-sep-chips"></span>` +
    marcasUsadas.map(k => `<button class="chip ${CLI.marcas.includes(k) ? 'on' : ''}" data-marca="${esc(k)}" title="Coluna ${esc(k)} = SIM. Dá para marcar mais de uma.">${esc(nomeMarca(k))} <small>${fmt(n(k))}</small></button>`).join('') +
    (CLI.busca || CLI.uf || CLI.vend || CLI.so || CLI.marcas.length ? `<button class="btn sm" id="cliLimpar">${icone('filter-x')}Limpar filtros</button>` : '');
  const vis = lista.slice(0, CLI.mostrar);
  $('#cliResultado').innerHTML = `<div class="note" style="margin:0 0 10px">${fmt(lista.length)} de ${fmt(CLI.lista.length)} clientes${lista.length > vis.length ? ` · mostrando ${fmt(vis.length)}` : ''}</div>
    ${lista.length ? `<div class="cli-grade">${vis.map(cartaoCliente).join('')}</div>` : '<p class="an-texto">Nenhum cliente com esses filtros.</p>'}
    ${lista.length > vis.length ? `<div class="cli-mais"><button class="btn" id="cliMais">Mostrar mais ${fmt(Math.min(120, lista.length - vis.length))}</button></div>` : ''}`;
  document.querySelectorAll('#cliChips [data-so]').forEach(b => b.onclick = () => { CLI.so = b.dataset.so; CLI.mostrar = 120; listaClientes(); });
  document.querySelectorAll('#cliChips [data-marca]').forEach(b => b.onclick = () => {
    const k = b.dataset.marca;
    CLI.marcas = CLI.marcas.includes(k) ? CLI.marcas.filter(x => x !== k) : [...CLI.marcas, k];
    CLI.mostrar = 120; listaClientes();
  });
  $('#cliLimpar') && ($('#cliLimpar').onclick = () => {
    Object.assign(CLI, { busca: '', uf: '', vend: '', so: '', marcas: [], mostrar: 120 });
    $('#cliBusca').value = ''; $('#cliUf').value = ''; $('#cliVend').value = ''; listaClientes();
  });
  $('#cliMais') && ($('#cliMais').onclick = () => { CLI.mostrar += 120; listaClientes(); });
}

// ---------- exportação ----------
function textoFiltrosClientes() {
  const f = [];
  if (CLI.busca) f.push(`busca "${CLI.busca}"`);
  if (CLI.uf) f.push(`estado ${CLI.uf}`);
  if (CLI.vend) f.push(`vendedor ${CLI.vend}`);
  if (CLI.so === 'part') f.push('com particularidades');
  if (CLI.so === 'prosp') f.push('prospecto');
  if (CLI.marcas.length) f.push(CLI.marcas.map(nomeMarca).join(' + '));
  return f.join(' · ') || 'nenhum';
}
async function exportarClientes() {
  if (!CLI.lista.length) return toast('Nenhum cadastro de clientes carregado', true);
  const lista = clientesFiltrados();
  if (!lista.length) return toast('Nenhum cliente com os filtros atuais', true);
  const cab = ['Cliente', 'Nome', 'Particularidades', 'Marcações', 'Prospecto', 'Status', 'Vendedor', 'Documento', 'IE',
    'Endereço', 'Cidade', 'UF', 'CEP', 'Telefone', 'Outros endereços', 'E-mail'];
  const linhas = lista.map(c => {
    const [desc, rua, bairro, cid, uf, cep, fone] = c.end[0] || [];
    const outros = c.end.slice(1).map(e => [e[0], e[1], e[2], [e[3], e[4]].filter(Boolean).join('/'), e[5], e[6]].filter(Boolean).join(' · ')).join(' | ');
    return [c.c, c.n, c.m.join(' / '), c.f.map(nomeMarca).join(', '), c.p ? 'Sim' : '', c.s, c.v, c.d, c.ie,
      [desc && c.end.length > 1 ? desc : '', rua, bairro].filter(Boolean).join(' · '), cid || '', uf || '', cep || '', fone || '', outros, c.e.join(', ')];
  });
  const topo = [['Cadastro de clientes'], [`Filtros: ${textoFiltrosClientes()}`], [`${fmt(lista.length)} de ${fmt(CLI.lista.length)} clientes`], []];
  const ws = XLSX.utils.aoa_to_sheet([...topo, cab, ...linhas]);
  ws['!cols'] = [13, 38, 60, 30, 9, 8, 26, 26, 15, 46, 20, 5, 10, 16, 50, 34].map(wch => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: topo.length, c: 0 }, e: { r: topo.length + linhas.length, c: cab.length - 1 } }) };
  formatarTabela(ws, { cab: topo.length });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Clientes');
  await gravarExcel(wb, `clientes_${diaISO(new Date())}.xlsx`);
  toast(`Exportados ${fmt(lista.length)} clientes`);
}
