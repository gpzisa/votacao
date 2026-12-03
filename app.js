// Votação — app (eleitor + painel de admin em #admin)
// Segurança: tudo é validado nas regras do Firestore; aqui é só a interface.
// Todo texto vindo do banco entra com textContent (sem innerHTML) para evitar XSS.
import { firebaseConfig } from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged, connectAuthEmulator } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  onSnapshot, query, orderBy, writeBatch, serverTimestamp, Timestamp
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
  const base = o.byName || o.label;
  const color = okColor(o.color) ? o.color : colorFor(base);
  const icon = cleanText(o.icon, 8) || (o.byName ? initials(o.byName) : '');
  const ini = h('span', { class: 'ini' + ([...icon].length > 2 ? ' long' : ''), style: `background:${color}` });
  if (okImg(o.img)) ini.append(h('img', { src: o.img, alt: '' }));
  else ini.textContent = icon || initials(o.label);
  const lbl = h('span', { class: 'lbl' }, h('span', { class: o.byName ? 'q' : null, text: o.label }),
    o.byName ? h('span', { class: 'sub', text: `— ${o.byName}` }) : null,
    o.sub ? h('span', { class: 'sub', text: o.sub }) : null);
  return { color, kids: [ini, lbl] };
}
function cardClass(o) { return (okColor(o.color) ? ' tint' : '') + (o.byName ? ' quote' : ''); }

// ---------- Prazo das votações ----------
const tsMs = (t) => t?.toMillis ? t.toMillis() : (typeof t?.seconds === 'number' ? t.seconds * 1000 : null);
const timeUp = (p) => { const ms = tsMs(p.closesAt); return ms != null && ms <= Date.now(); };
const isEnded = (p) => !p.open || timeUp(p);
function leftText(p) {
  const ms = tsMs(p.closesAt); if (ms == null) return '';
  const d = ms - Date.now();
  if (d <= 0) return 'Tempo esgotado';
  const m = Math.ceil(d / 60000);
  if (m < 60) return `Termina em ${m} min`;
  const hh = Math.floor(m / 60), mm = m % 60;
  if (hh < 48) return `Termina em ${hh}h${mm ? String(mm).padStart(2, '0') : ''}`;
  return `Termina ${new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
}
const toLocalInput = (ms) => { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocalInput = (v) => (v ? new Date(v).getTime() : NaN);   // "AAAA-MM-DDTHH:MM" = horário local
function deadlineInput(id, ms) {
  return h('input', { id, type: 'datetime-local', value: toLocalInput(ms) });
}
function readDeadline(inp, err) {
  const ms = fromLocalInput(inp.value);
  if (!Number.isFinite(ms)) { err.textContent = 'Escolha a data e a hora em que a votação termina.'; return null; }
  if (ms < Date.now() + 5 * 60000) { err.textContent = 'O prazo precisa ser pelo menos 5 minutos no futuro.'; return null; }
  return Timestamp.fromMillis(ms);
}
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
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
function clearSubs() { for (const u of subs) u(); subs.clear(); clearTabSubs(); clearVoteSubs(); tourPaint = null; }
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
const byOrder = (a, b) => ((tsMs(b.data().createdAt) || 9e15) - (tsMs(a.data().createdAt) || 9e15)) || ((a.data().seq || 0) - (b.data().seq || 0));
function pollsView(m) {
  for (const u of pollSubs.values()) u(); pollSubs = new Map();
  const list = h('div', {}, h('div', { class: 'spin' }));
  const bracket = h('div');
  show(h('h1', { text: 'Votações' }), h('p', { class: 'lead', text: `Toque no cartão para escolher e confirme. O voto é único e não pode ser mudado.` }), bracket, list);
  const cards = new Map();
  const tick = setInterval(() => { for (const c of cards.values()) c.tick(); }, 30000);
  subs.add(() => clearInterval(tick));
  listen(doc(db, 'tournament', 'main'), (s) => bracket.replaceChildren(s.exists() ? bracketView(s.data(), false) : ''));
  listen(query(collection(db, 'polls'), orderBy('createdAt', 'desc')), (snap) => {
    const ids = new Set(snap.docs.map(d => d.id));
    for (const [id, u] of pollSubs) if (!ids.has(id)) { u(); pollSubs.delete(id); cards.delete(id); }
    if (snap.empty) { list.replaceChildren(h('div', { class: 'empty', text: 'Nenhuma votação aberta ainda. Fica de olho!' })); return; }
    list.replaceChildren(...[...snap.docs].sort(byOrder).map(d => {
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
    const ended = isEnded(poll);
    const canVote = !ended && !inPoll && myVote === null;
    const total = votes?.length || 0;
    const count = (oid) => votes ? votes.filter(v => v.option === oid).length : 0;
    const status = ended ? h('span', { class: 'pill', text: 'Encerrada' })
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
      h('div', { class: 'poll-head' }, h('h2', { text: poll.title }), h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, status, poll.closesAt && !ended ? h('span', { class: 'pill warn', text: leftText(poll) }) : null)),
      poll.desc ? h('p', { class: 'note', style: 'margin:4px 0 0', text: poll.desc }) : null,
      inPoll ? h('div', { class: 'banner', text: poll.kind ? 'Uma das frases aqui é sua, então você não vota neste. É pra ficar justo!' : 'Você é uma das opções desta votação, então não pode votar nela. É pra ficar justo!' }) : null,
      myVote ? h('div', { class: 'banner ok', text: `Voto registrado em ${short(poll.options.find(o => o.id === myVote.option)?.label || '—')}.` }) : null,
      h('div', { class: 'opts' + (poll.kind ? ' quotes' : '') }, opts),
    ];
    if (canVote && picked) {
      const label = poll.options.find(o => o.id === picked)?.label;
      kids.push(h('div', { class: 'confirm' }, h('span', { text: `Votar em ${short(label)}?` }),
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
  return { el, update(p) { poll = p; syncVotes(); render(); }, tick() { if (poll?.closesAt) render(); } };
}
const short = (t, n = 60) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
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
  const S = { requests: [], members: [], names: {}, polls: [], admins: [], invite: null, tour: null };
  let tab = 'pedidos';
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  show(h('h1', { text: 'Painel de admin' }),
    h('p', { class: 'lead', text: me.owner ? 'Você é dono: libera aparelhos, cria votações e dá permissão de admin para outras pessoas.' : 'Você é admin: libera aparelhos, acompanha as entradas e cria votações.' }),
    tabsEl, body);

  const TABS = [['pedidos', 'Pedidos'], ['aparelhos', 'Aparelhos liberados'], ['enquetes', 'Votações'], ['torneio', 'Torneio'], ['convite', 'Convite'], ['competicao', 'Competição'], ...(me.owner ? [['admins', 'Admins'], ['telefones', 'Telefones']] : [])];
  function render() {
    clearTabSubs(); tourPaint = null;
    const pending = S.requests.filter(r => !S.members.some(m => m.id === r.id));
    tabsEl.replaceChildren(...TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; render(); } },
      l, k === 'pedidos' && pending.length ? h('span', { class: 'n', text: pending.length }) : null)));
    const views = { pedidos: () => requestsTab(S, pending, me), aparelhos: () => membersTab(S, me), enquetes: () => pollsTab(S, me), competicao: () => siteTab(), torneio: () => tournamentTab(S, me), convite: () => inviteTab(S, me), admins: () => adminsTab(S), telefones: () => phonesTab(S) };
    body.replaceChildren(views[tab]());
  }
  // Não re-renderiza enquanto o admin está editando algum formulário
  const safeRender = () => { if (body.querySelector('form[data-dirty]')) return; render(); };
  hubRender = render;
  listen(collection(db, 'requests'), s => { S.requests = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(collection(db, 'members'), s => { S.members = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(collection(db, 'names'), s => { S.names = Object.fromEntries(s.docs.map(d => [d.id, d.data()])); safeRender(); });
  listen(query(collection(db, 'polls'), orderBy('createdAt', 'desc')), s => { S.polls = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(TOUR, s => { S.tour = s.exists() ? s.data() : null; safeRender(); });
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
  let dlRow = null;
  if (p.closesAt) {
    const inp = deadlineInput('dl-' + p.id, tsMs(p.closesAt));
    const derr = h('span', { class: 'err', style: 'margin:0' });
    const set = h('button', { type: 'button', class: 'ghost sm', text: 'Mudar prazo' });
    set.onclick = async () => { derr.textContent = ''; const ts = readDeadline(inp, derr); if (!ts) return; set.disabled = true; try { await updateDoc(doc(db, 'polls', p.id), { closesAt: ts }); inp.closest('form')?.removeAttribute('data-dirty'); hubRender(); } catch (e) { derr.textContent = errMsg(e); set.disabled = false; } };
    dlRow = h('form', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px', oninput: (e) => { e.currentTarget.dataset.dirty = '1'; }, onsubmit: (e) => e.preventDefault() },
      h('span', { class: 'note', text: `${leftText(p)} ·` }), h('div', { style: 'flex:0 1 230px' }, inp), set, derr);
  }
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
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, h('span', { class: 'pill ' + (isEnded(p) ? '' : 'blue'), text: isEnded(p) ? 'Encerrada' : 'Aberta' }), p.showResults ? h('span', { class: 'pill ok', text: 'Resultado visível' }) : null)),
    p.blocked.length ? h('p', { class: 'note', style: 'margin:4px 0', text: 'Não votam (estão na votação): ' + p.blocked.map(id => NAME[id] || id).join(', ') }) : null,
    resBox, dlRow,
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
    const label = h('input', { maxlength: o.byName ? '200' : '60', value: o.label, 'aria-label': 'Texto do cartão' });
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
        const label = cleanText(o.label, o.byName ? 200 : 60);
        if (!label) return (err.textContent = 'Todo cartão precisa de um texto.');
        const out = { id: o.id, label, person: o.person ?? null };
        if (o.by !== undefined) out.by = o.by; if (o.byName) out.byName = o.byName;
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

// =====================================================================
//                    TORNEIO DE FRASES (cards + mata-mata)
// =====================================================================
const TOUR = doc(db, 'tournament', 'main');
const VOTES = new Map();          // pollId -> [{id(nome), option}]
const voteSubs = new Map();       // pollId -> unsubscribe
let tourPaint = null;             // redesenha a aba Torneio quando chegam votos
function watchVotes(pollId) {
  if (voteSubs.has(pollId)) return;
  const u = onSnapshot(collection(db, 'polls', pollId, 'votes'), (s) => {
    VOTES.set(pollId, s.docs.map(d => ({ id: d.id, option: d.data().option })));
    tourPaint?.();
  }, () => {});
  voteSubs.set(pollId, u);
}
function clearVoteSubs() { for (const u of voteSubs.values()) u(); voteSubs.clear(); VOTES.clear(); }

// "Nome: frase" ou "Nome - frase", uma por linha
function parsePhrases(text) {
  const items = [], errors = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim(); if (!line) return;
    const m = line.match(/^(.{1,40}?)\s*[:\-–—]\s*(.+)$/);
    if (!m) { errors.push(`Linha ${i + 1}: use "Nome: frase".`); return; }
    const who = cleanText(m[1], 40), phrase = cleanText(m[2].replace(/^["“”']+|["“”']+$/g, ''), 200);
    if (!phrase) { errors.push(`Linha ${i + 1}: falta a frase.`); return; }
    const id = slug(who);
    const by = NAME[id] ? id : null;
    items.push({ text: phrase, by, byName: by ? NAME[id] : who, key: by || 'x-' + id });
  });
  return { items, errors };
}

// Divide em cards de 4 a 5 frases, sem a mesma pessoa duas vezes no mesmo card
function groupPhrases(items) {
  const n = items.length;
  const g = Math.max(1, Math.ceil(n / 5));
  const sizes = Array.from({ length: g }, (_, i) => Math.floor(n / g) + (i < n % g ? 1 : 0));
  const count = {}; for (const it of items) count[it.key] = (count[it.key] || 0) + 1;
  const worst = Object.entries(count).find(([, c]) => c > g);
  if (worst) {
    const it = items.find(x => x.key === worst[0]);
    return { error: `${it.byName} tem ${worst[1]} frases, mas só vão existir ${g} cards. Cada card só pode ter uma frase de cada pessoa: tire frases dessa pessoa ou coloque mais frases no total.` };
  }
  for (let attempt = 0; attempt < 800; attempt++) {
    const groups = sizes.map(() => []);
    // quem tem mais frases entra primeiro; empates em ordem aleatória
    const order = shuffle(items).sort((a, b) => count[b.key] - count[a.key]);
    let ok = true;
    for (const it of order) {
      const free = shuffle(groups.map((gr, i) => i)).filter(i => groups[i].length < sizes[i] && !groups[i].some(x => x.key === it.key))
        .sort((a, b) => (groups[a].length / sizes[a]) - (groups[b].length / sizes[b]));
      if (!free.length) { ok = false; break; }
      groups[free[0]].push(it);
    }
    if (ok) return { groups: groups.map(shuffle) };
  }
  return { error: 'Não consegui separar sem repetir pessoa no mesmo card. Embaralhe de novo ou mude algumas frases.' };
}

const optFromEntry = (e, i) => ({ id: 'o' + i, label: e.text, person: null, by: e.by || null, byName: e.byName || '' });
const blockedOf = (entries) => [...new Set(entries.map(e => e.by).filter(Boolean))];
function phrasePoll(title, desc, entries, closesAt, seq, kind) {
  const options = entries.map(optFromEntry);
  return { title, desc, options, optionIds: options.map(o => o.id), blocked: blockedOf(entries), open: true, showResults: false,
    kind, closesAt, seq, createdBy: UID, createdAt: serverTimestamp() };
}
const entryOf = (p, o) => ({ text: o.label, by: o.by || null, byName: o.byName || '', card: p.id });
function tally(p) {
  const vs = VOTES.get(p.id) || [];
  return p.options.map((o, i) => ({ o, i, n: vs.filter(v => v.option === o.id).length })).sort((a, b) => b.n - a.n || a.i - b.i);
}
// Quem passa de um card: as 2 mais votadas; empate na vaga = admin escolhe
function cardResult(p, picks) {
  const t = tally(p);
  if (t.length <= 2) return { winners: t, tied: [], need: 0 };
  const thr = t[1].n;
  const above = t.filter(x => x.n > thr), at = t.filter(x => x.n === thr);
  const need = 2 - above.length;
  if (at.length === need) return { winners: [...above, ...at], tied: [], need: 0 };
  const chosen = (picks?.[p.id] || []).map(id => at.find(x => x.o.id === id)).filter(Boolean);
  if (chosen.length === need) return { winners: [...above, ...chosen], tied: at, need: 0, picked: true };
  return { winners: above, tied: at, need };
}
const roundName = (matches) => ({ 1: 'Final', 2: 'Semifinal', 4: 'Quartas de final', 8: 'Oitavas de final' }[matches] || `Fase de ${matches * 2}`);

// Chave da 1ª fase: completa até potência de 2 com "passa direto" (sorteado)
function firstRound(entries) {
  const n = entries.length; let P = 1; while (P < n) P *= 2;
  const byes = P - n;
  const bad = (a, b, strict) => b && (a.card === b.card || (strict && a.by && a.by === b.by));
  for (const strict of [true, false]) {
    for (let k = 0; k < 3000; k++) {
      const s = shuffle(entries), matches = [];
      for (let i = 0; i < byes; i++) matches.push({ a: s[i], b: null });
      const rest = s.slice(byes);
      let ok = true;
      for (let i = 0; i < rest.length; i += 2) { if (bad(rest[i], rest[i + 1], strict)) { ok = false; break; } matches.push({ a: rest[i], b: rest[i + 1] }); }
      if (ok) return spreadByes(matches);
    }
  }
  return spreadByes([...Array(byes)].map((_, i) => ({ a: entries[i], b: null })).concat(pairUp(entries.slice(byes))));
}
const pairUp = (l) => { const r = []; for (let i = 0; i < l.length; i += 2) r.push({ a: l[i], b: l[i + 1] }); return r; };
// Espalha os "passa direto" para não se enfrentarem logo na fase seguinte
function spreadByes(matches) {
  const byes = shuffle(matches.filter(m => !m.b)), real = shuffle(matches.filter(m => m.b)), out = [];
  while (byes.length || real.length) { if (byes.length) out.push(byes.pop()); if (real.length) out.push(real.pop()); }
  return out;
}
function matchWinner(m, polls) {
  if (m.winner) return m.winner;
  if (!m.b) return 'a';
  const p = polls.find(x => x.id === m.poll);
  if (!p || !isEnded(p)) return null;
  const vs = VOTES.get(p.id) || [];
  const na = vs.filter(v => v.option === 'o0').length, nb = vs.filter(v => v.option === 'o1').length;
  return na === nb ? null : (na > nb ? 'a' : 'b');
}

// Chave do mata-mata (galera e admin veem)
function bracketView(t, admin) {
  if (!t.rounds?.length) return '';
  const box = h('section', { class: 'box', style: 'margin-bottom:28px' });
  box.append(h('div', { class: 'poll-head' }, h('h2', { text: 'Mata-mata' }), t.champion ? h('span', { class: 'pill ok', text: 'Terminou' }) : h('span', { class: 'pill blue', text: t.rounds[t.rounds.length - 1].name })));
  if (t.champion) box.append(h('div', { class: 'champ' }, h('div', { class: 'mini', text: 'Frase campeã' }), h('div', { class: 'big', text: `“${t.champion.text}”` }), h('div', { class: 'note', text: `— ${t.champion.byName}` })));
  for (const r of [...t.rounds].reverse()) {
    box.append(h('h3', { text: r.name, style: 'margin:18px 0 8px' }));
    for (const m of r.matches) {
      const line = (e, side) => e ? h('div', { class: 'duel' + (m.winner === side ? ' win' : '') }, h('span', { text: `“${short(e.text, 90)}”` }), h('span', { class: 'note', text: ` — ${e.byName}` })) : null;
      box.append(h('div', { class: 'match' }, line(m.a, 'a'), m.b ? line(m.b, 'b') : h('div', { class: 'note', text: 'Passou direto (sorteio)' })));
    }
  }
  return box;
}

function tournamentTab(S, me) {
  const t = S.tour;
  const wrap = h('div');
  if (!t) { wrap.append(tourSetupForm()); return wrap; }
  const cards = (t.cards || []).map(id => S.polls.find(p => p.id === id)).filter(Boolean);
  const content = h('div');
  wrap.append(content);
  for (const p of cards) watchVotes(p.id);
  for (const r of t.rounds || []) for (const m of r.matches) if (m.poll) watchVotes(m.poll);
  const paint = () => content.replaceChildren(t.status === 'cards' ? cardsStage(t, cards, S) : knockoutStage(t, S));
  tourPaint = () => { if (content.isConnected && !body_has_dirty()) paint(); };
  paint();
  {
    const reset = h('button', { class: 'danger sm', text: 'Apagar torneio inteiro' });
    let armed = false;
    reset.onclick = async () => {
      if (!armed) { armed = true; reset.textContent = 'Toque de novo: apaga cards, duelos e votos do torneio'; setTimeout(() => { armed = false; reset.textContent = 'Apagar torneio inteiro'; }, 5000); return; }
      reset.disabled = true;
      try {
        const ids = [...(t.cards || []), ...(t.rounds || []).flatMap(r => r.matches.map(m => m.poll).filter(Boolean))];
        const b = writeBatch(db); for (const id of ids) b.delete(doc(db, 'polls', id)); b.delete(TOUR); await b.commit();
      } catch (e) { reset.textContent = errMsg(e); reset.disabled = false; }
    };
    wrap.append(h('div', { style: 'margin-top:24px' }, reset));
  }
  return wrap;
}
const body_has_dirty = () => !!document.querySelector('#app form[data-dirty]');

function tourSetupForm() {
  const ta = h('textarea', { id: 'tf', rows: '12', style: 'min-height:240px', placeholder: 'Vilela: chegou atrasado e ainda reclamou do horário\nBrum: isso aí é só fase\n...' });
  const dl = deadlineInput('td', Date.now() + 24 * 3600e3);
  const err = h('div', { class: 'err', role: 'alert' });
  const preview = h('div');
  let groups = null;
  const shuffleBtn = h('button', { type: 'button', class: 'main', text: 'Embaralhar' });
  const create = h('button', { type: 'submit', class: 'hot', text: 'Criar cards e abrir votação', style: 'display:none' });
  function doShuffle() {
    err.textContent = ''; form.dataset.dirty = '1';
    const { items, errors } = parsePhrases(ta.value);
    if (errors.length) { err.textContent = errors.slice(0, 3).join(' '); return; }
    if (items.length < 4) { err.textContent = 'Coloque pelo menos 4 frases.'; return; }
    const r = groupPhrases(items);
    if (r.error) { err.textContent = r.error; groups = null; preview.replaceChildren(); create.style.display = 'none'; return; }
    groups = r.groups;
    const outsiders = [...new Set(items.filter(i => !i.by).map(i => i.byName))];
    preview.replaceChildren(
      h('p', { class: 'note', text: `${items.length} frases em ${groups.length} card${groups.length > 1 ? 's' : ''}. As 2 mais votadas de cada card vão pro mata-mata (${groups.length * 2} frases).` }),
      outsiders.length ? h('div', { class: 'banner', text: `Não estão na lista de participantes: ${outsiders.join(', ')}. As frases entram, mas essas pessoas não ficam impedidas de votar (não têm acesso mesmo).` }) : '',
      ...groups.map((g, i) => h('div', { class: 'prev' }, h('div', { class: 'mini', text: `Card ${i + 1}` }), ...g.map(e => h('div', { class: 'duel' }, h('span', { text: `“${e.text}”` }), h('span', { class: 'note', text: ` — ${e.byName}` }))))));
    shuffleBtn.textContent = 'Embaralhar de novo';
    create.style.display = '';
  }
  shuffleBtn.onclick = doShuffle;
  const form = h('form', {
    class: 'box', oninput: (e) => { form.dataset.dirty = '1'; if (e.target === ta) { groups = null; create.style.display = 'none'; preview.replaceChildren(); shuffleBtn.textContent = 'Embaralhar'; } },
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!groups) return (err.textContent = 'Embaralhe antes de criar.');
      const closesAt = readDeadline(dl, err); if (!closesAt) return;
      create.disabled = true;
      try {
        const b = writeBatch(db), ids = [];
        groups.forEach((g, i) => {
          const ref = doc(collection(db, 'polls')); ids.push(ref.id);
          b.set(ref, phrasePoll(`Card ${i + 1}`, 'Qual dessas frases é a melhor?', g, closesAt, i + 1, 'card'));
        });
        b.set(TOUR, { status: 'cards', cards: ids, picks: {}, rounds: [], champion: null, createdBy: UID, createdAt: serverTimestamp() });
        await b.commit();
        delete form.dataset.dirty; hubRender();
      } catch (x) { err.textContent = errMsg(x); create.disabled = false; }
    }
  },
    h('h2', { text: 'Novo torneio de frases', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Uma frase por linha, no formato "Nome: frase". O sistema embaralha em cards de 4 ou 5 frases, sem repetir a mesma pessoa no mesmo card. Quem disse uma frase do card não vota nele.' }),
    h('div', { class: 'field' }, h('label', { for: 'tf', text: 'Frases' }), ta),
    h('div', { class: 'field' }, h('label', { for: 'td', text: 'Votação dos cards termina em' }), dl),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px' }, shuffleBtn, create), err, preview);
  return form;
}

function cardsStage(t, cards, S) {
  const box = h('div');
  let allDone = true;
  const qualified = [];
  for (const p of cards) {
    const ended = isEnded(p);
    const r = cardResult(p, t.picks);
    if (!ended || r.need) allDone = false;
    if (ended && !r.need) qualified.push(...r.winners.map(x => entryOf(p, x.o)));
    const winIds = new Set(r.winners.map(x => x.o.id));
    const sec = h('section', { class: 'box', style: 'margin-bottom:14px' },
      h('div', { class: 'poll-head' }, h('h3', { text: p.title }),
        h('span', { class: 'pill ' + (ended ? '' : 'warn'), text: ended ? 'Encerrado' : leftText(p) || 'Aberto' })));
    for (const x of tally(p)) {
      const tiedHere = r.need && r.tied.some(y => y.o.id === x.o.id);
      const row = h('div', { class: 'duel' + (ended && winIds.has(x.o.id) && !r.need ? ' win' : '') + (winIds.has(x.o.id) && r.need ? ' win' : '') },
        h('span', { text: `${x.n} · “${short(x.o.label, 90)}”` }), h('span', { class: 'note', text: ` — ${x.o.byName}` }));
      if (ended && tiedHere) {
        const cur = (t.picks?.[p.id] || []).filter(id => r.tied.some(y => y.o.id === id));
        const chosen = cur.includes(x.o.id);
        const pick = h('button', { class: (chosen ? 'main' : 'ghost') + ' sm', text: chosen ? 'Escolhida ✓ (desmarcar)' : 'Passa esta', style: 'margin-left:8px' });
        pick.onclick = act(pick, () => {
          const next = chosen ? cur.filter(id => id !== x.o.id) : [...cur, x.o.id].slice(-r.need);
          return updateDoc(TOUR, { [`picks.${p.id}`]: next });
        });
        row.append(pick);
      }
      sec.append(row);
    }
    if (ended && r.need) { const got = (t.picks?.[p.id] || []).filter(id => r.tied.some(y => y.o.id === id)).length; sec.append(h('div', { class: 'banner', text: `Empate na vaga: escolha ${r.need === 1 ? 'qual frase passa' : r.need + ' frases que passam'} entre as empatadas${r.need > 1 ? ` (${got} de ${r.need})` : ''}.` })); }
    if (ended && r.picked) {
      const undo = h('button', { class: 'ghost sm', text: 'Refazer escolha do empate', style: 'margin-top:8px' });
      undo.onclick = act(undo, () => updateDoc(TOUR, { [`picks.${p.id}`]: [] }));
      sec.append(undo);
    }
    box.append(sec);
  }
  const dl = deadlineInput('kd', Date.now() + 24 * 3600e3);
  const err = h('div', { class: 'err', role: 'alert' });
  const go = h('button', { type: 'button', class: 'hot', text: 'Começar mata-mata', disabled: !allDone || qualified.length < 2 });
  go.onclick = async () => {
    err.textContent = '';
    const closesAt = readDeadline(dl, err); if (!closesAt) return;
    go.disabled = true;
    try {
      const matches = firstRound(qualified);
      const name = roundName(matches.length);
      const b = writeBatch(db);
      let seq = 1;
      const out = matches.map(m => {
        if (!m.b) return { a: m.a, b: null, poll: null, winner: 'a' };
        const ref = doc(collection(db, 'polls'));
        b.set(ref, phrasePoll(`${name} · Duelo ${seq}`, 'Qual frase é melhor?', [m.a, m.b], closesAt, 100 + seq++, 'duel'));
        return { a: m.a, b: m.b, poll: ref.id, winner: null };
      });
      b.update(TOUR, { status: 'knockout', qualified, rounds: [{ name, matches: out }] });
      await b.commit(); go.closest('form')?.removeAttribute('data-dirty'); hubRender();
    } catch (x) { err.textContent = errMsg(x); go.disabled = false; }
  };
  box.append(h('form', { class: 'box', oninput: (e) => { e.currentTarget.dataset.dirty = '1'; }, onsubmit: (e) => e.preventDefault() },
    h('h3', { text: 'Mata-mata', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: allDone ? `Tudo pronto: ${qualified.length} frases classificadas. Frases do mesmo card não se enfrentam na primeira fase.` : 'O botão libera quando todos os cards acabarem e os empates forem resolvidos.' }),
    h('div', { class: 'field' }, h('label', { for: 'kd', text: 'Votação desta fase termina em' }), dl), go, err));
  return box;
}

function knockoutStage(t, S) {
  const box = h('div');
  if (t.champion) { box.append(bracketView(t, true)); return box; }
  const r = t.rounds[t.rounds.length - 1];
  let ready = true;
  const sec = h('section', { class: 'box', style: 'margin-bottom:14px' }, h('h3', { text: r.name, style: 'margin-bottom:8px' }));
  r.matches.forEach((m, i) => {
    const p = S.polls.find(x => x.id === m.poll);
    const w = matchWinner(m, S.polls);
    if (!w) ready = false;
    const vs = m.poll ? (VOTES.get(m.poll) || []) : [];
    const n = (o) => vs.filter(v => v.option === o).length;
    const mbox = h('div', { class: 'match' });
    if (!m.b) { mbox.append(h('div', { class: 'duel win' }, h('span', { text: `“${short(m.a.text, 90)}”` }), h('span', { class: 'note', text: ` — ${m.a.byName} · passou direto` }))); sec.append(mbox); return; }
    const ended = p ? isEnded(p) : true;
    mbox.append(h('div', { class: 'mini', text: `Duelo ${i + 1} · ${ended ? 'encerrado' : (p ? leftText(p) : '')}` }));
    for (const [side, e, o] of [['a', m.a, 'o0'], ['b', m.b, 'o1']]) {
      const row = h('div', { class: 'duel' + (w === side ? ' win' : '') }, h('span', { text: `${n(o)} · “${short(e.text, 90)}”` }), h('span', { class: 'note', text: ` — ${e.byName}` }));
      if (ended && !w) {
        const pick = h('button', { class: 'ghost sm', text: 'Passa esta', style: 'margin-left:8px' });
        pick.onclick = act(pick, () => { const rounds = structuredClone(t.rounds); rounds[rounds.length - 1].matches[i].winner = side; return updateDoc(TOUR, { rounds }); });
        row.append(pick);
      }
      mbox.append(row);
    }
    if (ended && !w) mbox.append(h('div', { class: 'banner', text: 'Empate: escolha qual frase passa.' }));
    sec.append(mbox);
  });
  box.append(sec);
  const winners = ready ? r.matches.map(m => (matchWinner(m, S.polls) === 'a' ? m.a : m.b)) : [];
  const last = r.matches.length === 1;
  const dl = deadlineInput('nd', Date.now() + 24 * 3600e3);
  const err = h('div', { class: 'err', role: 'alert' });
  const go = h('button', { type: 'button', class: 'hot', text: last ? 'Encerrar e mostrar a campeã' : `Começar ${roundName(r.matches.length / 2)}`, disabled: !ready });
  go.onclick = async () => {
    err.textContent = '';
    const rounds = structuredClone(t.rounds);
    rounds[rounds.length - 1].matches.forEach((m) => { m.winner = matchWinner(m, S.polls); });
    if (last) { go.disabled = true; try { await updateDoc(TOUR, { rounds, status: 'done', champion: winners[0] }); go.closest('form')?.removeAttribute('data-dirty'); hubRender(); } catch (x) { err.textContent = errMsg(x); go.disabled = false; } return; }
    const closesAt = readDeadline(dl, err); if (!closesAt) return;
    go.disabled = true;
    try {
      const name = roundName(winners.length / 2), b = writeBatch(db);
      const base = 100 * (rounds.length + 1);
      const matches = pairUp(winners).map((m, i) => {
        const ref = doc(collection(db, 'polls'));
        b.set(ref, phrasePoll(`${name} · Duelo ${i + 1}`, 'Qual frase é melhor?', [m.a, m.b], closesAt, base + i, 'duel'));
        return { a: m.a, b: m.b, poll: ref.id, winner: null };
      });
      rounds.push({ name, matches });
      b.update(TOUR, { rounds });
      await b.commit(); go.closest('form')?.removeAttribute('data-dirty'); hubRender();
    } catch (x) { err.textContent = errMsg(x); go.disabled = false; }
  };
  box.append(h('form', { class: 'box', oninput: (e) => { e.currentTarget.dataset.dirty = '1'; }, onsubmit: (e) => e.preventDefault() },
    h('p', { class: 'note', style: 'margin-top:0', text: ready ? 'Todos os duelos desta fase acabaram.' : 'O botão libera quando todos os duelos acabarem e os empates forem resolvidos.' }),
    last ? '' : h('div', { class: 'field' }, h('label', { for: 'nd', text: 'Votação da próxima fase termina em' }), dl), go, err));
  box.append(bracketView(t, true));
  return box;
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
