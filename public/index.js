// Organizer's home: saved menus, start an order, import a menu, recent orders.
// Only the owner (the first Google account to sign in here) can see or change any of it.
import {
  auth, db, currentUser, signInWithPopup, GoogleAuthProvider, signOut,
  doc, collection, getDoc, getDocs, setDoc, addDoc, writeBatch, query, orderBy, limit, serverTimestamp,
} from '/fb.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const NAME_KEY = 'go:name';
const savedName = () => { try { return JSON.parse(localStorage.getItem(NAME_KEY)) || ''; } catch { return ''; } };

function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- menu format check (the contract in menu.schema.json) ----------
const text = (v, where, { required = false, max = 600 } = {}) => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${where} is missing.`);
    return null;
  }
  if (typeof v !== 'string') throw new Error(`${where} must be text.`);
  return v.trim().slice(0, max) || null;
};

function normalizeMenu(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The menu must be a JSON object with "name" and "sections".');
  const menu = {
    name: text(input.name, 'The restaurant "name"', { required: true, max: 120 }),
    note: text(input.note, 'The menu "note"'),
    currency: /^[A-Z]{3}$/.test(input.currency || '') ? input.currency : 'USD',
    sections: [],
  };
  if (!Array.isArray(input.sections) || !input.sections.length) throw new Error('"sections" must be a list with at least one section.');
  input.sections.forEach((s, si) => {
    const sw = `Section ${si + 1}`;
    if (!s || typeof s !== 'object') throw new Error(`${sw} must be an object.`);
    const section = { name: text(s.name, `${sw} "name"`, { required: true, max: 120 }), note: text(s.note, `${sw} "note"`), items: [] };
    if (!Array.isArray(s.items) || !s.items.length) throw new Error(`${sw} ("${section.name}") needs at least one item.`);
    s.items.forEach((it, ii) => {
      const iw = `Item ${ii + 1} in "${section.name}"`;
      if (!it || typeof it !== 'object') throw new Error(`${iw} must be an object.`);
      const price = it.price === undefined ? null : it.price;
      if (price !== null && (typeof price !== 'number' || !isFinite(price) || price < 0)) throw new Error(`${iw}: "price" must be a number or null (got ${JSON.stringify(it.price)}). Put text like "market price" in "priceText".`);
      section.items.push({
        id: `s${si}i${ii}`,
        name: text(it.name, `${iw} "name"`, { required: true, max: 160 }),
        description: text(it.description, `${iw} "description"`),
        price,
        priceText: text(it.priceText, `${iw} "priceText"`, { max: 60 }),
      });
    });
    menu.sections.push(section);
  });
  return menu;
}

// ---------- sign-in gate ----------
let user = null;
let menus = [];
let openMenu = null;

function gate(message, { signIn = false, out = false } = {}) {
  $('app').hidden = true;
  $('gate').hidden = false;
  $('gate-msg').textContent = message;
  $('sign-in').hidden = !signIn;
  $('gate-out').hidden = !out;
}

async function start() {
  user = await currentUser();
  if (!user || user.isAnonymous) return gate('Sign in to manage menus and start orders. People you invite do not need to sign in.', { signIn: true });
  try {
    const ownerRef = doc(db, 'config', 'owner');
    let owner = await getDoc(ownerRef);
    if (!owner.exists()) { await setDoc(ownerRef, { uid: user.uid }); owner = await getDoc(ownerRef); }
    if (owner.data().uid !== user.uid) return gate('This Google account does not manage this app. If someone sent you an order, open the link they shared.', { out: true });
  } catch (e) { console.error(e); return gate('Could not check your access. Reload to try again.', { out: true }); }
  $('gate').hidden = true;
  $('app').hidden = false;
  $('who').textContent = user.email || user.displayName || '';
  await Promise.all([loadMenus(), loadOrders()]);
}

$('sign-in').onclick = async () => {
  try { await signInWithPopup(auth, new GoogleAuthProvider()); start(); }
  catch (e) { console.error(e); $('gate-msg').textContent = e.code === 'auth/operation-not-allowed' ? 'Google sign-in is not turned on for this app yet.' : 'Sign-in did not finish. Try again.'; }
};
const out = async () => { await signOut(auth); location.reload(); };
$('gate-out').onclick = out;
$('sign-out').onclick = out;

// ---------- menus and orders ----------
async function loadMenus() {
  const snap = await getDocs(query(collection(db, 'menus'), orderBy('name')));
  menus = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderMenus();
}

function renderMenus() {
  const first = (user.displayName || '').split(' ')[0];
  $('menus').innerHTML = menus.length ? menus.map((m) => `
    <div class="card" data-id="${m.id}">
      <div class="card-row">
        <div><div class="nm">${esc(m.name)}</div><div class="meta">${plural(m.sections.reduce((n, s) => n + s.items.length, 0), 'item')} in ${plural(m.sections.length, 'section')}</div></div>
        <button class="btn small ${openMenu === m.id ? 'quiet' : ''}" type="button" data-toggle>${openMenu === m.id ? 'Cancel' : 'Start an order'}</button>
      </div>
      ${openMenu === m.id ? `
      <form class="start">
        <label class="field"><span>Name this order</span><input name="title" maxlength="80" placeholder="Friday lunch"></label>
        <label class="field"><span>Your name</span><input name="name" maxlength="40" required autocomplete="given-name" value="${esc(savedName() || first)}"></label>
        <p class="error" role="alert"></p>
        <button class="btn" type="submit">Start the order</button>
      </form>` : ''}
    </div>`).join('') : `<p class="empty">No menus yet. Import one below to start an order.</p>`;
}

async function loadOrders() {
  const snap = await getDocs(query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(30)));
  $('orders').innerHTML = snap.size ? snap.docs.map((d) => {
    const o = d.data();
    const day = o.createdAt?.toDate?.().toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) || '';
    return `<div class="card"><div class="card-row"><div>
      <a class="nm" href="/o/${d.id}">${esc(o.title || 'Untitled order')}</a>
      <div class="meta">${esc(o.menu.name)}${day ? ', ' + day : ''}${o.locked ? '. Closed' : ''}</div>
    </div></div></div>`;
  }).join('') : `<p class="empty">Orders you start show up here.</p>`;
}

$('menus').addEventListener('click', (e) => {
  if (!e.target.closest('[data-toggle]')) return;
  const id = e.target.closest('.card').dataset.id;
  openMenu = openMenu === id ? null : id;
  renderMenus();
  document.querySelector('form.start input')?.focus();
});

$('menus').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.name.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { f.querySelector('.error').textContent = 'Enter your name.'; return; }
  const { id, createdAt, ...snapshot } = menus.find((m) => m.id === openMenu);
  try {
    const ref = doc(collection(db, 'orders'));
    const batch = writeBatch(db);
    batch.set(ref, {
      title: f.elements.title.value.trim().slice(0, 80), menuId: id, menu: snapshot,
      createdAt: serverTimestamp(), locked: false, organizerUid: user.uid, organizerName: name,
    });
    batch.set(doc(ref, 'people', user.uid), { name, joinedAt: serverTimestamp() });
    await batch.commit();
    localStorage.setItem(NAME_KEY, JSON.stringify(name));
    location.href = '/o/' + ref.id;
  } catch (err) { console.error(err); f.querySelector('.error').textContent = 'The order did not start. Try again.'; }
});

$('import-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('import-error').textContent = '';
  let menu;
  try { menu = JSON.parse($('import-json').value); }
  catch (err) { $('import-error').textContent = 'That is not valid JSON: ' + err.message; return; }
  try { menu = normalizeMenu(menu); }
  catch (err) { $('import-error').textContent = err.message; return; }
  try {
    await addDoc(collection(db, 'menus'), { ...menu, createdAt: serverTimestamp() });
    $('import-json').value = '';
    toast(`Saved ${menu.name}`);
    await loadMenus();
    $('h-menus').scrollIntoView({ behavior: 'smooth' });
  } catch (err) { console.error(err); $('import-error').textContent = 'The menu did not save. Try again.'; }
});

start();
