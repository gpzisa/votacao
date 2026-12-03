// Votação — app (eleitor + painel de admin em #admin)
// Segurança: tudo é validado nas regras do Firestore; aqui é só a interface.
// Todo texto vindo do banco entra com textContent (sem innerHTML) para evitar XSS.
import { firebaseConfig } from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged, connectAuthEmulator } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  onSnapshot, query, orderBy, writeBatch, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// ---------- Pessoas: ficam no banco (invites/{código}), não no código público ----------
let PEOPLE = [];   // [[id, nome], ...]
let NAME = {};     // id -> nome
function setPeople(map) {
  NAME = { ...(map || {}) };
  PEOPLE = Object.entries(NAME).sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
}
const slug = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', b = new Uint8Array(24);
  crypto.getRandomValues(b); return [...b].map(x => abc[x % abc.length]).join('');
}
const INVITE_KEY = 'vg-convite';
function savedCode() { try { return localStorage.getItem(INVITE_KEY) || ''; } catch { return ''; } }
function saveCode(c) { try { localStorage.setItem(INVITE_KEY, c); } catch { /* ok */ } }
const inviteLink = (code) => `${location.origin}${location.pathname}#c-${code}`;
const COLORS = ['#ff4f1f', '#3046ff', '#0f8a4a', '#a3359b', '#d97706', '#0e7490', '#be123c', '#4d7c0f'];

// ---------- Helpers de DOM seguros ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const $app = document.getElementById('app');
const $brand = document.getElementById('brandName');
const $who = document.getElementById('who');
const show = (...nodes) => { $app.replaceChildren(...nodes); };
const initials = (s) => s.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const colorFor = (s) => { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return COLORS[x % COLORS.length]; };
const digits = (s) => (s || '').replace(/\D/g, '');
function fmtPhone(d) {
  d = digits(d); if (d.startsWith('55') && d.length > 11) d = d.slice(2);
  if (d.length <= 2) return d;
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
}
function when(ts) {
  if (!ts?.toDate) return '—';
  const d = ts.toDate(), diff = (Date.now() - d) / 1000;
  if (diff < 60) return 'agora';
  if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `há ${Math.floor(diff / 3600)} h`;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
// ---------- Cartões personalizados (validados antes de entrar no estilo/src) ----------
const okColor = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
const okImg = (s) => typeof s === 'string' && s.length < 150000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s);
const cleanText = (s, max) => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
function cardFace(o) {
  const color = okColor(o.color) ? o.color : colorFor(o.label);
  const icon = cleanText(o.icon, 8);
  const ini = h('span', { class: 'ini' + ([...icon].length > 2 ? ' long' : ''), style: `background:${color}` });
  if (okImg(o.img)) ini.append(h('img', { src: o.img, alt: '' }));
  else ini.textContent = icon || initials(o.label);
  const lbl = h('span', { class: 'lbl' }, h('span', { text: o.label }), o.sub ? h('span', { class: 'sub', text: o.sub }) : null);
  return { color, kids: [ini, lbl] };
}
function cardClass(o) { return okColor(o.color) ? ' tint' : ''; }
// Reduz a foto para 192x192 (JPEG) no próprio navegador, pra caber no banco
function toThumb(file) {
  return new Promise((res, rej) => {
    if (!file || !file.type.startsWith('image/')) return rej(new Error('tipo'));
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const S = 192, c = document.createElement('canvas'); c.width = c.height = S;
      const side = Math.min(im.naturalWidth, im.naturalHeight);
      c.getContext('2d').drawImage(im, (im.naturalWidth - side) / 2, (im.naturalHeight - side) / 2, side, side, 0, 0, S, S);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.82));
    };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
    im.src = url;
  });
}

function deviceLabel() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux' : 'Outro';
  const br = /Edg\//.test(u) ? 'Edge' : /OPR\//.test(u) ? 'Opera' : /SamsungBrowser/.test(u) ? 'Samsung' : /CriOS|Chrome/.test(u) ? 'Chrome' : /FxiOS|Firefox/.test(u) ? 'Firefox' : /Safari/.test(u) ? 'Safari' : 'Navegador';
  return `${os} · ${br}`;
}
function errMsg(e) {
  const c = e?.code || '';
  if (c.includes('permission-denied')) return 'Sem permissão para isso.';
  if (c.includes('unavailable')) return 'Sem conexão. Tente de novo.';
  return 'Algo deu errado. Tente de novo.';
}

// ---------- Firebase ----------
if (firebaseConfig.apiKey === 'COLE_AQUI') {
  show(h('div', { class: 'box' }, h('h2', { text: 'Falta configurar o Firebase' }),
    h('p', { class: 'lead', text: 'Abra o arquivo config.js e cole a configuração do seu projeto Firebase (veja o LEIAME).' })));
  throw new Error('config.js não preenchido');
}
const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
if (['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emu')) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

let UID = null;
const DEFAULT_NAME = 'Votação';
const SITE = { name: DEFAULT_NAME };
let siteUnsub = null;
function applySite() { $brand.textContent = SITE.name; document.title = SITE.name; }
// Nome da competição: só quem já tem acesso consegue ler (as regras bloqueiam o resto)
function watchSite() {
  siteUnsub?.(); siteUnsub = null;
  siteUnsub = onSnapshot(doc(db, 'config', 'site'), (s) => {
    const n = cleanText(s.data()?.name, 60);
    SITE.name = n || DEFAULT_NAME; applySite();
  }, () => { SITE.name = DEFAULT_NAME; applySite(); });
}
const subs = new Set();          // listeners ativos da tela atual
function clearSubs() { for (const u of subs) u(); subs.clear(); clearTabSubs(); }
const tabSubs = new Set();      // listeners da aba atual do painel (renovados a cada render)
function clearTabSubs() { for (const u of tabSubs) u(); tabSubs.clear(); }
function listen(ref, next) { const u = onSnapshot(ref, next, (e) => console.warn('listener', e.code)); subs.add(u); return u; }

onAuthStateChanged(auth, (u) => {
  if (!u) { signInAnonymously(auth).catch(() => show(h('div', { class: 'box center' }, h('h2', { text: 'Não deu para conectar' }), h('p', { class: 'lead', text: 'Confira a internet e recarregue a página.' })))); return; }
  if (UID === u.uid) return;
  UID = u.uid; watchSite(); route();
});
window.addEventListener('hashchange', route);
function route() {
  if (!UID) return;
  // Link de convite: guarda o código e tira ele da barra de endereço (não vaza em print ou link copiado)
  const m = location.hash.match(/^#c-([A-Za-z0-9]{16,64})$/);
  if (m) { saveCode(m[1]); history.replaceState(null, '', location.pathname + location.search); }
  clearSubs(); watchSite();
  location.hash === '#admin' ? adminView() : voterView();
}

// =====================================================================
//                              ELEITOR
// =====================================================================
async function voterView() {
  show(h('div', { class: 'spin' }));
  let wasMember = false;
  // Observa a liberação deste dispositivo: quando o admin liberar, a tela troca sozinha.
  listen(doc(db, 'members', UID), async (snap) => {
    if (snap.exists()) {
      const m = snap.data();
      $who.textContent = `Você: ${m.name}`;
      if (!wasMember) { wasMember = true; touchLastSeen(); watchSite(); }
      pollsView(m);
    } else {
      $who.textContent = '';
      if (wasMember) { wasMember = false; watchSite(); }
      const r = await getDoc(doc(db, 'requests', UID)).catch(() => null);
      if (r?.exists()) waitingView(r.data()); else openLogin();
    }
  });
}
async function touchLastSeen() {
  try { await updateDoc(doc(db, 'requests', UID), { lastSeen: serverTimestamp(), device: deviceLabel() }); } catch { /* ok */ }
}

async function openLogin(prefill) {
  const code = savedCode();
  if (!code) return invalidView();
  show(h('div', { class: 'spin' }));
  const inv = await getDoc(doc(db, 'invites', code)).catch(() => null);
  if (!inv?.exists() || !Object.keys(inv.data().people || {}).length) return invalidView();
  setPeople(inv.data().people);
  loginView(code, prefill);
}
function invalidView() {
  $who.textContent = '';
  show(h('div', { class: 'box center' },
    h('h2', { text: 'Link inválido' }),
    h('p', { class: 'lead', style: 'margin:10px auto 0', text: 'Este endereço só funciona com o link de convite. Peça o link para quem organiza.' })));
}

function loginView(code, prefill) {
  let picked = prefill?.nameId || null;
  const phone = h('input', { id: 'phone', type: 'tel', inputmode: 'numeric', autocomplete: 'tel', placeholder: '(21) 99999-9999', value: prefill ? fmtPhone(prefill.phone) : '' });
  phone.addEventListener('input', () => { phone.value = fmtPhone(phone.value); });
  const err = h('div', { class: 'err', role: 'alert' });
  const chips = PEOPLE.map(([id, name]) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(id === picked), text: name,
    onclick: (e) => { picked = id; for (const c of chips) c.setAttribute('aria-pressed', String(c === e.currentTarget)); }
  }));
  const btn = h('button', { class: 'main', type: 'submit', text: prefill ? 'Atualizar pedido' : 'Pedir acesso' });
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      let d = digits(phone.value); if (d.length < 10 || d.length > 13) return (err.textContent = 'Digite seu número com DDD.');
      if (!picked) return (err.textContent = 'Escolha quem você é.');
      btn.disabled = true;
      try {
        const ref = doc(db, 'requests', UID);
        const data = { nameId: picked, name: NAME[picked], phone: d, device: deviceLabel(), invite: code, lastSeen: serverTimestamp() };
        if (prefill) await updateDoc(ref, data); else await setDoc(ref, { ...data, createdAt: serverTimestamp() });
        waitingView({ ...data });
      } catch (x) { err.textContent = errMsg(x); btn.disabled = false; }
    }
  },
    h('div', { class: 'field' }, h('label', { for: 'phone', text: 'Seu número de telefone' }), phone),
    h('div', { class: 'field' }, h('label', { text: 'Quem é você?' }), h('div', { class: 'names', role: 'group' }, chips)),
    btn, err,
    h('p', { class: 'note', text: 'Seu número fica visível só para os administradores. Cada nome fica preso a um número: só quem tem o número certo entra com aquele nome.' })
  );
  show(h('h1', { text: 'Entrar para votar' }),
    h('p', { class: 'lead', text: 'Escolha seu nome e informe seu telefone. Um administrador precisa liberar este aparelho antes de você votar.' }),
    h('div', { class: 'box' }, form));
}

function waitingView(r) {
  show(h('div', { class: 'box center' },
    h('div', { class: 'spin', style: 'margin:10px auto 18px' }),
    h('h2', { text: 'Aguardando liberação' }),
    h('p', { class: 'lead', style: 'margin:10px auto 18px', text: `Pedido enviado como ${r.name} (${fmtPhone(r.phone)}). Assim que um administrador liberar este aparelho, a votação abre aqui sozinha.` }),
    h('button', { class: 'ghost', text: 'Corrigir nome ou telefone', onclick: () => openLogin(r) }),
    h('p', { class: 'note', style: 'margin-top:18px', text: 'Se você limpar os dados do navegador ou trocar de aparelho, vai precisar pedir de novo.' })
  ));
}

// ---------- Lista de enquetes ----------
let pollSubs = new Map();
function pollsView(m) {
  for (const u of pollSubs.values()) u(); pollSubs = new Map();
  const list = h('div', {}, h('div', { class: 'spin' }));
  show(h('h1', { text: 'Votações' }), h('p', { class: 'lead', text: `Toque no cartão para escolher e confirme. O voto é único e não pode ser mudado.` }), list);
  const cards = new Map();
  listen(query(collection(db, 'polls'), orderBy('createdAt', 'desc')), (snap) => {
    const ids = new Set(snap.docs.map(d => d.id));
    for (const [id, u] of pollSubs) if (!ids.has(id)) { u(); pollSubs.delete(id); cards.delete(id); }
    if (snap.empty) { list.replaceChildren(h('div', { class: 'empty', text: 'Nenhuma votação aberta ainda. Fica de olho!' })); return; }
    list.replaceChildren(...snap.docs.map(d => {
      let c = cards.get(d.id);
      if (!c) { c = pollCard(d.id, m); cards.set(d.id, c); }
      c.update(d.data());
      return c.el;
    }));
  });
}

function pollCard(id, m) {
  const el = h('section', { class: 'poll box' });
  let poll = null, myVote = undefined, votes = null, picked = null, busy = false, votesUnsub = null;
  const myRef = doc(db, 'polls', id, 'votes', m.nameId);
  const u1 = onSnapshot(myRef, (s) => { myVote = s.exists() ? s.data() : null; render(); }, () => { myVote = null; render(); });
  pollSubs.set(id, () => { u1(); votesUnsub?.(); });

  function syncVotes() {
    if (poll?.showResults && !votesUnsub) {
      votesUnsub = onSnapshot(collection(db, 'polls', id, 'votes'), (s) => { votes = s.docs.map(d => d.data()); render(); }, () => {});
    } else if (!poll?.showResults && votesUnsub) { votesUnsub(); votesUnsub = null; votes = null; }
  }
  function render() {
    if (!poll) return;
    const inPoll = poll.blocked.includes(m.nameId);
    const canVote = poll.open && !inPoll && myVote === null;
    const total = votes?.length || 0;
    const count = (oid) => votes ? votes.filter(v => v.option === oid).length : 0;
    const status = !poll.open ? h('span', { class: 'pill', text: 'Encerrada' })
      : myVote ? h('span', { class: 'pill ok', text: 'Você já votou' })
      : inPoll ? h('span', { class: 'pill warn', text: 'Você está nesta' })
      : h('span', { class: 'pill blue', text: 'Aberta' });
    const opts = poll.options.map(o => {
      const mine = myVote?.option === o.id;
      const face = cardFace(o);
      const b = h('button', {
        type: 'button', class: 'opt' + cardClass(o) + (mine ? ' mine' : ''), style: `--c:${face.color}`, 'aria-pressed': String(canVote && picked === o.id), disabled: !canVote,
        onclick: () => { picked = picked === o.id ? null : o.id; render(); }
      }, face.kids);
      if (votes) {
        const n = count(o.id), pct = total ? Math.round(n * 100 / total) : 0;
        b.append(h('span', { class: 'res' }, h('span', { class: 'bar' }, h('b', { style: `width:${pct}%` })), h('span', { class: 'cnt' }, h('span', { text: `${n} voto${n === 1 ? '' : 's'}` }), h('span', { text: `${pct}%` }))));
      }
      return b;
    });
    const kids = [
      h('div', { class: 'poll-head' }, h('h2', { text: poll.title }), status),
      poll.desc ? h('p', { class: 'note', style: 'margin:4px 0 0', text: poll.desc }) : null,
      inPoll ? h('div', { class: 'banner', text: 'Você é uma das opções desta votação, então não pode votar nela. É pra ficar justo!' }) : null,
      myVote ? h('div', { class: 'banner ok', text: `Voto registrado em ${poll.options.find(o => o.id === myVote.option)?.label || '—'}.` }) : null,
      h('div', { class: 'opts' }, opts),
    ];
    if (canVote && picked) {
      const label = poll.options.find(o => o.id === picked)?.label;
      kids.push(h('div', { class: 'confirm' }, h('span', { text: `Votar em ${label}?` }),
        h('button', { disabled: busy, text: busy ? 'Enviando…' : 'Confirmar voto', onclick: confirmVote })));
    }
    el.replaceChildren(...kids.filter(Boolean));
  }
  async function confirmVote() {
    if (busy || !picked) return; busy = true; render();
    try { await setDoc(myRef, { option: picked, name: m.name, uid: UID, at: serverTimestamp() }); picked = null; }
    catch (e) { alertBox(el, errMsg(e) + ' (talvez a votação tenha sido encerrada)'); }
    busy = false; render();
  }
  return { el, update(p) { poll = p; syncVotes(); render(); } };
}
function alertBox(parent, text) { parent.prepend(h('div', { class: 'banner', role: 'alert', text })); }

// =====================================================================
//                               ADMIN
// =====================================================================
async function adminView() {
  show(h('div', { class: 'spin' }));
  $who.textContent = 'Painel de admin';
  let shown = null;   // só remonta o painel se o tipo de acesso mudar (evita voltar pra aba Pedidos)
  listen(doc(db, 'admins', UID), async (snap) => {
    if (snap.metadata.hasPendingWrites) return;   // espera o servidor confirmar (senão as listas nascem sem permissão)
    if (snap.exists()) {
      const k = snap.data().owner ? 'owner' : 'admin';
      if (shown === k) return;
      shown = k; return adminHub(snap.data());
    }
    shown = null;
    const setup = await getDoc(doc(db, 'config', 'setup')).catch(() => null);
    if (!setup?.exists()) return setupView();
    noAccessView();
  });
}

function setupView() {
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', {
    class: 'hot', text: 'Sou o dono, configurar agora', onclick: async () => {
      btn.disabled = true;
      try {
        const b = writeBatch(db);
        b.set(doc(db, 'admins', UID), { owner: true, label: 'Dono', at: serverTimestamp() });
        b.set(doc(db, 'config', 'setup'), { ownerUid: UID, at: serverTimestamp() });
        await b.commit();
      } catch (e) { err.textContent = errMsg(e) + ' Alguém já pode ter configurado.'; btn.disabled = false; }
    }
  });
  show(h('div', { class: 'box' }, h('h1', { text: 'Primeira configuração' }),
    h('p', { class: 'lead', text: 'Ninguém é dono deste site ainda. Quem tocar no botão primeiro vira o dono, e isso só acontece uma vez. Faça isso logo depois de publicar o site.' }),
    btn, err));
}

function noAccessView() {
  const copy = h('button', { class: 'sm', text: 'Copiar código', onclick: async () => { try { await navigator.clipboard.writeText(UID); copy.textContent = 'Copiado!'; } catch { copy.textContent = 'Selecione e copie'; } } });
  show(h('div', { class: 'box' }, h('h1', { text: 'Sem acesso de admin' }),
    h('p', { class: 'lead', text: 'Este aparelho não tem permissão de administrador. Mande o código abaixo para o dono do site liberar você.' }),
    h('span', { class: 'mono', text: UID }), copy,
    h('p', { style: 'margin-top:20px' }, h('a', { href: '#', text: '← Voltar para a votação' }))));
}

// ---------- Hub ----------
function adminHub(me) {
  const S = { requests: [], members: [], names: {}, polls: [], admins: [], invite: null };
  let tab = 'pedidos';
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  show(h('h1', { text: 'Painel de admin' }),
    h('p', { class: 'lead', text: me.owner ? 'Você é dono: libera aparelhos, cria votações e dá permissão de admin para outras pessoas.' : 'Você é admin: libera aparelhos, acompanha as entradas e cria votações.' }),
    tabsEl, body);

  const TABS = [['pedidos', 'Pedidos'], ['aparelhos', 'Aparelhos liberados'], ['enquetes', 'Votações'], ['convite', 'Convite'], ['competicao', 'Competição'], ...(me.owner ? [['admins', 'Admins'], ['telefones', 'Telefones']] : [])];
  function render() {
    clearTabSubs();
    const pending = S.requests.filter(r => !S.members.some(m => m.id === r.id));
    tabsEl.replaceChildren(...TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; render(); } },
      l, k === 'pedidos' && pending.length ? h('span', { class: 'n', text: pending.length }) : null)));
    const views = { pedidos: () => requestsTab(S, pending, me), aparelhos: () => membersTab(S, me), enquetes: () => pollsTab(S, me), competicao: () => siteTab(), convite: () => inviteTab(S, me), admins: () => adminsTab(S), telefones: () => phonesTab(S) };
    body.replaceChildren(views[tab]());
  }
  // Não re-renderiza enquanto o admin está editando algum formulário
  const safeRender = () => { if (body.querySelector('form[data-dirty]')) return; render(); };
  hubRender = render;
  listen(collection(db, 'requests'), s => { S.requests = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(collection(db, 'members'), s => { S.members = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(collection(db, 'names'), s => { S.names = Object.fromEntries(s.docs.map(d => [d.id, d.data()])); safeRender(); });
  listen(query(collection(db, 'polls'), orderBy('createdAt', 'desc')), s => { S.polls = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  let peopleUnsub = null;
  listen(doc(db, 'config', 'invite'), s => {
    S.invite = s.exists() ? s.data() : null;
    peopleUnsub?.(); peopleUnsub = null;
    if (S.invite?.code) peopleUnsub = listen(doc(db, 'invites', S.invite.code), p => { setPeople(p.data()?.people); safeRender(); });
    else { setPeople({}); safeRender(); }
  });
  if (me.owner) listen(collection(db, 'admins'), s => { S.admins = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  render();
}

let hubRender = () => {};
const openEditors = new Set();   // votações com o editor de cartões aberto

function act(btn, fn) {
  return async () => { btn.disabled = true; try { await fn(); } catch (e) { btn.disabled = false; btn.textContent = errMsg(e); } };
}

// ---------- Pedidos ----------
function requestsTab(S, pending, me) {
  if (!S.invite?.code) return h('div', { class: 'box empty', text: me.owner ? 'Primeiro passo: abra a aba Convite, cadastre os participantes e gere o link de convite.' : 'O dono ainda não criou o link de convite.' });
  if (!pending.length) return h('div', { class: 'box empty', text: 'Nenhum pedido esperando. Quando alguém pedir acesso, aparece aqui.' });
  const box = h('div', { class: 'box' });
  for (const r of pending.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))) {
    const bound = S.names[r.nameId];
    const others = S.members.filter(m => m.nameId === r.nameId).length;
    const tags = [];
    let ok = true;
    if (!bound) tags.push(h('span', { class: 'pill blue', text: 'Primeiro acesso deste nome: vai fixar este número' }));
    else if (bound.phone === r.phone) tags.push(h('span', { class: 'pill ok', text: '✓ Telefone confere' }));
    else { ok = false; tags.push(h('span', { class: 'pill bad', text: '✕ Telefone diferente do vinculado a este nome' })); }
    if (others) tags.push(h('span', { class: 'pill warn', text: `${r.name} já tem ${others} aparelho${others > 1 ? 's' : ''} liberado${others > 1 ? 's' : ''}` }));
    const approve = h('button', { class: 'main sm', text: 'Liberar aparelho', disabled: !ok });
    approve.onclick = act(approve, async () => {
      const b = writeBatch(db);
      if (!bound) b.set(doc(db, 'names', r.nameId), { phone: r.phone, at: serverTimestamp() });
      b.set(doc(db, 'members', r.id), { nameId: r.nameId, name: r.name, approvedBy: UID, at: serverTimestamp() });
      await b.commit();
    });
    const reject = h('button', { class: 'danger sm', text: 'Recusar' });
    reject.onclick = act(reject, () => deleteDoc(doc(db, 'requests', r.id)));
    box.append(h('div', { class: 'row' },
      h('div', { class: 'info' },
        h('div', { class: 'big', text: r.name }),
        h('div', { class: 'note', text: `${fmtPhone(r.phone)} · ${r.device || '—'} · pediu ${when(r.createdAt)}` }),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px' }, tags),
        !ok ? h('div', { class: 'note', style: 'margin-top:6px', text: me.owner ? 'Se a pessoa trocou de número, desvincule o número antigo na aba Telefones e libere de novo.' : 'Só o dono pode trocar o número vinculado a um nome.' }) : null),
      h('div', { class: 'acts' }, approve, reject)));
  }
  return box;
}

// ---------- Aparelhos liberados / entradas ----------
function membersTab(S, me) {
  if (!S.members.length) return h('div', { class: 'box empty', text: 'Nenhum aparelho liberado ainda.' });
  const reqById = Object.fromEntries(S.requests.map(r => [r.id, r]));
  const adminIds = new Set(S.admins.map(a => a.id));
  const box = h('div', { class: 'box' });
  const rows = S.members.map(m => ({ m, r: reqById[m.id] })).sort((a, b) => (b.r?.lastSeen?.seconds || 0) - (a.r?.lastSeen?.seconds || 0));
  const missing = PEOPLE.filter(([id]) => !S.members.some(m => m.nameId === id)).map(p => p[1]);
  box.append(h('p', { class: 'note', style: 'margin-top:0', text: `${new Set(S.members.map(m => m.nameId)).size} de ${PEOPLE.length} pessoas com acesso.` + (missing.length ? ` Ainda sem acesso: ${missing.join(', ')}.` : '') }));
  for (const { m, r } of rows) {
    const revoke = h('button', { class: 'danger sm', text: 'Revogar' });
    revoke.onclick = act(revoke, () => deleteDoc(doc(db, 'members', m.id)));
    let mk = null;
    if (me.owner && !adminIds.has(m.id)) {
      mk = h('button', { class: 'ghost sm', text: 'Tornar admin' });
      mk.onclick = act(mk, () => setDoc(doc(db, 'admins', m.id), { owner: false, label: m.name, at: serverTimestamp() }));
    }
    box.append(h('div', { class: 'row' },
      h('div', { class: 'info' },
        h('div', { class: 'big' }, m.name, adminIds.has(m.id) ? h('span', { class: 'pill blue', style: 'margin-left:8px', text: 'admin' }) : null),
        h('div', { class: 'note', text: `${r ? fmtPhone(r.phone) : '—'} · ${r?.device || '—'} · último acesso ${when(r?.lastSeen)} · liberado ${when(m.at)}` })),
      h('div', { class: 'acts' }, mk, revoke)));
  }
  return box;
}

// ---------- Votações ----------
function pollsTab(S, me) {
  const wrap = h('div');
  wrap.append(newPollForm());
  if (!S.polls.length) wrap.append(h('div', { class: 'box empty', style: 'margin-top:18px', text: 'Nenhuma votação criada ainda.' }));
  for (const p of S.polls) wrap.append(adminPollCard(p, S));
  return wrap;
}

function newPollForm() {
  const title = h('input', { id: 'pt', maxlength: '120', placeholder: 'Ex.: Quem é o mais atrasado?' });
  const desc = h('textarea', { id: 'pd', maxlength: '400', placeholder: 'Opcional' });
  const opts = h('div');
  const err = h('div', { class: 'err', role: 'alert' });
  function addOpt(val = '') {
    const sel = h('select', { 'aria-label': 'Opção' }, h('option', { value: '', text: 'Escolha uma pessoa ou "Outro"' }),
      ...PEOPLE.map(([id, n]) => h('option', { value: id, text: n })), h('option', { value: '__other', text: 'Outro (texto livre)' }));
    sel.value = val;
    const free = h('input', { placeholder: 'Texto da opção', maxlength: '60', style: 'display:none;margin-top:6px' });
    sel.addEventListener('change', () => { free.style.display = sel.value === '__other' ? '' : 'none'; });
    const rm = h('button', { type: 'button', class: 'ghost sm', text: 'Remover', onclick: () => row.remove() });
    const row = h('div', { class: 'optrow' }, h('div', {}, sel, free), rm);
    row._get = () => sel.value === '__other' ? (free.value.trim() ? { label: free.value.trim(), person: null } : null)
      : sel.value ? { label: NAME[sel.value], person: sel.value } : null;
    opts.append(row);
  }
  addOpt(); addOpt();
  const allBtn = h('button', { type: 'button', class: 'ghost sm', text: `Adicionar as ${PEOPLE.length} pessoas`, onclick: () => { opts.replaceChildren(); PEOPLE.forEach(([id]) => addOpt(id)); } });
  const save = h('button', { type: 'submit', class: 'hot', text: 'Criar votação' });
  const form = h('form', {
    class: 'box',
    oninput: () => { form.dataset.dirty = '1'; },
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const list = [...opts.children].map(r => r._get()).filter(Boolean);
      const seen = new Set(); const clean = list.filter(o => { const k = o.person || o.label.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
      if (!title.value.trim()) return (err.textContent = 'Dê um título.');
      if (clean.length < 2) return (err.textContent = 'Coloque pelo menos 2 opções.');
      const options = clean.map((o, i) => ({ id: 'o' + i, label: o.label, person: o.person }));
      save.disabled = true;
      try {
        await setDoc(doc(collection(db, 'polls')), {
          title: title.value.trim(), desc: desc.value.trim(), options, optionIds: options.map(o => o.id),
          blocked: options.map(o => o.person).filter(Boolean), open: true, showResults: false, createdBy: UID, createdAt: serverTimestamp()
        });
        delete form.dataset.dirty; title.value = ''; desc.value = ''; opts.replaceChildren(); addOpt(); addOpt();
        err.textContent = ''; save.disabled = false; save.textContent = 'Criada! Criar outra';
      } catch (x) { err.textContent = errMsg(x); save.disabled = false; }
    }
  },
    h('h2', { text: 'Nova votação', style: 'margin-bottom:16px' }),
    h('div', { class: 'field' }, h('label', { for: 'pt', text: 'Título' }), title),
    h('div', { class: 'field' }, h('label', { for: 'pd', text: 'Descrição' }), desc),
    h('label', { text: 'Opções (viram os cartões)' }), opts,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 18px' }, h('button', { type: 'button', class: 'ghost sm', text: '+ Opção', onclick: () => addOpt() }), allBtn),
    h('p', { class: 'note', text: 'Quem for escolhido como opção não consegue votar nesta votação. Depois de criar, toque em "Editar nome e cartões" para mudar cor, ícone, foto e texto de cada cartão.' }),
    save, err);
  return form;
}

function adminPollCard(p, S) {
  const el = h('section', { class: 'box', style: 'margin-top:18px' });
  const resBox = h('div', {}, h('p', { class: 'note', text: 'Carregando votos…' }));
  const u = onSnapshot(collection(db, 'polls', p.id, 'votes'), (s) => {
    const votes = s.docs.map(d => ({ id: d.id, ...d.data() }));
    const total = votes.length;
    const eligible = PEOPLE.filter(([id]) => !p.blocked.includes(id));
    const notYet = eligible.filter(([id]) => !votes.some(v => v.id === id)).map(x => x[1]);
    const ranked = [...p.options].map(o => ({ o, vs: votes.filter(v => v.option === o.id) })).sort((a, b) => b.vs.length - a.vs.length);
    resBox.replaceChildren(
      h('p', { class: 'note', text: `${total} de ${eligible.length} votos possíveis.` }),
      ...ranked.map(({ o, vs }) => {
        const pct = total ? Math.round(vs.length * 100 / total) : 0;
        return h('div', { style: 'margin:10px 0' },
          h('div', { class: 'cnt', style: 'color:var(--ink)' }, h('b', { text: o.label }), h('span', { text: `${vs.length} · ${pct}%` })),
          h('div', { class: 'bar', style: 'margin:4px 0' }, h('b', { style: `width:${pct}%` })),
          vs.length ? h('div', { class: 'note', text: 'Votaram: ' + vs.map(v => v.name).join(', ') }) : null);
      }),
      notYet.length ? h('p', { class: 'note', text: 'Ainda não votaram: ' + notYet.join(', ') }) : h('p', { class: 'note', text: 'Todo mundo que podia já votou.' }));
  }, () => resBox.replaceChildren(h('p', { class: 'note', text: 'Não deu para carregar os votos.' })));
  tabSubs.add(u);
  const tOpen = h('button', { class: 'sm ' + (p.open ? 'ghost' : 'main'), text: p.open ? 'Encerrar' : 'Reabrir' });
  tOpen.onclick = act(tOpen, () => updateDoc(doc(db, 'polls', p.id), { open: !p.open }));
  const tRes = h('button', { class: 'ghost sm', text: p.showResults ? 'Esconder resultado' : 'Mostrar resultado pra galera' });
  tRes.onclick = act(tRes, () => updateDoc(doc(db, 'polls', p.id), { showResults: !p.showResults }));
  const edit = h('button', { class: 'ghost sm', text: openEditors.has(p.id) ? 'Fechar editor' : 'Editar nome e cartões' });
  const editSlot = h('div');
  const openEditor = () => { editSlot.replaceChildren(pollEditor(p)); edit.textContent = 'Fechar editor'; };
  edit.onclick = () => {
    if (openEditors.has(p.id)) { openEditors.delete(p.id); hubRender(); }
    else { openEditors.add(p.id); openEditor(); }
  };
  if (openEditors.has(p.id)) openEditor();
  const del = h('button', { class: 'danger sm', text: 'Apagar' });
  let armed = false;
  del.onclick = async () => {
    if (!armed) { armed = true; del.textContent = 'Toque de novo pra apagar'; setTimeout(() => { armed = false; del.textContent = 'Apagar'; }, 4000); return; }
    del.disabled = true;
    try { await deleteDoc(doc(db, 'polls', p.id)); } catch (e) { del.textContent = errMsg(e); }
  };
  el.append(
    h('div', { class: 'poll-head' }, h('h3', { text: p.title }),
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, h('span', { class: 'pill ' + (p.open ? 'blue' : ''), text: p.open ? 'Aberta' : 'Encerrada' }), p.showResults ? h('span', { class: 'pill ok', text: 'Resultado visível' }) : null)),
    p.blocked.length ? h('p', { class: 'note', style: 'margin:4px 0', text: 'Não votam (estão na votação): ' + p.blocked.map(id => NAME[id] || id).join(', ') }) : null,
    resBox,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px' }, edit, tOpen, tRes, del),
    editSlot);
  return el;
}

// ---------- Editor de nome e cartões de uma votação ----------
function pollEditor(p) {
  const draft = p.options.map(o => ({ ...o }));
  const title = h('input', { maxlength: '120', value: p.title, 'aria-label': 'Nome da votação' });
  const desc = h('textarea', { maxlength: '400', placeholder: 'Opcional', 'aria-label': 'Descrição' });
  desc.value = p.desc || '';
  const err = h('div', { class: 'err', role: 'alert' });
  const mark = () => { form.dataset.dirty = '1'; };

  function optionRow(o) {
    const prev = h('div', { class: 'opt' });
    const paint = () => { const f = cardFace(o); prev.className = 'opt' + cardClass(o); prev.style.setProperty('--c', f.color); prev.replaceChildren(...f.kids); };
    const label = h('input', { maxlength: '60', value: o.label, 'aria-label': 'Texto do cartão' });
    label.addEventListener('input', () => { o.label = label.value; paint(); });
    const sub = h('input', { maxlength: '40', value: o.sub || '', placeholder: 'Ex.: "o eterno atrasado"', 'aria-label': 'Subtítulo' });
    sub.addEventListener('input', () => { o.sub = sub.value; paint(); });
    const icon = h('input', { maxlength: '8', value: o.icon || '', placeholder: 'Emoji ou até 2 letras (vazio = iniciais)', 'aria-label': 'Ícone' });
    icon.addEventListener('input', () => { o.icon = icon.value; paint(); });

    const swBtns = [];
    const pickColor = (c) => { o.color = c; for (const b of swBtns) b.setAttribute('aria-pressed', String(b._c === (c || ''))); custom.value = c || '#888888'; paint(); mark(); };
    const auto = h('button', { type: 'button', class: 'sw auto', title: 'Cor automática', 'aria-label': 'Cor automática', onclick: () => pickColor(null) });
    auto._c = ''; swBtns.push(auto);
    for (const c of COLORS) { const b = h('button', { type: 'button', class: 'sw', style: `background:${c}`, 'aria-label': `Cor ${c}`, onclick: () => pickColor(c) }); b._c = c; swBtns.push(b); }
    const custom = h('input', { type: 'color', 'aria-label': 'Outra cor', value: okColor(o.color) ? o.color : '#888888' });
    custom.addEventListener('input', () => pickColor(custom.value.toLowerCase()));
    for (const b of swBtns) b.setAttribute('aria-pressed', String(b._c === (okColor(o.color) ? o.color : '')));

    const file = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
    const rmPhoto = h('button', { type: 'button', class: 'ghost sm', text: 'Tirar foto', style: okImg(o.img) ? '' : 'display:none' });
    const addPhoto = h('button', { type: 'button', class: 'ghost sm', text: okImg(o.img) ? 'Trocar foto' : 'Colocar foto', onclick: () => { mark(); file.click(); } });
    file.addEventListener('change', async () => {
      const f = file.files[0]; file.value = ''; if (!f) return;
      addPhoto.disabled = true; addPhoto.textContent = 'Carregando…';
      try { o.img = await toThumb(f); rmPhoto.style.display = ''; mark(); }
      catch { err.textContent = 'Não deu para usar essa imagem. Tente uma foto JPG ou PNG.'; }
      addPhoto.disabled = false; addPhoto.textContent = okImg(o.img) ? 'Trocar foto' : 'Colocar foto'; paint();
    });
    rmPhoto.onclick = () => { o.img = null; rmPhoto.style.display = 'none'; addPhoto.textContent = 'Colocar foto'; paint(); mark(); };

    paint();
    return h('div', { class: 'cardedit' },
      h('div', {}, prev, o.person ? h('p', { class: 'note', style: 'margin:6px 0 0', text: `Pessoa: ${NAME[o.person] || o.person}` }) : null),
      h('div', {},
        h('div', { class: 'grid2' }, h('div', {}, h('div', { class: 'mini', text: 'Texto' }), label), h('div', {}, h('div', { class: 'mini', text: 'Subtítulo' }), sub)),
        h('div', { class: 'mini', text: 'Ícone' }), icon,
        h('div', { class: 'mini', text: 'Cor' }), h('div', { class: 'swatches' }, swBtns, custom),
        h('div', { class: 'mini', text: 'Foto (substitui o ícone)' }), h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, addPhoto, rmPhoto, file)));
  }

  const save = h('button', { type: 'submit', class: 'hot', text: 'Salvar alterações' });
  const cancel = h('button', { type: 'button', class: 'ghost', text: 'Cancelar', onclick: () => { openEditors.delete(p.id); delete form.dataset.dirty; hubRender(); } });
  const form = h('form', {
    class: 'editbox', oninput: mark,
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const t = cleanText(title.value, 120);
      if (!t) return (err.textContent = 'A votação precisa de um nome.');
      const options = [];
      for (const o of draft) {
        const label = cleanText(o.label, 60);
        if (!label) return (err.textContent = 'Todo cartão precisa de um texto.');
        const out = { id: o.id, label, person: o.person ?? null };
        const sub = cleanText(o.sub, 40); if (sub) out.sub = sub;
        const icon = cleanText(o.icon, 8); if (icon) out.icon = icon;
        if (okColor(o.color)) out.color = o.color.toLowerCase();
        if (okImg(o.img)) out.img = o.img;
        options.push(out);
      }
      if (JSON.stringify(options).length > 800000) return (err.textContent = 'Fotos demais nesta votação. Tire algumas e tente de novo.');
      save.disabled = true; save.textContent = 'Salvando…';
      try {
        await updateDoc(doc(db, 'polls', p.id), { title: t, desc: cleanText(desc.value, 400), options });
        openEditors.delete(p.id); delete form.dataset.dirty; hubRender();
      } catch (x) { err.textContent = errMsg(x); save.disabled = false; save.textContent = 'Salvar alterações'; }
    }
  },
    h('h3', { text: 'Editar votação', style: 'margin:10px 0 14px' }),
    h('div', { class: 'field' }, h('label', { text: 'Nome da votação' }), title),
    h('div', { class: 'field' }, h('label', { text: 'Descrição' }), desc),
    h('label', { text: 'Cartões' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'O cartão da esquerda mostra como vai aparecer pra galera. Mudar o visual não mexe nos votos que já foram dados.' }),
    ...draft.map(optionRow),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:14px' }, save, cancel), err);
  return form;
}

// ---------- Convite e participantes ----------
function inviteTab(S, me) {
  const code = S.invite?.code;
  const wrap = h('div');
  const linkBox = h('div', { class: 'box' }, h('h2', { text: 'Link de convite', style: 'margin-bottom:8px' }));
  if (code) {
    const link = inviteLink(code);
    const copy = h('button', { class: 'main sm', text: 'Copiar link', onclick: async () => { try { await navigator.clipboard.writeText(link); copy.textContent = 'Copiado!'; } catch { copy.textContent = 'Selecione e copie'; } } });
    linkBox.append(
      h('p', { class: 'note', style: 'margin-top:0', text: 'Só quem abrir este link consegue pedir acesso. Mande só para os participantes. Quem já foi liberado entra pelo endereço normal, sem o link.' }),
      h('span', { class: 'mono', text: link }));
    const acts = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, copy);
    if (me.owner) {
      const rot = h('button', { class: 'danger sm', text: 'Trocar link (o antigo para de funcionar)' });
      let armed = false;
      rot.onclick = async () => {
        if (!armed) { armed = true; rot.textContent = 'Toque de novo para trocar'; setTimeout(() => { armed = false; rot.textContent = 'Trocar link (o antigo para de funcionar)'; }, 4000); return; }
        rot.disabled = true;
        try {
          const nc = newCode(), b = writeBatch(db);
          b.set(doc(db, 'invites', nc), { people: NAME, at: serverTimestamp() });
          b.set(doc(db, 'config', 'invite'), { code: nc, at: serverTimestamp() });
          b.delete(doc(db, 'invites', code));
          await b.commit();
        } catch (e) { rot.textContent = errMsg(e); rot.disabled = false; }
      };
      acts.append(rot);
    }
    linkBox.append(acts);
  } else {
    linkBox.append(h('p', { class: 'note', style: 'margin-top:0', text: me.owner ? 'Cadastre os participantes abaixo e salve: o link é criado na hora.' : 'O dono ainda não criou o link.' }));
  }
  wrap.append(linkBox);
  if (!me.owner) return wrap;

  const ta = h('textarea', { id: 'pp', rows: '12', style: 'min-height:240px', placeholder: 'Um nome por linha' });
  ta.value = PEOPLE.map(p => p[1]).join('\n');
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { type: 'submit', class: 'hot', text: code ? 'Salvar participantes' : 'Salvar e criar link' });
  const form = h('form', {
    class: 'box', style: 'margin-top:18px', oninput: () => { form.dataset.dirty = '1'; },
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const map = {};
      for (const line of ta.value.split('\n')) {
        const n = cleanText(line, 30); if (!n) continue;
        const id = slug(n);
        if (!id) return (err.textContent = `"${n}" precisa ter pelo menos uma letra ou número.`);
        if (map[id]) return (err.textContent = `"${n}" e "${map[id]}" ficam iguais. Diferencie um deles (ex.: "${n} 2").`);
        map[id] = n;
      }
      const n = Object.keys(map).length;
      if (n < 2) return (err.textContent = 'Coloque pelo menos 2 participantes.');
      if (n > 60) return (err.textContent = 'No máximo 60 participantes.');
      save.disabled = true;
      try {
        if (code) await setDoc(doc(db, 'invites', code), { people: map, at: serverTimestamp() });
        else {
          const nc = newCode(), b = writeBatch(db);
          b.set(doc(db, 'invites', nc), { people: map, at: serverTimestamp() });
          b.set(doc(db, 'config', 'invite'), { code: nc, at: serverTimestamp() });
          await b.commit();
        }
        delete form.dataset.dirty; save.textContent = 'Salvo!'; hubRender();
      } catch (x) { err.textContent = errMsg(x); save.disabled = false; }
    }
  },
    h('h2', { text: 'Participantes', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Um nome por linha. É essa lista que aparece para escolher na hora de pedir acesso e para montar as votações. Tirar alguém daqui não revoga o aparelho dele: use a aba Aparelhos liberados para isso.' }),
    h('div', { class: 'field' }, h('label', { for: 'pp', text: `Nomes (${PEOPLE.length})` }), ta),
    save, err);
  wrap.append(form);
  return wrap;
}

// ---------- Nome da competição ----------
function siteTab() {
  const name = h('input', { id: 'sn', maxlength: '60', value: SITE.name });
  const preview = h('div', { class: 'brand', style: 'margin:4px 0 18px' }, h('i', { text: '✓' }), h('span', { text: SITE.name }));
  name.addEventListener('input', () => { preview.lastChild.textContent = cleanText(name.value, 60) || DEFAULT_NAME; });
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { type: 'submit', class: 'main', text: 'Salvar nome' });
  const store = async (n) => {
    save.disabled = true; err.textContent = '';
    try {
      await setDoc(doc(db, 'config', 'site'), { name: n, updatedBy: UID, at: serverTimestamp() });
      delete form.dataset.dirty; save.textContent = 'Salvo!'; setTimeout(() => { save.textContent = 'Salvar nome'; }, 2000);
    } catch (x) { err.textContent = errMsg(x); }
    save.disabled = false;
  };
  const reset = h('button', { type: 'button', class: 'ghost', text: 'Voltar ao padrão', onclick: () => { name.value = DEFAULT_NAME; preview.lastChild.textContent = DEFAULT_NAME; store(DEFAULT_NAME); } });
  const form = h('form', {
    class: 'box', oninput: () => { form.dataset.dirty = '1'; },
    onsubmit: (e) => { e.preventDefault(); const n = cleanText(name.value, 60); if (!n) return (err.textContent = 'Digite um nome.'); store(n); }
  },
    h('h2', { text: 'Nome da competição', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Aparece no topo do site e na aba do navegador, pra todo mundo. Qualquer admin pode mudar.' }),
    h('div', { class: 'field' }, h('label', { for: 'sn', text: 'Nome' }), name),
    h('div', { class: 'mini', text: 'Prévia' }), preview,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, save, reset), err);
  return form;
}

// ---------- Admins (só dono) ----------
function adminsTab(S) {
  const code = h('input', { id: 'ac', placeholder: 'Código do aparelho (a pessoa vê em /#admin)', autocomplete: 'off' });
  const label = h('input', { id: 'al', placeholder: 'Nome da pessoa', maxlength: '40' });
  const owner = h('input', { type: 'checkbox', id: 'ao', style: 'width:auto;min-height:0' });
  const err = h('div', { class: 'err', role: 'alert' });
  const add = h('button', { class: 'main', type: 'submit', text: 'Dar permissão' });
  const form = h('form', {
    class: 'box', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const c = code.value.trim();
      if (!/^[A-Za-z0-9]{20,40}$/.test(c)) return (err.textContent = 'Código inválido. Peça para a pessoa copiar o código em /#admin.');
      if (!label.value.trim()) return (err.textContent = 'Coloque um nome para lembrar quem é.');
      add.disabled = true;
      try { await setDoc(doc(db, 'admins', c), { owner: owner.checked, label: label.value.trim(), at: serverTimestamp() }); code.value = ''; label.value = ''; owner.checked = false; }
      catch (x) { err.textContent = errMsg(x); }
      add.disabled = false;
    }
  },
    h('h2', { text: 'Dar permissão de admin', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Admin pode liberar aparelhos, ver as entradas e criar votações. Peça para a pessoa abrir o site com /#admin no fim do endereço e te mandar o código que aparece. Também dá para usar "Tornar admin" na aba Aparelhos.' }),
    h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', { for: 'ac', text: 'Código do aparelho' }), code), h('div', { class: 'field' }, h('label', { for: 'al', text: 'Quem é' }), label)),
    h('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, owner, 'Também é dono (pode dar e tirar permissões)'),
    h('div', { style: 'margin-top:14px' }, add), err);
  const list = h('div', { class: 'box', style: 'margin-top:18px' });
  for (const a of S.admins) {
    const rm = h('button', { class: 'danger sm', text: 'Tirar permissão', disabled: a.id === UID });
    rm.onclick = act(rm, () => deleteDoc(doc(db, 'admins', a.id)));
    list.append(h('div', { class: 'row' },
      h('div', { class: 'info' }, h('div', { class: 'big' }, a.label || '—', h('span', { class: 'pill ' + (a.owner ? 'warn' : 'blue'), style: 'margin-left:8px', text: a.owner ? 'dono' : 'admin' }), a.id === UID ? h('span', { class: 'pill', style: 'margin-left:6px', text: 'você' }) : null),
        h('div', { class: 'note', text: `adicionado ${when(a.at)}` })),
      h('div', { class: 'acts' }, rm)));
  }
  return h('div', {}, form, list);
}

// ---------- Telefones vinculados (só dono) ----------
function phonesTab(S) {
  const box = h('div', { class: 'box' }, h('p', { class: 'note', style: 'margin-top:0', text: 'O primeiro aparelho liberado de cada nome fixa o número. Depois disso, só entra com aquele nome quem informar o mesmo número. Desvincule só se a pessoa trocou de número de verdade.' }));
  for (const [id, n] of PEOPLE) {
    const b = S.names[id];
    let un = null;
    if (b) {
      un = h('button', { class: 'danger sm', text: 'Desvincular número' });
      let armed = false;
      un.onclick = async () => {
        if (!armed) { armed = true; un.textContent = 'Confirmar?'; setTimeout(() => { armed = false; un.textContent = 'Desvincular número'; }, 4000); return; }
        un.disabled = true; try { await deleteDoc(doc(db, 'names', id)); } catch (e) { un.textContent = errMsg(e); }
      };
    }
    box.append(h('div', { class: 'row' }, h('div', { class: 'info' }, h('div', { class: 'big', text: n }), h('div', { class: 'note', text: b ? fmtPhone(b.phone) : 'Nenhum número vinculado ainda' })), h('div', { class: 'acts' }, un)));
  }
  return box;
}
