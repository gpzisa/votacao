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

// ---------- Pessoas (precisa bater com a lista em firestore.rules) ----------
const NAMES = ['Vilela', 'Flávio', 'Brum', 'Claudio', 'Ednaldo', 'Felipe', 'Felipe twink', 'John', 'JV', 'Kaíki',
  'Luís kayky', 'Mineiro', 'Natanael', 'Nicolas', 'Paulo', 'Pedro', 'Kalleb', 'Barroso', 'Vitor', 'Weslley', 'Gustavo', 'Andrey'];
const slug = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const PEOPLE = NAMES.map(n => [slug(n), n]).sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));   // [[id, nome], ...]
const NAME = Object.fromEntries(PEOPLE);                                                           // id -> nome
const CLAIMS = () => collection(db, 'claims');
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

function openLogin() { loginView(); }

// Cada nome fica preso a UM aparelho: o primeiro que escolher fica com ele (claims/{nome}).
function loginView() {
  let picked = null, taken = {};
  const err = h('div', { class: 'err', role: 'alert' });
  const grid = h('div', { class: 'names', role: 'group' });
  const btn = h('button', { class: 'main', type: 'submit', text: 'Entrar com este nome' });
  function paint() {
    if (picked && taken[picked] && taken[picked] !== UID) picked = null;
    grid.replaceChildren(...PEOPLE.map(([id, name]) => {
      const busy = !!taken[id] && taken[id] !== UID;
      return h('button', {
        type: 'button', class: 'chip' + (busy ? ' taken' : ''), 'aria-pressed': String(id === picked), disabled: busy,
        title: busy ? 'Esse nome já está em uso em outro aparelho' : null,
        onclick: () => { picked = id; paint(); }
      }, h('span', { class: 'nm', text: name }), busy ? h('span', { class: 'tk', text: 'em uso' }) : null);
    }));
  }
  const u = onSnapshot(CLAIMS(), (s) => { taken = Object.fromEntries(s.docs.map(d => [d.id, d.data().uid])); paint(); }, () => {});
  subs.add(u);
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (!picked) return (err.textContent = 'Escolha quem você é.');
      btn.disabled = true;
      try {
        const b = writeBatch(db);
        const data = { nameId: picked, name: NAME[picked], device: deviceLabel(), createdAt: serverTimestamp(), lastSeen: serverTimestamp() };
        b.set(doc(db, 'requests', UID), data);
        b.set(doc(db, 'claims', picked), { uid: UID, at: serverTimestamp() });
        await b.commit();
        u(); subs.delete(u);
        waitingView(data);
      } catch (x) {
        err.textContent = x?.code?.includes('permission-denied') ? 'Esse nome acabou de ser pego em outro aparelho. Escolha o seu.' : errMsg(x);
        btn.disabled = false;
      }
    }
  },
    h('div', { class: 'field' }, h('label', { text: 'Quem é você?' }), grid),
    btn, err,
    h('p', { class: 'note', text: 'Cada nome só pode ser usado em um aparelho. Escolhendo, o nome fica preso a este celular: ninguém mais entra como você.' })
  );
  paint();
  show(h('h1', { text: 'Entrar para votar' }),
    h('p', { class: 'lead', text: 'Escolha seu nome. Um administrador libera este aparelho e a votação abre aqui sozinha.' }),
    h('div', { class: 'box' }, form));
}

function waitingView(r) {
  const err = h('div', { class: 'err', role: 'alert' });
  const change = h('button', { class: 'ghost', text: 'Escolhi o nome errado' });
  change.onclick = async () => {
    change.disabled = true;
    try {
      const b = writeBatch(db);
      b.delete(doc(db, 'claims', r.nameId)); b.delete(doc(db, 'requests', UID));
      await b.commit(); openLogin();
    } catch (x) { err.textContent = errMsg(x); change.disabled = false; }
  };
  show(h('div', { class: 'box center' },
    h('div', { class: 'spin', style: 'margin:10px auto 18px' }),
    h('h2', { text: 'Aguardando liberação' }),
    h('p', { class: 'lead', style: 'margin:10px auto 18px', text: `Você entrou como ${r.name}. Esse nome já está preso a este aparelho. Assim que um administrador liberar, a votação abre aqui sozinha.` }),
    change, err,
    h('p', { class: 'note', style: 'margin-top:18px', text: 'Se você limpar os dados do navegador ou trocar de aparelho, peça para um admin soltar seu nome.' })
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
  const S = { requests: [], members: [], claims: {}, polls: [], admins: [], tour: null };
  let tab = 'pedidos';
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  show(h('h1', { text: 'Painel de admin' }),
    h('p', { class: 'lead', text: me.owner ? 'Você é dono: libera aparelhos, monta o torneio e dá permissão de admin para outras pessoas.' : 'Você é admin: libera aparelhos, acompanha as entradas e monta o torneio.' }),
    tabsEl, body);

  const TABS = [['pedidos', 'Pedidos'], ['aparelhos', 'Aparelhos liberados'], ['torneio', 'Torneio'], ['enquetes', 'Cards e duelos'], ['competicao', 'Competição'], ...(me.owner ? [['admins', 'Admins']] : [])];
  function render() {
    clearTabSubs(); tourPaint = null;
    const pending = S.requests.filter(r => !S.members.some(m => m.id === r.id));
    tabsEl.replaceChildren(...TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; render(); } },
      l, k === 'pedidos' && pending.length ? h('span', { class: 'n', text: pending.length }) : null)));
    const views = { pedidos: () => requestsTab(S, pending, me), aparelhos: () => membersTab(S, me), enquetes: () => pollsTab(S, me), competicao: () => siteTab(), torneio: () => tournamentTab(S, me), admins: () => adminsTab(S) };
    body.replaceChildren(views[tab]());
  }
  // Não re-renderiza enquanto o admin está editando algum formulário
  const safeRender = () => { if (body.querySelector('form[data-dirty]')) return; render(); };
  hubRender = render;
  listen(collection(db, 'requests'), s => { S.requests = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(collection(db, 'members'), s => { S.members = s.docs.map(d => ({ id: d.id, ...d.data() })); migrateClaims(S); safeRender(); });
  listen(CLAIMS(), s => { S.claims = Object.fromEntries(s.docs.map(d => [d.id, d.data()])); migrateClaims(S); safeRender(); });
  listen(query(collection(db, 'polls'), orderBy('createdAt', 'desc')), s => { S.polls = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  listen(TOUR, s => { S.tour = s.exists() ? s.data() : null; safeRender(); });
  if (me.owner) listen(collection(db, 'admins'), s => { S.admins = s.docs.map(d => ({ id: d.id, ...d.data() })); safeRender(); });
  render();
}

let hubRender = () => {};
const openEditors = new Set();   // votações com o editor de cartões aberto

function act(btn, fn) {
  return async () => { btn.disabled = true; try { await fn(); } catch (e) { btn.disabled = false; btn.textContent = errMsg(e); } };
}

// Aparelhos liberados antes da trava por aparelho ganham a trava do nome (uma vez só)
const migrated = new Set();
function migrateClaims(S) {
  for (const m of S.members) {
    if (S.claims[m.nameId] || migrated.has(m.nameId) || !NAME[m.nameId]) continue;
    migrated.add(m.nameId);
    setDoc(doc(db, 'claims', m.nameId), { uid: m.id, at: serverTimestamp() }).catch(() => {});
  }
}
// Solta o nome: tira a trava, o pedido e a liberação daquele aparelho
function releaseName(uid, nameId, S) {
  const b = writeBatch(db);
  if (S.claims[nameId]?.uid === uid) b.delete(doc(db, 'claims', nameId));
  b.delete(doc(db, 'requests', uid));
  if (S.members.some(m => m.id === uid)) b.delete(doc(db, 'members', uid));
  return b.commit();
}

// ---------- Pedidos ----------
function requestsTab(S, pending, me) {
  if (!pending.length) return h('div', { class: 'box empty', text: 'Nenhum pedido esperando. Quando alguém escolher o nome, aparece aqui.' });
  const box = h('div', { class: 'box' });
  for (const r of pending.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))) {
    const holds = S.claims[r.nameId]?.uid === r.id;
    const approve = h('button', { class: 'main sm', text: 'Liberar aparelho', disabled: !holds });
    approve.onclick = act(approve, () => setDoc(doc(db, 'members', r.id), { nameId: r.nameId, name: r.name, approvedBy: UID, at: serverTimestamp() }));
    const reject = h('button', { class: 'danger sm', text: 'Recusar e soltar o nome' });
    reject.onclick = act(reject, () => releaseName(r.id, r.nameId, S));
    box.append(h('div', { class: 'row' },
      h('div', { class: 'info' },
        h('div', { class: 'big', text: r.name }),
        h('div', { class: 'note', text: `${r.device || '—'} · pediu ${when(r.createdAt)}` }),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px' },
          holds ? h('span', { class: 'pill ok', text: '✓ Nome preso a este aparelho' }) : h('span', { class: 'pill bad', text: '✕ Este nome está preso a outro aparelho' })),
        h('div', { class: 'note', style: 'margin-top:6px', text: 'Se não for a pessoa certa, recuse: o nome fica livre de novo.' })),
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
    const revoke = h('button', { class: 'danger sm', text: 'Soltar nome' });
    let armed = false;
    revoke.onclick = async () => {
      if (!armed) { armed = true; revoke.textContent = 'Confirmar? Ele perde o acesso'; setTimeout(() => { armed = false; revoke.textContent = 'Soltar nome'; }, 4000); return; }
      revoke.disabled = true;
      try { await releaseName(m.id, m.nameId, S); } catch (e) { revoke.textContent = errMsg(e); revoke.disabled = false; }
    };
    let mk = null;
    if (me.owner && !adminIds.has(m.id)) {
      mk = h('button', { class: 'ghost sm', text: 'Tornar admin' });
      mk.onclick = act(mk, () => setDoc(doc(db, 'admins', m.id), { owner: false, label: m.name, at: serverTimestamp() }));
    }
    box.append(h('div', { class: 'row' },
      h('div', { class: 'info' },
        h('div', { class: 'big' }, m.name, adminIds.has(m.id) ? h('span', { class: 'pill blue', style: 'margin-left:8px', text: 'admin' }) : null),
        h('div', { class: 'note', text: `${r?.device || '—'} · último acesso ${when(r?.lastSeen)} · liberado ${when(m.at)}` })),
      h('div', { class: 'acts' }, mk, revoke)));
  }
  box.append(h('p', { class: 'note', text: '"Soltar nome" tira o acesso daquele aparelho e deixa o nome livre: use quando a pessoa trocou de celular ou limpou o navegador, ou se alguém pegou o nome errado.' }));
  return box;
}

// ---------- Votações ----------
function pollsTab(S, me) {
  const wrap = h('div');
  wrap.append(h('p', { class: 'note', style: 'margin-top:0', text: 'Aqui ficam os cards e duelos do torneio: dá pra encerrar antes do prazo, mudar o prazo, mostrar o resultado pra galera e personalizar o visual de cada cartão. Para criar, use a aba Torneio.' }));
  if (!S.polls.length) wrap.append(h('div', { class: 'box empty', style: 'margin-top:18px', text: 'Nenhum card criado ainda.' }));
  for (const p of S.polls) wrap.append(adminPollCard(p, S));
  return wrap;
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

// Rascunho das frases do próximo torneio (fica salvo neste aparelho até criar os cards)
const DRAFT_KEY = 'vg-frases';
function loadDraft() { try { const v = JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x.text === 'string' && NAME[x.by]) : []; } catch { return []; } }
function saveDraft(list) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(list)); } catch { /* ok */ } }
// Apelidos que o admin já identificou (ex.: "Vilelão" -> vilela), guardados neste aparelho
const ALIAS_KEY = 'vg-apelidos';
function loadAliases() { try { const v = JSON.parse(localStorage.getItem(ALIAS_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function saveAliases(a) { try { localStorage.setItem(ALIAS_KEY, JSON.stringify(a)); } catch { /* ok */ } }

// "Nome: frase" (ou "Nome - frase"), uma por linha
function parseBulk(text) {
  const rows = [], bad = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim(); if (!line) return;
    const m = line.match(/^(.{1,40}?)\s*[:\-–—]\s*(.+)$/);
    const phrase = m ? cleanText(m[2].replace(/^["“”']+|["“”']+$/g, ''), 200) : '';
    if (!m || !phrase || !slug(m[1])) { bad.push(i + 1); return; }
    rows.push({ who: cleanText(m[1], 40), text: phrase });
  });
  return { rows, bad };
}

// Janela para identificar nomes que não estão na lista
function identifyDialog(unknown, counts) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const selects = unknown.map(name => h('select', { 'aria-label': `Quem é ${name}` },
      h('option', { value: '', text: 'Escolha o participante…' }),
      ...PEOPLE.map(([id, n]) => h('option', { value: id, text: n })),
      h('option', { value: '__skip', text: 'Não adicionar essas frases' })));
    const err = h('div', { class: 'err', role: 'alert' });
    const close = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const ok = h('button', { type: 'button', class: 'hot', text: 'Confirmar' });
    ok.onclick = () => {
      if (selects.some(s => !s.value)) { err.textContent = 'Escolha quem é cada um (ou "Não adicionar").'; return; }
      close(Object.fromEntries(unknown.map((n, i) => [n, selects[i].value])));
    };
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'idt' },
      h('h2', { id: 'idt', text: 'Quem é quem?', style: 'margin-bottom:8px' }),
      h('p', { class: 'note', style: 'margin-top:0', text: unknown.length > 1 ? 'Esses nomes não estão na lista de participantes. Diga quem é cada um:' : 'Esse nome não está na lista de participantes. Diga quem é:' }),
      ...unknown.map((n, i) => h('div', { class: 'field' }, h('label', { text: `“${n}” (${counts[n]} frase${counts[n] > 1 ? 's' : ''})` }), selects[i])),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, ok, h('button', { type: 'button', class: 'ghost', text: 'Cancelar', onclick: () => close(null) })), err);
    const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) close(null); } }, box);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    selects[0]?.focus();
  });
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
  let list = loadDraft();
  const phrase = h('textarea', { id: 'tf', rows: '2', maxlength: '200', placeholder: 'Escreva a frase…' });
  const who = h('select', { id: 'tw', 'aria-label': 'Quem disse' }, h('option', { value: '', text: 'Quem disse?' }), ...PEOPLE.map(([id, n]) => h('option', { value: id, text: n })));
  const add = h('button', { type: 'button', class: 'main', text: 'Adicionar frase' });
  const bulk = h('textarea', { id: 'tb', rows: '6', placeholder: 'Uma frase por linha, no formato\nNome: frase\nOutro nome: outra frase' });
  const addAll = h('button', { type: 'button', class: 'main', text: 'Adicionar todas' });
  const listBox = h('div');
  const dl = deadlineInput('td', Date.now() + 24 * 3600e3);
  const err = h('div', { class: 'err', role: 'alert' });
  const preview = h('div');
  let groups = null;
  const shuffleBtn = h('button', { type: 'button', class: 'main', text: 'Embaralhar' });
  const create = h('button', { type: 'submit', class: 'hot', text: 'Criar cards e abrir votação', style: 'display:none' });
  const mark = () => { if (list.length || phrase.value || bulk.value) form.dataset.dirty = '1'; else delete form.dataset.dirty; };
  const resetShuffle = () => { groups = null; create.style.display = 'none'; preview.replaceChildren(); shuffleBtn.textContent = 'Embaralhar'; };
  function paintList() {
    const count = {}; for (const x of list) count[x.by] = (count[x.by] || 0) + 1;
    listBox.replaceChildren(
      h('div', { class: 'mini', text: list.length ? `${list.length} frase${list.length > 1 ? 's' : ''} adicionada${list.length > 1 ? 's' : ''}` : 'Nenhuma frase ainda' }),
      ...list.map((x, i) => {
        const rm = h('button', { type: 'button', class: 'ghost sm', text: 'Tirar', onclick: () => { list.splice(i, 1); saveDraft(list); resetShuffle(); paintList(); mark(); } });
        return h('div', { class: 'duel', style: 'display:flex;gap:10px;align-items:center;justify-content:space-between' },
          h('span', {}, h('span', { text: `“${x.text}”` }), h('span', { class: 'note', text: ` — ${NAME[x.by]}${count[x.by] > 1 ? ` (${count[x.by]} frases)` : ''}` })), rm);
      }));
  }
  add.onclick = () => {
    err.textContent = '';
    const text = cleanText(phrase.value.replace(/^["“”']+|["“”']+$/g, ''), 200);
    if (!text) return (err.textContent = 'Escreva a frase.');
    if (!who.value) return (err.textContent = 'Escolha quem disse a frase.');
    list.push({ text, by: who.value }); saveDraft(list);
    phrase.value = ''; who.value = ''; resetShuffle(); paintList(); mark(); phrase.focus();
  };
  addAll.onclick = async () => {
    err.textContent = '';
    const { rows, bad } = parseBulk(bulk.value);
    if (!rows.length) return (err.textContent = bad.length ? 'Nenhuma linha no formato "Nome: frase".' : 'Cole as frases primeiro.');
    const aliases = loadAliases();
    const resolve = (who) => { const id = slug(who); return NAME[id] ? id : (aliases[id] && (aliases[id] === '__skip' || NAME[aliases[id]]) ? aliases[id] : null); };
    const counts = {};
    for (const r of rows) if (!resolve(r.who)) counts[r.who] = (counts[r.who] || 0) + 1;
    const unknown = Object.keys(counts);
    if (unknown.length) {
      const picked = await identifyDialog(unknown, counts);
      if (!picked) return;
      for (const [n, id] of Object.entries(picked)) aliases[slug(n)] = id;
      saveAliases(aliases);
    }
    let added = 0, skipped = 0;
    for (const r of rows) { const id = resolve(r.who); if (id && id !== '__skip') { list.push({ text: r.text, by: id }); added++; } else skipped++; }
    saveDraft(list); bulk.value = ''; resetShuffle(); paintList(); mark();
    err.textContent = '';
    bulkMsg.textContent = `${added} frase${added === 1 ? '' : 's'} adicionada${added === 1 ? '' : 's'}.` + (skipped ? ` ${skipped} ${skipped === 1 ? 'ficou' : 'ficaram'} de fora.` : '') + (bad.length ? ` ${bad.length === 1 ? 'Linha ignorada' : 'Linhas ignoradas'} (fora do formato): ${bad.join(', ')}.` : '');
  };
  const bulkMsg = h('div', { class: 'note', role: 'status', style: 'margin-top:6px' });
  function doShuffle() {
    err.textContent = '';
    if (list.length < 4) { err.textContent = 'Adicione pelo menos 4 frases.'; return; }
    const items = list.map(x => ({ text: x.text, by: x.by, byName: NAME[x.by], key: x.by }));
    const r = groupPhrases(items);
    if (r.error) { err.textContent = r.error; resetShuffle(); return; }
    groups = r.groups;
    preview.replaceChildren(
      h('p', { class: 'note', text: `${items.length} frases em ${groups.length} card${groups.length > 1 ? 's' : ''}. As 2 mais votadas de cada card vão pro mata-mata (${groups.length * 2} frases).` }),
      ...groups.map((g, i) => h('div', { class: 'prev' }, h('div', { class: 'mini', text: `Card ${i + 1}` }), ...g.map(e => h('div', { class: 'duel' }, h('span', { text: `“${e.text}”` }), h('span', { class: 'note', text: ` — ${e.byName}` }))))));
    shuffleBtn.textContent = 'Embaralhar de novo';
    create.style.display = '';
    form.dataset.dirty = '1';
  }
  shuffleBtn.onclick = doShuffle;
  const form = h('form', {
    class: 'box', oninput: mark,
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
        list = []; saveDraft(list);
        delete form.dataset.dirty; hubRender();
      } catch (x) { err.textContent = errMsg(x); create.disabled = false; }
    }
  },
    h('h2', { text: 'Novo torneio de frases', style: 'margin-bottom:8px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Escreva cada frase e escolha quem disse. Depois toque em Embaralhar: o sistema monta cards de 4 ou 5 frases, sem repetir a mesma pessoa no mesmo card. Quem disse uma frase do card não vota nele.' }),
    h('div', { class: 'field' }, h('label', { for: 'tf', text: 'Frase' }), phrase),
    h('div', { class: 'field' }, h('label', { for: 'tw', text: 'Quem disse' }), who),
    h('div', { style: 'margin-bottom:18px' }, add),
    h('details', { class: 'bulk' }, h('summary', { text: 'Colar várias frases de uma vez' }),
      h('div', { class: 'field', style: 'margin-top:12px' }, h('label', { for: 'tb', text: 'Frases (uma por linha: "Nome: frase")' }), bulk),
      addAll, bulkMsg),
    h('div', { style: 'margin-bottom:18px' }, listBox),
    h('div', { class: 'field' }, h('label', { for: 'td', text: 'Votação dos cards termina em' }), dl),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px' }, shuffleBtn, create), err, preview);
  paintList();
  if (list.length) form.dataset.dirty = '1';
  return form;
}

// ---------- Editar / adicionar cards com o torneio rolando ----------
const openCardEdit = new Set();   // ids de cards com o editor aberto ('__new' = card novo)
function cardEditForm({ title, entries, closesMs, saveText, onSave, onCancel }) {
  const rows = entries.map(e => ({ ...e }));
  const list = h('div');
  const dl = deadlineInput('', closesMs);
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { type: 'submit', class: 'hot', text: saveText });
  const form = h('form', {
    class: 'editbox', oninput: () => { form.dataset.dirty = '1'; },
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const clean = rows.map(r => ({ ...r, text: cleanText(r.text, 200) })).filter(r => r.text || r.by);
      if (clean.some(r => !r.text)) return (err.textContent = 'Tem frase sem texto. Escreva ou tire.');
      if (clean.some(r => !r.by)) return (err.textContent = 'Tem frase sem autor. Escolha quem disse.');
      if (clean.length < 2) return (err.textContent = 'O card precisa de pelo menos 2 frases.');
      if (clean.length > 30) return (err.textContent = 'No máximo 30 frases por card.');
      const seen = new Set();
      for (const r of clean) { if (seen.has(r.by)) return (err.textContent = `${NAME[r.by]} aparece duas vezes neste card. Cada pessoa só pode ter uma frase por card.`); seen.add(r.by); }
      const closesAt = readDeadline(dl, err); if (!closesAt) return;
      save.disabled = true;
      try { await onSave(clean, closesAt); delete form.dataset.dirty; }
      catch (x) { err.textContent = errMsg(x); save.disabled = false; }
    }
  });
  function paint() {
    list.replaceChildren(...rows.map((r, i) => {
      const ta = h('textarea', { rows: '2', maxlength: '200', placeholder: 'Frase', 'aria-label': `Frase ${i + 1}` }); ta.value = r.text || '';
      ta.addEventListener('input', () => { r.text = ta.value; });
      const sel = h('select', { 'aria-label': `Quem disse a frase ${i + 1}` }, h('option', { value: '', text: 'Quem disse?' }), ...PEOPLE.map(([id, n]) => h('option', { value: id, text: n, selected: id === r.by })));
      sel.addEventListener('change', () => { r.by = sel.value; form.dataset.dirty = '1'; });
      const rm = h('button', { type: 'button', class: 'ghost sm', text: 'Tirar', onclick: () => { rows.splice(i, 1); form.dataset.dirty = '1'; paint(); } });
      return h('div', { class: 'cardedit', style: 'grid-template-columns:minmax(0,1fr)' },
        h('div', {}, h('div', { class: 'mini', text: r.votes ? `Frase ${i + 1} · ${r.votes} voto${r.votes > 1 ? 's' : ''} (tirar apaga esses votos)` : `Frase ${i + 1}` }), ta,
          h('div', { style: 'display:flex;gap:8px;margin-top:8px;align-items:center' }, h('div', { style: 'flex:1' }, sel), rm)));
    }));
  }
  const addRow = h('button', { type: 'button', class: 'ghost', text: '+ Frase', onclick: () => { rows.push({ text: '', by: '' }); form.dataset.dirty = '1'; paint(); } });
  form.append(
    h('h3', { text: title, style: 'margin:10px 0 6px' }),
    h('p', { class: 'note', style: 'margin-top:0', text: 'Quem votou numa frase que for tirada pode votar de novo. Quem virar autor de uma frase do card perde o voto que deu nele.' }),
    list, h('div', { style: 'margin:10px 0 16px' }, addRow),
    h('div', { class: 'field' }, h('label', { text: 'Votação deste card termina em' }), dl),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, save, h('button', { type: 'button', class: 'ghost', text: 'Cancelar', onclick: () => { delete form.dataset.dirty; onCancel(); } })), err);
  paint();
  return form;
}
// Salva um card editado: mantém os ids das frases que ficaram e limpa votos que deixaram de valer
async function saveCardEdit(p, rows, closesAt, t) {
  let next = Math.max(-1, ...p.options.map(o => +String(o.id).replace(/\D/g, '') || 0)) + 1;
  const options = rows.map(r => {
    const old = r.id ? p.options.find(o => o.id === r.id) : null;
    const o = { ...(old || {}), id: old ? old.id : 'o' + next++, label: r.text, person: null, by: r.by, byName: NAME[r.by] };
    return o;
  });
  const optionIds = options.map(o => o.id), blocked = blockedOf(options.map(o => ({ by: o.by })));
  const b = writeBatch(db);
  b.update(doc(db, 'polls', p.id), { options, optionIds, blocked, closesAt, open: true });
  for (const v of VOTES.get(p.id) || []) if (!optionIds.includes(v.option) || blocked.includes(v.id)) b.delete(doc(db, 'polls', p.id, 'votes', v.id));
  if (t.picks?.[p.id]?.length) b.update(TOUR, { [`picks.${p.id}`]: [] });
  await b.commit();
}
// Prazo de vários cards/duelos de uma vez
function bulkDeadlineForm(label, polls) {
  const dl = deadlineInput('', Math.max(Date.now() + 3600e3, ...polls.map(p => tsMs(p.closesAt) || 0)));
  const err = h('span', { class: 'err', style: 'margin:0' });
  const go = h('button', { type: 'button', class: 'main sm', text: 'Mudar prazo' });
  const form = h('form', { class: 'box', style: 'margin-bottom:14px', oninput: () => { form.dataset.dirty = '1'; }, onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'mini', style: 'margin-top:0', text: label }),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, h('div', { style: 'flex:0 1 240px' }, dl), go, err));
  go.onclick = async () => {
    err.textContent = ''; const ts = readDeadline(dl, err); if (!ts) return;
    go.disabled = true;
    try { const b = writeBatch(db); for (const p of polls) b.update(doc(db, 'polls', p.id), { closesAt: ts, open: true }); await b.commit(); delete form.dataset.dirty; go.textContent = 'Prazo mudado!'; hubRender(); }
    catch (x) { err.textContent = errMsg(x); go.disabled = false; }
  };
  return form;
}

function cardsStage(t, cards, S) {
  const box = h('div');
  if (cards.length) box.append(bulkDeadlineForm('Prazo de todos os cards (também reabre os que já acabaram)', cards));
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
    if (openCardEdit.has(p.id)) {
      const votesBy = {}; for (const v of VOTES.get(p.id) || []) votesBy[v.option] = (votesBy[v.option] || 0) + 1;
      sec.append(cardEditForm({
        title: `Editar ${p.title}`, saveText: 'Salvar card',
        entries: p.options.map(o => ({ id: o.id, text: o.label, by: NAME[o.by] ? o.by : '', votes: votesBy[o.id] || 0 })),
        closesMs: Math.max(tsMs(p.closesAt) || 0, Date.now() + 3600e3),
        onSave: async (rows, closesAt) => { await saveCardEdit(p, rows, closesAt, t); openCardEdit.delete(p.id); hubRender(); },
        onCancel: () => { openCardEdit.delete(p.id); hubRender(); }
      }));
    } else {
      sec.append(h('button', { type: 'button', class: 'ghost sm', text: 'Editar card', style: 'margin-top:10px', onclick: () => { openCardEdit.add(p.id); tourPaint?.(); } }));
    }
    box.append(sec);
  }
  if (openCardEdit.has('__new')) {
    const n = cards.length + 1;
    box.append(h('section', { class: 'box', style: 'margin-bottom:14px' }, cardEditForm({
      title: `Novo card (Card ${n})`, saveText: 'Criar card',
      entries: [0, 1, 2, 3].map(() => ({ text: '', by: '' })),
      closesMs: Math.max(Date.now() + 24 * 3600e3, ...cards.map(p => tsMs(p.closesAt) || 0)),
      onSave: async (rows, closesAt) => {
        const ref = doc(collection(db, 'polls')), b = writeBatch(db);
        const seq = Math.max(0, ...cards.map(p => p.seq || 0)) + 1;
        b.set(ref, phrasePoll(`Card ${seq}`, 'Qual dessas frases é a melhor?', rows.map(r => ({ text: r.text, by: r.by, byName: NAME[r.by] })), closesAt, seq, 'card'));
        b.update(TOUR, { cards: [...(t.cards || []), ref.id] });
        await b.commit(); openCardEdit.delete('__new'); hubRender();
      },
      onCancel: () => { openCardEdit.delete('__new'); hubRender(); }
    })));
  } else {
    box.append(h('div', { style: 'margin-bottom:14px' }, h('button', { type: 'button', class: 'main', text: '+ Adicionar card', onclick: () => { openCardEdit.add('__new'); tourPaint?.(); } })));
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
  const roundPolls = r.matches.map(m => S.polls.find(x => x.id === m.poll)).filter(Boolean);
  if (roundPolls.length) box.append(bulkDeadlineForm(`Prazo de todos os duelos da ${r.name.toLowerCase()} (também reabre os que já acabaram)`, roundPolls));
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
