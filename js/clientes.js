/* Aba Clientes: cadastro de clientes do PeopleSoft (Enderecos e Notas Cli.) com as particularidades de cada um.
 *
 * clientes/atual                      quem carregou, quando, arquivos e qual versão vale
 * clientesCargas/{versao}/blocos/{i}  clientes em JSON compactado (gzip), já agrupados e com os campos juntados
 *                                     (~47 mil clientes: 15 MB em texto, ~4 MB compactado). Cada navegador guarda uma
 *                                     cópia (IndexedDB) e só baixa de novo quando sai uma versão nova.
 *
 * clientesManuais/{codigo}           clientes cadastrados à mão no sistema (não somem quando carregam outra planilha)
 *
 * Cada linha da planilha é um endereço do cliente; aqui viram um cliente com a lista de endereços.
 * Linhas com "Inativo" em qualquer coluna são ignoradas.
 * Cliente cadastrado à mão com o mesmo código de um da planilha aparece no lugar dele.
 * Edição de um cliente da planilha também fica em clientesManuais/{codigo}, com raw.ajuste = true: guarda só o que o
 * analista mudou ou acrescentou, e isso vale por cima da planilha. O resto continua vindo das cargas novas.
 * Os blocos só são baixados quando alguém abre a aba.
 */
"use strict";

const CLI = {
  lista: [], info: null, versao: '', baixando: false, unsub: null,
  manuais: [], ajustes: new Map(), manuaisVersao: 0, unsubManuais: null, _todos: null, _todosChave: '',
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
  const mapa = new Map(); let linhas = 0, inativos = 0, cortado = false, achou = false;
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
      if (r.some(x => typeof x === 'string' && x.length < 12 && /^\s*inativo\s*$/i.test(x))) { inativos++; continue; }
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
      const rua = [v(r, C.rua).replace(/[\s,;-]+$/, ''), vazioPS(v(r, C.num))].filter(Boolean).join(', ');
      const end = [v(r, C.desc), rua, v(r, C.bairro), v(r, C.cidade), v(r, C.uf).toUpperCase(), formatarCep(v(r, C.cep)), formatarFone(v(r, C.pref), v(r, C.tel))];
      if (!c.end.some(x => x.join('|') === end.join('|'))) c.end.push(end);
    }
  }
  if (!achou) return null;
  return { clientes: [...mapa.values()], linhas, inativos, cortado };
}

// Ordem alfabética sem o CNPJ/CPF que alguns nomes trazem na frente (ex.: "11.838.830 ZULEICA…")
const chaveNome = n => String(n || '').replace(/^[\d.\-/\s]+/, '');
const ordemCliente = (a, b) => chaveNome(a.n).localeCompare(chaveNome(b.n), 'pt-BR');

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
  return [...mapa.values()].sort(ordemCliente);
}

// ---------- nuvem ----------
async function salvarClientes(lidos) {
  const lista = juntarClientes(lidos);
  if (!lista.length) throw new Error('A planilha de clientes não tem nenhum cliente.');
  ocupado(true, 'Compactando o cadastro de clientes…');
  const gz = await compactar(JSON.stringify(lista));
  const blocos = [];
  for (let i = 0; i < gz.length; i += BLOCO_GZ) blocos.push(gz.subarray(i, i + BLOCO_GZ));
  const versao = Date.now().toString(36), anterior = CLI.info?.versao;
  for (let i = 0; i < blocos.length; i++) {
    ocupado(true, `Enviando o cadastro de clientes… bloco ${i + 1} de ${blocos.length}`);
    await setDoc(doc(db, 'clientesCargas', versao, 'blocos', String(i).padStart(3, '0')), { i, gz: Bytes.fromUint8Array(blocos[i]) });
  }
  guardarCache({ versao, gz }).catch(() => {});
  CLI.lista = lista; CLI.versao = versao;   // quem carregou já tem os dados e não baixa de novo
  await setDoc(doc(db, 'clientes', 'atual'), {
    versao, nBlocos: blocos.length, total: lista.length, formato: 'gzip',
    inativos: lidos.reduce((s, l) => s + l.inativos, 0),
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
  CLI.unsubManuais?.();
  CLI.unsubManuais = onSnapshot(collection(db, 'clientesManuais'), snap => {
    const regs = snap.docs.map(d => ({ cod: d.id, ...d.data() }));
    CLI.manuais = regs.filter(r => !r.raw?.ajuste).map(r => clienteManual(r.cod, r));
    CLI.ajustes = new Map(regs.filter(r => r.raw?.ajuste).map(r => [r.cod, r]));
    CLI.manuaisVersao++;
    if (tabAtual === 'clientes' && !$('#app').hidden && !CLI.baixando) renderClientes();
  }, err => console.error(err));
}

// Todos os clientes da tela: os da planilha mais os cadastrados à mão (o manual vale no lugar do da planilha).
function todosClientes() {
  const chave = `${CLI.versao}|${CLI.lista.length}|${CLI.manuaisVersao}`;
  if (CLI._todos && CLI._todosChave === chave) return CLI._todos;
  const daPlanilha = new Set(CLI.lista.map(c => c.c));
  const man = new Map(CLI.manuais.map(c => [c.c, c]));
  for (const c of CLI.manuais) c.naPlanilha = daPlanilha.has(c.c);
  const aj = CLI.ajustes;
  CLI._todos = CLI.lista.filter(c => !man.has(c.c)).map(c => aj.has(c.c) ? aplicarAjuste(c, aj.get(c.c)) : c)
    .concat(CLI.manuais).sort(ordemCliente);
  CLI._todosChave = chave;
  return CLI._todos;
}

// Baixa os blocos da versão atual (só quando a aba é aberta).
async function baixarClientes() {
  const v = CLI.info?.versao;
  if (!v || v === CLI.versao) return renderClientes();
  if (CLI.baixando) return;
  CLI.baixando = true; renderClientes();
  try {
    const cache = await lerCache().catch(() => null);
    if (cache?.versao === v) {
      CLI.lista = JSON.parse(await descompactar(cache.gz));
    } else {
      const snap = await getDocs(collection(db, 'clientesCargas', v, 'blocos'));
      const blocos = snap.docs.map(d => d.data()).sort((a, b) => a.i - b.i);
      if (blocos[0]?.gz) {
        const partes = blocos.map(b => b.gz.toUint8Array());
        const gz = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
        let pos = 0; for (const p of partes) { gz.set(p, pos); pos += p.length; }
        CLI.lista = JSON.parse(await descompactar(gz));
        guardarCache({ versao: v, gz }).catch(() => {});
      } else CLI.lista = blocos.flatMap(b => JSON.parse(b.dados));   // formato antigo, sem compactar
    }
    CLI.versao = v;
  } catch (e) { console.error(e); toast('Erro ao baixar o cadastro de clientes: ' + authMsg(e), true); }
  finally { CLI.baixando = false; }
  if (tabAtual === 'clientes') renderClientes();
}

// ---------- compactação e cópia local ----------
const BLOCO_GZ = 700000;   // bytes por documento (o Firestore aceita até ~1 MB; fica folga)
const fluxo = (dados, t) => new Response(new Blob([dados]).stream().pipeThrough(t));
const compactar = async texto => new Uint8Array(await fluxo(texto, new CompressionStream('gzip')).arrayBuffer());
const descompactar = gz => fluxo(gz, new DecompressionStream('gzip')).text();
// IndexedDB "carteira-cache", guarda só a última versão do cadastro de clientes
function bancoCache() {
  return new Promise((ok, erro) => {
    const r = indexedDB.open('carteira-cache', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('dados');
    r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
  });
}
async function lerCache() {
  const b = await bancoCache();
  return new Promise((ok, erro) => { const q = b.transaction('dados').objectStore('dados').get('clientes'); q.onsuccess = () => ok(q.result); q.onerror = () => erro(q.error); });
}
async function guardarCache(x) {
  const b = await bancoCache();
  return new Promise((ok, erro) => { const t = b.transaction('dados', 'readwrite'); t.objectStore('dados').put(x, 'clientes'); t.oncomplete = ok; t.onerror = () => erro(t.error); });
}

// ---------- tela ----------
const textoBuscaCliente = c => norm([c.c, c.n, c.d, soDigitos(c.d), c.ie, c.v, ...c.e, ...c.m, c.nota || '', ...c.end.flat(), c.f.map(nomeMarca).join(' ')].join(' '));
function clientesFiltrados() {
  const b = norm(CLI.busca);
  const termos = b ? b.split(/\s+/) : [];
  return todosClientes().filter(c =>
    (!CLI.uf || c.end.some(e => e[4] === CLI.uf)) &&
    (!CLI.vend || c.v === CLI.vend) &&
    (CLI.so !== 'part' || c.m.length || c.f.length) &&
    (CLI.so !== 'prosp' || c.p) &&
    (CLI.so !== 'manual' || c.manual) &&
    (CLI.so !== 'editado' || c.editado) &&
    CLI.marcas.every(k => c.f.includes(k)) &&
    (!termos.length || (t => termos.every(x => t.includes(x)))(c._t ||= textoBuscaCliente(c))));
}

const telLink = f => f ? `<span class="cli-fone">${icone('phone')}${esc(f)}</span>` : '';
function cartaoCliente(c) {
  const marcas = c.f.map(k => `<span class="an-mat" style="--c:${TOM_MARCA[MARCAS_CLIENTE[k]?.[1]] || 'var(--st-ok)'}" title="Coluna ${esc(k)} = SIM">${esc(nomeMarca(k))}</span>`).join(' ');
  const ends = c.end.map(([desc, rua, bairro, cid, uf, cep, fone]) => {
    const txt = [rua, bairro, [cid, uf].filter(Boolean).join('/'), cep && 'CEP ' + cep].filter(Boolean).join(' · ');
    return `<li>${icone(txt ? 'map-pin' : 'phone')}<div>
      ${desc && c.end.length > 1 ? `<b>${esc(desc)}</b>${txt ? ' · ' : ''}` : ''}${esc(txt)}
      ${telLink(fone)}</div></li>`;
  }).join('');
  const pode = podeAtualizar();
  const acoes = !pode ? '' : c.manual
    ? `<button class="btn-ico" data-cli-editar="${esc(c.c)}" title="Editar">${icone('pencil')}</button><button class="btn-ico perigo" data-cli-excluir="${esc(c.c)}" title="Excluir este cadastro manual">${icone('trash-2')}</button>`
    : `<button class="btn-ico" data-cli-editar="${esc(c.c)}" title="Editar: corrigir ou acrescentar informações que não estão na planilha">${icone('pencil')}</button>`
      + (c.editado ? `<button class="btn-ico perigo" data-cli-desfazer="${esc(c.c)}" title="Desfazer as edições (volta a valer só a planilha)">${icone('undo-2')}</button>` : '');
  return `<article class="cli-card ${c.m.length || c.nota ? 'tem-msg' : ''}">
    <div class="cli-topo"><span class="cli-cod">${esc(c.c)}</span><b class="cli-nome">${esc(c.n)}</b>
      ${c.s && norm(c.s) !== 'ATIVO' ? `<span class="an-mat" style="--c:var(--perigo)">${esc(c.s)}</span>` : ''}
      ${c.p ? '<span class="an-mat" style="--c:var(--st-ok)" title="Na coluna MENSAGEM consta PROSPECTO">Prospecto</span>' : ''}
      ${c.manual ? `<span class="an-mat" style="--c:var(--st-pal)" title="${esc(textoManual(c))}">Cadastro manual</span>` : ''}
      ${c.editado ? `<span class="an-mat" style="--c:var(--fonte-bi)" title="${esc(textoEdicao(c))}">Editado</span>` : ''}
      ${acoes ? `<span class="cli-acoes">${acoes}</span>` : ''}</div>
    <div class="cli-meta">${[c.d && esc(c.d), c.ie && 'IE ' + esc(c.ie), c.v && `<span class="cli-vend" title="Vendedor">${icone('user')}${esc(c.v)}</span>`].filter(Boolean).join('<span class="cli-sep">·</span>')}</div>
    ${c.m.length || c.nota ? `<div class="cli-msg">${icone('triangle-alert')}<div><b>Particularidades</b>${c.m.map(m => `<p>${esc(m)}</p>`).join('')}${c.nota
      ? `<p class="cli-nota"><small title="${esc(textoEdicao(c))}">Observação do analista${c.editado?.por ? ' · ' + esc(c.editado.por) : ''}</small>${esc(c.nota)}</p>` : ''}</div></div>` : ''}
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
  const pronto = !i || CLI.versao === i.versao;
  const todos = pronto ? todosClientes() : [];
  const nMan = CLI.manuais.length;
  const novo = pode ? `<button class="btn sm" id="btnNovoCliente" title="Cadastrar um cliente à mão">${icone('user-plus')}Novo cliente</button>` : '';
  el.innerHTML = `<div class="an-cab">
      <div><h2>${icone('contact')}Cadastro de clientes</h2><p class="note">${sub}${nMan ? ` · ${fmt(nMan)} ${nMan === 1 ? 'cadastrado' : 'cadastrados'} à mão` : ''}</p></div>
      <div class="an-acoes">${novo}${carregar}<button class="btn sm primary" id="btnExportClientes" ${todos.length ? '' : 'disabled'}>${icone('file-down')}Exportar Excel</button></div>
    </div>
    ${i?.cortado ? `<div class="cli-aviso">${icone('triangle-alert')}<div><b>A planilha veio cortada pelo PeopleSoft</b> ("consulta muito grande"): faltam clientes.
      Exporte a consulta em partes, por exemplo por estado, e carregue os arquivos juntos (selecione todos de uma vez).</div></div>` : ''}
    ${!pronto ? `<div class="panel"><p class="an-texto">${CLI.baixando ? 'Baixando o cadastro de clientes…' : 'Carregando…'}</p></div>`
    : !todos.length ? `<div class="panel"><p class="an-texto">${pode ? 'Clique em <b>Carregar planilha</b> e escolha a planilha de cadastro de clientes do PeopleSoft (Enderecos e Notas Cli.), ou em <b>Novo cliente</b> para cadastrar à mão.'
      : 'Assim que o setor de Carteira carregar o cadastro de clientes, ele aparece aqui.'}</p></div>`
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
  $('#btnNovoCliente') && ($('#btnNovoCliente').onclick = () => abrirFormCliente());
  if (!pronto || !todos.length) return;
  const ufs = [...new Set(todos.flatMap(c => c.end.map(e => e[4])).filter(Boolean))].sort();
  const vends = vendedoresClientes();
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
  const todos = todosClientes();
  const marcasUsadas = [...new Set(todos.flatMap(c => c.f))].sort((a, b) => nomeMarca(a).localeCompare(nomeMarca(b), 'pt-BR'));
  const nPart = todos.filter(c => c.m.length || c.f.length).length, nProsp = todos.filter(c => c.p).length, nMan = todos.filter(c => c.manual).length, nEd = todos.filter(c => c.editado).length;
  $('#cliChips').innerHTML =
    `<button class="chip ${!CLI.so ? 'on' : ''}" data-so="">Todos</button>
     <button class="chip ${CLI.so === 'part' ? 'on' : ''}" data-so="part" title="Com mensagem na planilha ou alguma marcação">Com particularidades (${fmt(nPart)})</button>
     <button class="chip ${CLI.so === 'prosp' ? 'on' : ''}" data-so="prosp">Prospecto (${fmt(nProsp)})</button>
     ${nMan ? `<button class="chip ${CLI.so === 'manual' ? 'on' : ''}" data-so="manual">Cadastro manual (${fmt(nMan)})</button>` : ''}
     ${nEd ? `<button class="chip ${CLI.so === 'editado' ? 'on' : ''}" data-so="editado" title="Clientes da planilha com informações corrigidas ou acrescentadas no sistema">Editados (${fmt(nEd)})</button>` : ''}
     <span class="cli-sep-chips"></span>` +
    marcasUsadas.map(k => `<button class="chip ${CLI.marcas.includes(k) ? 'on' : ''}" data-marca="${esc(k)}" title="Coluna ${esc(k)} = SIM. Dá para marcar mais de uma.">${esc(nomeMarca(k))} <small>${fmt(n(k))}</small></button>`).join('') +
    (CLI.busca || CLI.uf || CLI.vend || CLI.so || CLI.marcas.length ? `<button class="btn sm" id="cliLimpar">${icone('filter-x')}Limpar filtros</button>` : '');
  const vis = lista.slice(0, CLI.mostrar);
  $('#cliResultado').innerHTML = `<div class="note" style="margin:0 0 10px">${fmt(lista.length)} de ${fmt(todos.length)} clientes${lista.length > vis.length ? ` · mostrando ${fmt(vis.length)}` : ''}</div>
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
  document.querySelectorAll('#cliResultado [data-cli-editar]').forEach(b => b.onclick = () => abrirFormCliente(b.dataset.cliEditar));
  document.querySelectorAll('#cliResultado [data-cli-excluir]').forEach(b => b.onclick = () => excluirClienteManual(b.dataset.cliExcluir));
  document.querySelectorAll('#cliResultado [data-cli-desfazer]').forEach(b => b.onclick = () => desfazerEdicao(b.dataset.cliDesfazer));
}

// ---------- exportação ----------
function textoFiltrosClientes() {
  const f = [];
  if (CLI.busca) f.push(`busca "${CLI.busca}"`);
  if (CLI.uf) f.push(`estado ${CLI.uf}`);
  if (CLI.vend) f.push(`vendedor ${CLI.vend}`);
  if (CLI.so === 'part') f.push('com particularidades');
  if (CLI.so === 'prosp') f.push('prospecto');
  if (CLI.so === 'manual') f.push('cadastro manual');
  if (CLI.so === 'editado') f.push('editados');
  if (CLI.marcas.length) f.push(CLI.marcas.map(nomeMarca).join(' + '));
  return f.join(' · ') || 'nenhum';
}
async function exportarClientes() {
  if (!todosClientes().length) return toast('Nenhum cliente cadastrado', true);
  const lista = clientesFiltrados();
  if (!lista.length) return toast('Nenhum cliente com os filtros atuais', true);
  const cab = ['Cliente', 'Nome', 'Particularidades', 'Marcações', 'Prospecto', 'Status', 'Vendedor', 'Documento', 'IE',
    'Endereço', 'Cidade', 'UF', 'CEP', 'Telefone', 'Outros endereços', 'E-mail', 'Origem'];
  const linhas = lista.map(c => {
    // endereço principal: o primeiro com rua ou cidade (o telefone acrescentado pelo analista vai para "Outros")
    const iPri = Math.max(0, c.end.findIndex(e => e[1] || e[3]));
    const [desc, rua, bairro, cid, uf, cep, fone] = c.end[iPri] || [];
    const outros = c.end.filter((_, i) => i !== iPri).map(e => [e[0], e[1], e[2], [e[3], e[4]].filter(Boolean).join('/'), e[5], e[6]].filter(Boolean).join(' · ')).join(' | ');
    return [c.c, c.n, [...c.m, c.nota && 'Analista: ' + c.nota].filter(Boolean).join(' / '), c.f.map(nomeMarca).join(', '), c.p ? 'Sim' : '', c.s, c.v, c.d, c.ie,
      [desc && c.end.length > 1 ? desc : '', rua, bairro].filter(Boolean).join(' · '), cid || '', uf || '', cep || '', fone || '', outros, c.e.join(', '),
      c.manual ? 'Cadastro manual' : c.editado ? 'Planilha + edição' : 'Planilha'];
  });
  const topo = [['Cadastro de clientes'], [`Filtros: ${textoFiltrosClientes()}`], [`${fmt(lista.length)} de ${fmt(todosClientes().length)} clientes`], []];
  const ws = XLSX.utils.aoa_to_sheet([...topo, cab, ...linhas]);
  ws['!cols'] = [13, 38, 60, 30, 9, 8, 26, 26, 15, 46, 20, 5, 10, 16, 50, 34, 16].map(wch => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: topo.length, c: 0 }, e: { r: topo.length + linhas.length, c: cab.length - 1 } }) };
  formatarTabela(ws, { cab: topo.length });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Clientes');
  await gravarExcel(wb, `clientes_${diaISO(new Date())}.xlsx`);
  toast(`Exportados ${fmt(lista.length)} clientes`);
}

// ---------- cadastro manual ----------
const UFS_BR = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];
const CAMPOS_MANUAL = ['nome', 'status', 'vendedor', 'docTipo', 'doc', 'ie', 'rua', 'num', 'bairro', 'cidade', 'uf', 'cep', 'ddd', 'tel', 'email', 'msg', 'marcas', 'prospecto'];
const vendedoresClientes = () => [...new Set(todosClientes().map(c => c.v).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
function textoManual(c) {
  const em = c.manual?.em?.toDate ? c.manual.em.toDate() : null;
  return `Cadastrado à mão${c.manual?.por ? ' por ' + c.manual.por : ''}${em ? ' em ' + em.toLocaleDateString('pt-BR') : ''}${c.naPlanilha ? '. Este código também está na planilha: vale o cadastro manual.' : ''}`;
}

// Documento do Firestore -> cliente no mesmo formato dos que vêm da planilha.
function clienteManual(cod, x) {
  const r = x.raw || {};
  const rua = [limpo(r.rua), limpo(r.num)].filter(Boolean).join(', ');
  return {
    c: cod, n: limpo(r.nome), s: limpo(r.status) || 'Ativo', v: limpo(r.vendedor),
    d: r.doc ? formatarDoc(r.docTipo || 'CNJ', r.doc) : '', ie: limpo(r.ie),
    e: String(r.email || '').split(/[;,\s]+/).filter(e => e.includes('@')),
    m: String(r.msg || '').trim() ? [String(r.msg).replace(/\r/g, '').split('\n').map(limpo).filter(Boolean).join('\n')] : [],
    p: !!r.prospecto, f: Array.isArray(r.marcas) ? r.marcas : [],
    end: [['', rua, limpo(r.bairro), limpo(r.cidade), limpo(r.uf).toUpperCase(), formatarCep(r.cep), formatarFone(r.ddd, r.tel)]],
    manual: { por: x.por || '', em: x.em || null }, raw: r,
  };
}

function abrirFormCliente(cod) {
  if (!podeAtualizar()) return;
  const atual = cod ? CLI.manuais.find(c => c.c === cod) : null;
  if (cod && !atual) { const p = CLI.lista.find(c => c.c === cod); if (p) return abrirFormEdicao(p); }
  const r = atual?.raw || { status: 'Ativo', docTipo: 'CNJ', marcas: [] };
  const v = k => esc(r[k] ?? '');
  const campo = (rotulo, nome, extra = '', cls = '') => `<div class="${cls}"><label for="cf_${nome}">${rotulo}</label><input id="cf_${nome}" name="${nome}" value="${v(nome)}" ${extra}></div>`;
  const marcas = Object.keys(MARCAS_CLIENTE).map(k => `<label class="cli-chk"><input type="checkbox" name="marca" value="${k}" ${r.marcas?.includes(k) ? 'checked' : ''}> ${esc(nomeMarca(k))}</label>`).join('');
  abrirModal(`${cabecalho(atual ? 'pencil' : 'user-plus', atual ? 'Editar cliente' : 'Novo cliente')}
  <form class="bd cli-form" id="cliForm" autocomplete="off">
    <div class="cli-form-grade">
      <div class="c2"><label for="cf_cod">Código do cliente *</label><input id="cf_cod" name="cod" required maxlength="20" placeholder="ex.: BRC0012345" value="${esc(cod || '')}" ${atual ? 'disabled' : ''}></div>
      ${campo('Nome / razão social *', 'nome', 'required maxlength="150"', 'c4')}
      <div class="c2"><label for="cf_status">Status</label><select id="cf_status" name="status">${['Ativo', 'Inativo'].map(x => `<option ${r.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      <div class="c2"><label for="cf_docTipo">Documento</label><select id="cf_docTipo" name="docTipo"><option value="CNJ" ${r.docTipo !== 'CPF' ? 'selected' : ''}>CNPJ</option><option value="CPF" ${r.docTipo === 'CPF' ? 'selected' : ''}>CPF</option></select></div>
      ${campo('Número', 'doc', 'maxlength="20" inputmode="numeric"', 'c2')}
      ${campo('Inscrição estadual', 'ie', 'maxlength="20"', 'c2')}
      ${campo('Vendedor', 'vendedor', 'maxlength="80" list="cf_vends"', 'c4')}
      ${campo('Endereço (rua)', 'rua', 'maxlength="120"', 'c4')}
      ${campo('Número', 'num', 'maxlength="20"', 'c1')}
      ${campo('Bairro', 'bairro', 'maxlength="80"', 'c3')}
      ${campo('Cidade', 'cidade', 'maxlength="80"', 'c3')}
      <div class="c1"><label for="cf_uf">UF</label><select id="cf_uf" name="uf"><option value=""></option>${UFS_BR.map(u => `<option ${r.uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      ${campo('CEP', 'cep', 'maxlength="9" inputmode="numeric"', 'c2')}
      ${campo('DDD', 'ddd', 'maxlength="3" inputmode="numeric"', 'c1')}
      ${campo('Telefone', 'tel', 'maxlength="20" inputmode="tel"', 'c2')}
      ${campo('E-mail', 'email', 'maxlength="200" placeholder="separe vários com vírgula"', 'c4')}
      <div class="c6"><label for="cf_msg">Particularidades</label><textarea id="cf_msg" name="msg" rows="4" maxlength="2000" placeholder="Horário de recebimento, agendamento, redespacho, lotes, laudo…">${v('msg')}</textarea></div>
      <div class="c6"><label>Etiquetas</label><div class="cli-chks">${marcas}<label class="cli-chk"><input type="checkbox" name="prospecto" ${r.prospecto ? 'checked' : ''}> Prospecto</label></div></div>
    </div>
    <datalist id="cf_vends">${vendedoresClientes().map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <div class="alertas-acoes"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">${icone('save')}Salvar</button></div>
  </form>`);
  (atual ? $('#cf_nome') : $('#cf_cod')).focus();
  $('#cliForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target.elements;
    const codigo = atual ? cod : String(f.cod.value).toUpperCase().replace(/\s+/g, '');
    if (!/^[A-Z0-9]{3,20}$/.test(codigo)) return toast('Código inválido: use só letras e números, ex.: BRC0012345.', true);
    if (!atual && CLI.manuais.some(c => c.c === codigo)) return toast(`O cliente ${codigo} já foi cadastrado à mão. Use o lápis no cartão dele para editar.`, true);
    if (!atual && CLI.lista.some(c => c.c === codigo)) return toast(`O cliente ${codigo} já está no cadastro da planilha.`, true);
    const raw = {};
    for (const k of CAMPOS_MANUAL) if (f[k] && k !== 'marcas' && k !== 'prospecto') raw[k] = String(f[k].value).trim();
    raw.marcas = [...e.target.querySelectorAll('input[name=marca]:checked')].map(x => x.value);
    raw.prospecto = f.prospecto.checked;
    if (!raw.nome) return toast('Preencha o nome do cliente.', true);
    const d = soDigitos(raw.doc);
    if (d && !((raw.docTipo === 'CPF' && d.length === 11) || (raw.docTipo === 'CNJ' && d.length === 14)))
      return toast(raw.docTipo === 'CPF' ? 'CPF precisa ter 11 números.' : 'CNPJ precisa ter 14 números.', true);
    try {
      await setDoc(doc(db, 'clientesManuais', codigo), { raw, por: SESSAO.perfil.nome, porUid: SESSAO.perfil.uid, em: serverTimestamp() });
      fecharModal();
      toast(atual ? `Cliente ${codigo} atualizado` : `Cliente ${codigo} cadastrado para todos os usuários`);
      CLI.busca = codigo; CLI.so = ''; CLI.marcas = []; CLI.uf = ''; CLI.vend = '';
      if (tabAtual === 'clientes') renderClientes();
    } catch (err) { toast('Não foi possível salvar: ' + authMsg(err), true); }
  });
}

async function excluirClienteManual(cod) {
  if (!podeAtualizar()) return;
  const c = CLI.manuais.find(x => x.c === cod);
  if (!c || !confirm(`Excluir o cadastro manual de ${cod} (${c.n})?${c.naPlanilha ? '\n\nO cliente continua aparecendo com os dados da planilha.' : ''}`)) return;
  try { await deleteDoc(doc(db, 'clientesManuais', cod)); toast(`Cadastro manual de ${cod} excluído`); }
  catch (e) { toast('Não foi possível excluir: ' + authMsg(e), true); }
}

// ---------- edição de cliente da planilha ----------
const textoMsg = t => String(t || '').replace(/\r/g, '').split('\n').map(limpo).filter(Boolean).join('\n');
const emailsDe = t => String(t || '').split(/[;,\s]+/).filter(e => e.includes('@'));
function textoEdicao(c) {
  const em = c.editado?.em?.toDate ? c.editado.em.toDate() : null;
  return `Editado no sistema${c.editado?.por ? ' por ' + c.editado.por : ''}${em ? ' em ' + em.toLocaleDateString('pt-BR') : ''}. O resto vem da planilha.`;
}
// "CNPJ 12.345.678/0001-95" -> ['CNJ', '12345678000195']
function separarDoc(d) {
  const t = norm(d);
  return [t.startsWith('CPF') ? 'CPF' : 'CNJ', soDigitos(d)];
}
const docFormatado = (tipo, num) => soDigitos(num) ? formatarDoc(tipo, num) : '';

// Cliente da planilha + o que o analista mudou ou acrescentou.
function aplicarAjuste(p, rec) {
  const r = rec.raw || {};
  const c = { ...p, e: [...p.e], m: [...p.m], f: [...p.f], end: p.end.map(x => [...x]), _t: undefined, editado: { por: rec.por || '', em: rec.em || null } };
  if ('nome' in r) c.n = limpo(r.nome);
  if ('status' in r) c.s = limpo(r.status);
  if ('vendedor' in r) c.v = limpo(r.vendedor);
  if ('doc' in r) c.d = docFormatado(r.docTipo || 'CNJ', r.doc);
  if ('ie' in r) c.ie = limpo(r.ie);
  if (Array.isArray(r.marcas)) c.f = r.marcas;
  if ('prospecto' in r) c.p = !!r.prospecto;
  for (const e of emailsDe(r.email)) if (!c.e.includes(e)) c.e.push(e);
  if (textoMsg(r.msg)) c.nota = textoMsg(r.msg);
  const temEnd = ['rua', 'num', 'bairro', 'cidade', 'uf', 'cep'].some(k => limpo(r[k]));
  const fone = formatarFone(r.ddd, r.tel);
  if (temEnd || fone) {
    const rua = [limpo(r.rua), limpo(r.num)].filter(Boolean).join(', ');
    c.end.unshift([temEnd ? 'Informado pelo analista' : 'Telefone informado pelo analista', rua, limpo(r.bairro), limpo(r.cidade), limpo(r.uf).toUpperCase(), formatarCep(r.cep), fone]);
  }
  return c;
}

function abrirFormEdicao(p) {
  const rec = CLI.ajustes.get(p.c), r = rec?.raw || {};
  const m = rec ? aplicarAjuste(p, rec) : p;          // como está hoje na tela
  const [docTipo, docNum] = separarDoc(m.d);
  const val = { nome: m.n, status: m.s || 'Ativo', vendedor: m.v, doc: docNum, ie: m.ie };
  const extra = k => esc(r[k] ?? '');
  const campo = (rotulo, nome, valor, attrs = '', cls = '') => `<div class="${cls}"><label for="cf_${nome}">${rotulo}</label><input id="cf_${nome}" name="${nome}" value="${esc(valor ?? '')}" ${attrs}></div>`;
  const marcas = Object.keys(MARCAS_CLIENTE).map(k => `<label class="cli-chk"><input type="checkbox" name="marca" value="${k}" ${m.f.includes(k) ? 'checked' : ''}> ${esc(nomeMarca(k))}</label>`).join('');
  abrirModal(`${cabecalho('pencil', `Editar cliente ${esc(p.c)}`)}
  <form class="bd cli-form" id="cliForm" autocomplete="off">
    <p class="note" style="margin:0 0 12px">Os dados vêm da planilha. O que você mudar ou acrescentar aqui fica salvo por cima dela e continua valendo quando carregarem uma planilha nova.</p>
    <div class="cli-form-grade">
      ${campo('Nome / razão social', 'nome', val.nome, 'required maxlength="150"', 'c4')}
      <div class="c2"><label for="cf_status">Status</label><select id="cf_status" name="status">${['Ativo', 'Inativo'].map(x => `<option ${val.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      <div class="c2"><label for="cf_docTipo">Documento</label><select id="cf_docTipo" name="docTipo"><option value="CNJ" ${docTipo !== 'CPF' ? 'selected' : ''}>CNPJ</option><option value="CPF" ${docTipo === 'CPF' ? 'selected' : ''}>CPF</option></select></div>
      ${campo('Número', 'doc', val.doc, 'maxlength="20" inputmode="numeric"', 'c2')}
      ${campo('Inscrição estadual', 'ie', val.ie, 'maxlength="20"', 'c2')}
      ${campo('Vendedor', 'vendedor', val.vendedor, 'maxlength="80" list="cf_vends"', 'c6')}
      <div class="c6"><label>Particularidades</label>
        ${p.m.length ? `<div class="cli-msg cli-msg-ro">${icone('file-spreadsheet')}<div><b>Da planilha</b>${p.m.map(x => `<p>${esc(x)}</p>`).join('')}</div></div>` : '<p class="note" style="margin:0 0 6px">A planilha não traz particularidade para este cliente.</p>'}
        <textarea id="cf_msg" name="msg" rows="3" maxlength="2000" placeholder="Observação do analista: o que não está na planilha (horário, agendamento, contato, restrições…)">${extra('msg')}</textarea></div>
      <div class="c6"><label>Etiquetas</label><div class="cli-chks">${marcas}<label class="cli-chk"><input type="checkbox" name="prospecto" ${m.p ? 'checked' : ''}> Prospecto</label></div></div>
      <div class="c6 cli-form-sec">Acrescentar endereço, telefone ou e-mail <small>(aparece junto dos que vêm da planilha)</small></div>
      ${campo('Endereço (rua)', 'rua', r.rua, 'maxlength="120"', 'c4')}
      ${campo('Número', 'num', r.num, 'maxlength="20"', 'c1')}
      ${campo('Bairro', 'bairro', r.bairro, 'maxlength="80"', 'c1')}
      ${campo('Cidade', 'cidade', r.cidade, 'maxlength="80"', 'c3')}
      <div class="c1"><label for="cf_uf">UF</label><select id="cf_uf" name="uf"><option value=""></option>${UFS_BR.map(u => `<option ${r.uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      ${campo('CEP', 'cep', r.cep, 'maxlength="9" inputmode="numeric"', 'c2')}
      ${campo('DDD', 'ddd', r.ddd, 'maxlength="3" inputmode="numeric"', 'c1')}
      ${campo('Telefone', 'tel', r.tel, 'maxlength="20" inputmode="tel"', 'c2')}
      ${campo('E-mail', 'email', r.email, 'maxlength="200" placeholder="separe vários com vírgula"', 'c3')}
    </div>
    <datalist id="cf_vends">${vendedoresClientes().map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <div class="alertas-acoes"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">${icone('save')}Salvar</button></div>
  </form>`);
  $('#cf_msg').focus();
  $('#cliForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target.elements, t = k => String(f[k].value).trim();
    if (!t('nome')) return toast('Preencha o nome do cliente.', true);
    const d = soDigitos(t('doc'));
    if (d && !((f.docTipo.value === 'CPF' && d.length === 11) || (f.docTipo.value === 'CNJ' && d.length === 14)))
      return toast(f.docTipo.value === 'CPF' ? 'CPF precisa ter 11 números.' : 'CNPJ precisa ter 14 números.', true);
    // guarda só o que difere da planilha
    const raw = { ajuste: true };
    if (t('nome') !== p.n) raw.nome = t('nome');
    if (t('status') !== (p.s || 'Ativo')) raw.status = t('status');
    if (t('vendedor') !== p.v) raw.vendedor = t('vendedor');
    if (docFormatado(f.docTipo.value, d) !== p.d) { raw.docTipo = f.docTipo.value; raw.doc = d; }
    if (t('ie') !== p.ie) raw.ie = t('ie');
    const marcasSel = [...e.target.querySelectorAll('input[name=marca]:checked')].map(x => x.value);
    if ([...marcasSel].sort().join() !== [...p.f].sort().join()) raw.marcas = marcasSel;
    if (f.prospecto.checked !== !!p.p) raw.prospecto = f.prospecto.checked;
    for (const k of ['rua', 'num', 'bairro', 'cidade', 'uf', 'cep', 'ddd', 'tel', 'email', 'msg']) if (t(k)) raw[k] = t(k);
    try {
      if (Object.keys(raw).length === 1) {
        if (!rec) return toast('Nada foi alterado.', true);
        await deleteDoc(doc(db, 'clientesManuais', p.c));   // tudo voltou a ser igual à planilha
      } else await setDoc(doc(db, 'clientesManuais', p.c), { raw, por: SESSAO.perfil.nome, porUid: SESSAO.perfil.uid, em: serverTimestamp() });
      fecharModal();
      toast(`Cliente ${p.c} atualizado para todos os usuários`);
    } catch (err) { toast('Não foi possível salvar: ' + authMsg(err), true); }
  });
}

async function desfazerEdicao(cod) {
  if (!podeAtualizar() || !CLI.ajustes.has(cod)) return;
  if (!confirm(`Desfazer as edições do cliente ${cod}?\n\nVolta a valer só o que vem da planilha (a observação e os dados acrescentados serão apagados).`)) return;
  try { await deleteDoc(doc(db, 'clientesManuais', cod)); toast(`Edições de ${cod} desfeitas`); }
  catch (e) { toast('Não foi possível desfazer: ' + authMsg(e), true); }
}
