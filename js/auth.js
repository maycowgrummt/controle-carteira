// Login, primeiro acesso, perfil e cadastro de usuários (mesmo esquema da Programação Diária).
// Carregado por último: usa $, esc e icone do app.js.
"use strict";

const SESSAO = { user: null, perfil: null, criandoSetup: false, unsubUsers: null };
const ehAdmin = () => SESSAO.perfil?.perfil === 'admin';
const podeAtualizar = () => ['admin', 'carteira'].includes(SESSAO.perfil?.perfil);

// ---------- apoio ----------
const slug = u => String(u).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9._-]/g, '');
const toEmail = u => u.includes('@') ? u.trim().toLowerCase() : `${slug(u)}@${EMAIL_DOMAIN}`;
const iniciais = nome => { const p = String(nome || '?').trim().split(/\s+/); return ((p[0] || '?')[0] + (p.length > 1 ? p.at(-1)[0] : '')).toUpperCase(); };
function authMsg(e) {
  const c = e?.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found') || c.includes('invalid-email')) return 'Usuário ou senha inválidos.';
  if (c.includes('email-already-in-use')) return 'Esse usuário já existe.';
  if (c.includes('weak-password')) return 'Senha fraca: use pelo menos 6 caracteres.';
  if (c.includes('too-many-requests')) return 'Muitas tentativas. Aguarde alguns minutos.';
  if (c.includes('network')) return 'Sem conexão com a internet.';
  if (c.includes('operation-not-allowed') || c.includes('configuration-not-found')) return 'Login por e-mail/senha não está ativado no Firebase (Authentication > Método de login).';
  if (c.includes('unauthorized-domain')) return 'Este endereço não está nos domínios autorizados do Firebase.';
  if (c.includes('permission')) return 'Sem permissão para esta ação.';
  return e?.message || 'Erro inesperado.';
}
function toast(msg, err = false) {
  const el = document.createElement('div'); if (err) el.className = 'err';
  el.innerHTML = `${icone(err ? 'circle-alert' : 'circle-check')}<span>${esc(msg)}</span>`;
  $('#toast').appendChild(el); setTimeout(() => el.remove(), err ? 6000 : 3000);
}
// Mostra uma das telas: boot (carregando), login, noaccess (sem acesso) ou raiz (o sistema).
function show(id) { for (const s of ['boot', 'login', 'noaccess', 'raiz']) $('#' + s).hidden = s !== id; }

// ---------- janela (modal) ----------
function abrirModal(html) {
  $('#modalRoot').innerHTML = `<div class="modal" id="mdBg"><div class="box">${html}</div></div>`;
  $('#mdBg').addEventListener('mousedown', e => { if (e.target.id === 'mdBg' || e.target.closest('[data-close]')) fecharModal(); });
}
function fecharModal() { $('#modalRoot').innerHTML = ''; SESSAO.unsubUsers?.(); SESSAO.unsubUsers = null; }
const cabecalho = (ic, titulo) => `<div class="hd"><h2>${icone(ic)}${titulo}</h2><button class="btn-fechar" data-close title="Fechar">${icone('x')}</button></div>`;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#mdBg')) fecharModal(); });

// ---------- login ----------
async function checaSetup() {
  try { const s = await getDoc(doc(db, 'config', 'setup')); $('#setupLinkWrap').hidden = s.exists(); }
  catch (err) {
    $('#setupLinkWrap').hidden = false;
    if (String(err?.code).includes('permission')) $('#lgErr').textContent = 'Publique as regras do Firestore (arquivo firestore.rules) antes do primeiro acesso.';
  }
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault(); $('#lgErr').textContent = '';
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  try { await signInWithEmailAndPassword(auth, toEmail($('#lgUser').value), $('#lgPass').value); }
  catch (err) { $('#lgErr').textContent = authMsg(err); }
  finally { btn.disabled = false; }
});
$('#setupLink').onclick = () => { $('#loginForm').hidden = true; $('#setupForm').hidden = false; };
$('#setupBack').onclick = () => { $('#setupForm').hidden = true; $('#loginForm').hidden = false; };
$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault(); $('#suErr').textContent = '';
  const nome = $('#suNome').value.trim(), usuario = slug($('#suUser').value);
  if (!usuario) { $('#suErr').textContent = 'Usuário inválido.'; return; }
  try {
    SESSAO.criandoSetup = true;
    const cred = await createUserWithEmailAndPassword(auth, toEmail(usuario), $('#suPass').value);
    const b = writeBatch(db);
    b.set(doc(db, 'usuarios', cred.user.uid), { nome, usuario, perfil: 'admin', ativo: true, criadoEm: serverTimestamp() });
    b.set(doc(db, 'config', 'setup'), { em: serverTimestamp(), por: cred.user.uid });
    await b.commit();
    SESSAO.criandoSetup = false;
    await carregarPerfil(cred.user);
  } catch (err) { SESSAO.criandoSetup = false; $('#suErr').textContent = authMsg(err); }
});
const sair = () => signOut(auth).then(() => location.reload());
$('#btnLogout').onclick = sair;
$('#noaccessOut').onclick = sair;

async function carregarPerfil(user) {
  try {
    const p = await getDoc(doc(db, 'usuarios', user.uid));
    if (!p.exists() || !p.data().ativo) { show('noaccess'); return; }
    SESSAO.perfil = { uid: user.uid, ...p.data() };
    entrarNoSistema();
  } catch (err) { show('noaccess'); toast(authMsg(err), true); }
}

function entrarNoSistema() {
  const p = SESSAO.perfil;
  $('#uAvatar').textContent = iniciais(p.nome);
  $('#uAvatar').style.background = COR_PERFIL[p.perfil] || '#0072bc';
  $('#uNome').textContent = p.nome;
  $('#uPerfil').textContent = PERFIS[p.perfil] || p.perfil;
  // Usuários e Lembretes no Teams: só para Administrador. Remove os botões para os outros perfis.
  for (const id of ['#btnUsers', '#btnTeams']) { const b = $(id); if (!b) continue; if (ehAdmin()) b.hidden = false; else b.remove(); }
  show('raiz');
  iniciarApp();   // app.js
}

// ---------- usuários (só Administrador) ----------
let secApp = null;   // segunda conexão ao Firebase: cria o usuário sem deslogar o admin
$('#btnUsers').onclick = () => {
  if (!ehAdmin()) return;   // só Administrador (o botão nem aparece para os outros)
  const opcoesPerfil = sel => Object.entries(PERFIS).map(([k, l]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${l}</option>`).join('');
  abrirModal(`${cabecalho('users', 'Usuários')}
  <div class="bd">
    <form id="uForm" class="linha-form">
      <div><label>Nome</label><input name="nome" required></div>
      <div><label>Usuário (login)</label><input name="usuario" required placeholder="ex.: joao.silva"></div>
      <div><label>Senha inicial</label><input name="senha" type="text" minlength="6" required></div>
      <div><label>Perfil</label><select name="perfil">${opcoesPerfil('consulta')}</select></div>
      <div class="acao"><button class="btn primary">${icone('user-plus')}Criar usuário</button></div>
    </form>
    <div class="wrap"><table class="users"><thead><tr><th>Nome</th><th>Login</th><th>Perfil</th><th>Ativo</th></tr></thead>
      <tbody id="uList"><tr><td colspan="4">Carregando…</td></tr></tbody></table></div>
    <p class="note"><b>Perfis:</b> Administrador faz tudo e cadastra usuários · Carteira atualiza as planilhas · Consulta só visualiza.<br>
    Para trocar a senha de alguém: desative o usuário e crie um novo login, ou redefina no console do Firebase (Authentication).</p>
  </div>`);
  SESSAO.unsubUsers?.();
  SESSAO.unsubUsers = onSnapshot(collection(db, 'usuarios'), snap => {
    const lista = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const el = $('#uList'); if (!el) return;
    const eu = SESSAO.perfil.uid;
    el.innerHTML = lista.map(u => `<tr>
      <td><span class="avatar" style="background:${COR_PERFIL[u.perfil] || '#0072bc'}">${esc(iniciais(u.nome))}</span>${esc(u.nome)}</td>
      <td>${esc(u.usuario)}</td>
      <td><select data-uper="${u.uid}" ${u.uid === eu ? 'disabled' : ''}>${opcoesPerfil(u.perfil)}</select></td>
      <td><input type="checkbox" data-uat="${u.uid}" ${u.ativo ? 'checked' : ''} ${u.uid === eu ? 'disabled' : ''}></td></tr>`).join('');
    el.querySelectorAll('[data-uper]').forEach(s => s.onchange = () => updateDoc(doc(db, 'usuarios', s.dataset.uper), { perfil: s.value })
      .then(() => toast('Perfil alterado')).catch(e => toast(authMsg(e), true)));
    el.querySelectorAll('[data-uat]').forEach(s => s.onchange = () => updateDoc(doc(db, 'usuarios', s.dataset.uat), { ativo: s.checked })
      .then(() => toast(s.checked ? 'Usuário ativado' : 'Usuário desativado')).catch(e => toast(authMsg(e), true)));
  }, err => toast(authMsg(err), true));
  $('#uForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target.elements, usuario = slug(f.usuario.value);
    if (!usuario) return toast('Login inválido.', true);
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      secApp = secApp || initializeApp(firebaseConfig, 'secundario');
      const secAuth = getAuth(secApp);
      const cred = await createUserWithEmailAndPassword(secAuth, toEmail(usuario), f.senha.value);
      await signOut(secAuth);
      await setDoc(doc(db, 'usuarios', cred.user.uid), { nome: f.nome.value.trim(), usuario, perfil: f.perfil.value, ativo: true, criadoEm: serverTimestamp(), criadoPor: SESSAO.perfil.nome });
      e.target.reset(); toast(`Usuário "${usuario}" criado`);
    } catch (err) { toast(authMsg(err), true); }
    finally { btn.disabled = false; }
  });
};

// ---------- início ----------
onAuthStateChanged(auth, async user => {
  SESSAO.user = user; SESSAO.perfil = null;
  if (!user) { show('login'); $('#lgPass').value = ''; checaSetup(); return; }
  if (SESSAO.criandoSetup) return;
  await carregarPerfil(user);
});
