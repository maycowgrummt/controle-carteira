/* Carteira no Firebase: envio, leitura em tempo real e exclusão.
 *
 * carteira/atual             quem enviou, quando, nomes dos arquivos, agenda e qual versão vale
 * cargas/{versao}/blocos/{i} linhas da planilha em JSON, só com as colunas que o painel usa
 *
 * Ao carregar planilhas novas, grava os blocos da versão nova, aponta carteira/atual para ela
 * e só depois apaga a versão antiga. Quem abrir o site no meio da troca ainda lê a versão anterior inteira.
 * Carregado antes do app.js; as funções de tela (processar, toast etc.) são chamadas só em tempo de execução.
 */
"use strict";
const CAMPOS_NUVEM = ['Pedido', 'LinhaPedido', 'UnidadeNegocio', 'Cliente', 'Nome', 'SHIP_PARTIAL_FLAG', 'Canal',
  'Representante', 'Estado', 'Cidade', 'Frete', 'DataPedido', 'DataEntrega', 'StatusEntrega_Transit', 'StatusEntrega',
  'DiasAtraso_Transit', 'Produto', 'UnidadeMedida', 'QuantidadePedido', 'QuantidadeEnviada', 'Backorder',
  'Qtde_Status_DISPO', 'PrecoTotal', 'VolumeTotal', 'PesoTotal', 'RetencaoPedido', 'RetencaoLinha', 'StatusPS',
  'StatusWMS', 'SituacaoCita', 'Calendarização', 'DataLimite_Transit', 'DataLiberPed', 'Coluna1', 'OBS'];
const MAX_BLOCO = 400000;          // caracteres por bloco; o Firestore aceita até ~1 MB por documento
let VERSAO = null;                 // versão que está na tela
let INFO_CARGA = null;             // conteúdo do documento carteira/atual
let unsubCarteira = null;

const dataTexto = v => v instanceof Date ? `${diaISO(v)}T${v.toTimeString().slice(0, 8)}` : v;

function ocupado(on, texto = '') {
  $('#ocupado').hidden = !on;
  $('#ocupadoTexto').textContent = texto;
}

async function enviarNuvem() {
  ocupado(true, 'Enviando a carteira para o Firebase…');
  // divide as linhas em blocos de até MAX_BLOCO caracteres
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
  VERSAO = versao;   // quem enviou já tem os dados na tela e não baixa de novo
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

// Todos os usuários escutam carteira/atual. Quando alguém carrega planilhas novas, a tela atualiza sozinha.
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
      if (blocos.size < INFO_CARGA.nBlocos) return;   // a versão nova ainda está sendo gravada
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

// Sem carteira carregada: quem pode carregar vê o botão; o perfil Consulta vê um aviso.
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
  abertos.clear(); FRETES.clear();
  ['#fUnidade', '#fCanal', '#fEstado', '#fWms', '#fGestao', '#fAtraso', '#fBusca', '#fDataDe', '#fDataAte'].forEach(s => $(s).value = '');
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

