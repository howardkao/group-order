// Shared order page: browse the menu, add your own items, see the whole order.
// Data lives in Firestore: orders/{id}, orders/{id}/people/{uid}, orders/{id}/lines/{uid_itemId}.
import {
  auth, db, onAuthStateChanged, signInAnonymously,
  doc, collection, onSnapshot, setDoc, updateDoc, deleteDoc, serverTimestamp, increment,
  getDocFromServer, disableNetwork, enableNetwork,
} from '/fb.js';

const orderId = location.pathname.split('/')[2] || '';
const NAME_KEY = 'go:name';
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let uid = null;
let order = null;      // composed: order doc + people + lines
const raw = { order: undefined, people: undefined, lines: undefined };
let view = 'item';
let sheetItem = null;
let sheetQty = 1;
let sheetMine = null;  // your line as it was when the sheet opened, if you had one

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- derived data ----------
let money = (n) => '$' + n.toFixed(2);
const items = new Map(); // itemId -> item, in menu order
const me = () => order.people.find((p) => p.id === uid) || null;
const person = (id) => order.people.find((p) => p.id === id) || { name: 'Someone' };
const organizerName = () => order.people.find((p) => p.organizer)?.name || order.organizerName || 'the organizer';
const priceLabel = (it) => it.priceText || (it.price == null ? '' : money(it.price));
// Multi-price text ("S 18.95 / M 24.95 / L 29.95") gets its own line instead of squeezing the name.
const longPrice = (it) => (it.priceText || '').length > 14;
const canEdit = () => !order.locked || me()?.organizer;

function totals(lines) {
  let cents = 0, count = 0, unpriced = 0;
  for (const l of lines) {
    const it = items.get(l.itemId);
    count += l.qty;
    if (it?.price == null) unpriced += l.qty; else cents += Math.round(it.price * 100) * l.qty;
  }
  return { count, unpriced, text: money(cents / 100) + (unpriced ? ' +' : '') };
}

// ---------- rendering ----------
function compose() {
  if (raw.order === undefined || raw.people === undefined || raw.lines === undefined) return;
  if (raw.order === null) return notFound('This order link does not match any order.');
  const first = !order;
  order = {
    ...raw.order,
    people: raw.people.map((p) => ({ ...p, organizer: p.id === raw.order.organizerUid })),
    lines: raw.lines,
  };
  if (first) {
    try { const f = new Intl.NumberFormat(undefined, { style: 'currency', currency: order.menu.currency }); money = (n) => f.format(n); } catch {}
    order.menu.sections.forEach((s) => s.items.forEach((it) => items.set(it.id, it)));
    document.title = `${order.title || 'Group order'} at ${order.menu.name}`;
    renderMenu();
  }
  const rank = new Map([...items.keys()].map((id, i) => [id, i]));
  order.lines.sort((a, b) => rank.get(a.itemId) - rank.get(b.itemId));
  renderMasthead();
  renderMarks();
  renderTray();
  if ($('check').open) renderCheck();
  if (!me()) askName(); else if ($('join').open) $('join').close();
}

function notFound(msg) {
  $('masthead').innerHTML = `<h1>No order here</h1><p class="sub">${esc(msg)} Ask whoever sent the link to share it again.</p>`;
  document.querySelector('.sections-nav').hidden = true;
  $('menu').innerHTML = '';
  $('tray').hidden = true;
}

function renderMasthead() {
  const who = esc(organizerName());
  $('masthead').innerHTML = `
    <h1>${esc(order.menu.name)}</h1>
    <p class="sub">${order.title ? `<strong>${esc(order.title)}</strong>, started by ${who}` : `Group order started by ${who}`}</p>
    ${order.menu.note ? `<p class="sub">${esc(order.menu.note)}</p>` : ''}
    ${order.locked ? `<p class="closed-banner">Ordering is closed. ${who} is placing the order.</p>` : ''}
    <div class="actions"><button class="btn quiet small" type="button" id="invite">Copy invite link</button></div>`;
  $('invite').onclick = invite;
}

function renderMenu() {
  $('nav').innerHTML = order.menu.sections.map((s, i) => `<li><a href="#s${i}" data-i="${i}">${esc(s.name)}</a></li>`).join('');
  $('menu').innerHTML = order.menu.sections.map((s, i) => `
    <section id="s${i}" aria-labelledby="h${i}">
      <h2 id="h${i}">${esc(s.name)}</h2>
      ${s.note ? `<p class="section-note">${esc(s.note)}</p>` : ''}
      <ul class="items">${s.items.map((it) => `
        <li class="item" data-id="${it.id}">
          <button class="item-btn" type="button">
            <span class="item-head"><span class="item-name">${esc(it.name)}</span>${longPrice(it) ? '<span class="spacer"></span>' : `<span class="leader"></span><span class="price">${esc(priceLabel(it))}</span>`}<span class="add" aria-hidden="true">+</span></span>
            ${longPrice(it) ? `<span class="price-long">${esc(it.priceText)}</span>` : ''}
            ${it.description ? `<span class="item-desc">${esc(it.description)}</span>` : ''}
          </button>
          <ul class="marks"></ul>
        </li>`).join('')}
      </ul>
    </section>`).join('');

  // Highlight the section being read in the shortcut bar. The bar runs across
  // the top on narrow screens and down the side on wide ones.
  const bar = $('nav');
  const links = [...bar.querySelectorAll('a')];
  const sections = [...document.querySelectorAll('.menu section')];
  const sideways = () => getComputedStyle(bar).flexDirection !== 'column';
  let pinned = null; // a section the reader just jumped to; holds until they scroll by hand
  let shown = -1;
  const mark = () => {
    let i = pinned;
    if (i == null) {
      const line = (sideways() ? bar.parentElement.offsetHeight : 0) + 24;
      i = 0;
      sections.forEach((sec, n) => { if (sec.getBoundingClientRect().top <= line) i = n; });
      // At the very bottom the last sections can never reach the top line.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) i = sections.length - 1;
    }
    if (i === shown) return;
    shown = i;
    links.forEach((a, n) => a.setAttribute('aria-current', n === i));
    const a = links[i];
    if (a) bar.scrollTo({ left: a.offsetLeft - (bar.clientWidth - a.offsetWidth) / 2, top: a.offsetTop - (bar.clientHeight - a.offsetHeight) / 2 });
  };
  bar.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    pinned = Number(a.dataset.i);
    mark();
  });
  const unpin = () => { pinned = null; };
  ['wheel', 'touchmove', 'keydown', 'mousedown'].forEach((t) => window.addEventListener(t, (e) => {
    if (t === 'mousedown' && e.target.closest('#nav')) return;
    unpin();
  }, { passive: true }));
  window.addEventListener('scroll', mark, { passive: true });
  window.addEventListener('resize', () => { shown = -1; mark(); });
  // A mouse wheel over the top bar moves it sideways, since it has no scrollbar.
  bar.addEventListener('wheel', (e) => {
    if (!sideways() || bar.scrollWidth <= bar.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    bar.scrollLeft += e.deltaY;
  }, { passive: false });
  mark();
}

function renderMarks() {
  const byItem = new Map();
  for (const l of order.lines) (byItem.get(l.itemId) || byItem.set(l.itemId, []).get(l.itemId)).push(l);
  $('menu').classList.toggle('closed', !canEdit());
  document.querySelectorAll('.item').forEach((el) => {
    const lines = byItem.get(el.dataset.id) || [];
    const mine = lines.find((l) => l.personId === uid);
    const others = lines.filter((l) => l.personId !== uid);
    el.classList.toggle('mine', !!mine);
    const add = el.querySelector('.add');
    add.textContent = mine ? mine.qty : '+';
    el.querySelector('.marks').innerHTML =
      (mine ? `<li class="me"><button class="mine-mark" type="button"><span><b>In your order: ${mine.qty}</b>${mine.note ? ` <q>${esc(mine.note)}</q>` : ''}</span>${canEdit() ? '<span class="change">Change</span>' : ''}</button></li>` : '') +
      others.map((l) => `<li><b>${esc(person(l.personId).name)}</b> has ${l.qty}${l.note ? `: <q>${esc(l.note)}</q>` : ''}</li>`).join('');
  });
}

function renderTray() {
  const mine = totals(order.lines.filter((l) => l.personId === uid));
  const everyone = totals(order.lines);
  $('tray-mine').innerHTML = mine.count
    ? `<small>Your order</small><strong>${plural(mine.count, 'item')}, ${mine.text}</strong>`
    : `<small>Your order</small><strong>${order.locked ? 'Nothing added' : 'Tap a dish to add it'}</strong>`;
  $('open-check').textContent = `Whole order (${everyone.count})`;
  $('tray').hidden = false;
}

function renderCheck() {
  const all = totals(order.lines);
  const names = new Set(order.lines.map((l) => l.personId)).size;
  $('check-summary').textContent = all.count ? `${plural(all.count, 'item')} from ${names === 1 ? '1 person' : names + ' people'}` : '';
  document.querySelectorAll('.switch button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === view));

  const iAm = me();
  const label = (p) => esc(p.name) + (p.id === iAm?.id ? ' (you)' : '');
  const amount = (it, text) => (it.price == null ? esc(longPrice(it) ? 'not totaled' : it.priceText || '') : text);
  // Anyone in the order can change anyone's lines.
  const controls = (l) => {
    if (!iAm || !canEdit()) return '';
    const what = `${esc(items.get(l.itemId).name)} for ${esc(person(l.personId).name)}`;
    return `<span class="edit">
      <button class="step" type="button" data-step="-1" data-line="${esc(l.id)}" aria-label="One fewer ${what}"${l.qty <= 1 ? ' disabled' : ''}>&minus;</button>
      <span class="step-n">${l.qty}</span>
      <button class="step" type="button" data-step="1" data-line="${esc(l.id)}" aria-label="One more ${what}"${l.qty >= 99 ? ' disabled' : ''}>+</button>
      <button class="x" type="button" data-remove data-line="${esc(l.id)}" aria-label="Remove ${what}">Remove</button></span>`;
  };
  let html = '';

  if (!order.lines.length) {
    html = `<p class="empty">Nobody has added anything yet. Go back to the menu and tap a dish.</p>`;
  } else if (view === 'item') {
    order.menu.sections.forEach((s) => {
      const rows = s.items.map((it) => ({ it, lines: order.lines.filter((l) => l.itemId === it.id) })).filter((r) => r.lines.length);
      if (!rows.length) return;
      html += `<p class="section-label">${esc(s.name)}</p>`;
      for (const { it, lines } of rows) {
        const t = totals(lines);
        html += `<div class="row"><span class="n">${t.count}</span><span class="what"><span class="nm">${esc(it.name)}</span>${lines.map((l) =>
          `<span class="nt"><b>${label(person(l.personId))}</b>${l.qty > 1 ? ` &times;${l.qty}` : ''}${l.note ? `: ${esc(l.note)}` : ''}</span>${controls(l)}`).join('')}</span><span class="amt">${amount(it, t.text)}</span></div>`;
      }
    });
  } else {
    for (const p of order.people) {
      const lines = order.lines.filter((l) => l.personId === p.id);
      if (!lines.length) continue;
      html += `<div class="group"><div class="group-head"><span>${label(p)}</span><span>${totals(lines).text}</span></div>${lines.map((l) => {
        const it = items.get(l.itemId);
        return `<div class="row"><span class="n">${l.qty}</span><span class="what"><span class="nm">${esc(it.name)}</span>${l.note ? `<span class="nt">${esc(l.note)}</span>` : ''}${controls(l)}</span><span class="amt">${amount(it, money((it.price || 0) * l.qty))}</span></div>`;
      }).join('')}</div>`;
    }
    const waiting = order.people.filter((p) => !order.lines.some((l) => l.personId === p.id));
    if (waiting.length) html += `<p class="foot">Joined but nothing added yet: ${waiting.map(label).join(', ')}.</p>`;
  }

  if (order.lines.length) {
    html += `<div class="grand"><span>Total</span><span class="amt">${all.text}</span></div>
      <p class="foot">Before tax and tip.${all.unpriced ? ` Not counted: ${plural(all.unpriced, 'item')} without a fixed price.` : ''}</p>`;
  }
  // Redrawing replaces the buttons, so put keyboard focus back where it was.
  const at = document.activeElement?.closest?.('#tally [data-line]')?.dataset;
  $('tally').innerHTML = `<div class="tally">${html}</div>`;
  if (at) {
    const same = [...document.querySelectorAll('#tally [data-line]')].filter((b) => b.dataset.line === at.line && !b.disabled);
    (same.find((b) => b.dataset.step === at.step) || same[0])?.focus({ preventScroll: true });
  }

  $('check-actions').innerHTML = `
    ${order.lines.length ? `<button class="btn quiet" type="button" id="copy-text">Copy order as text</button>` : ''}
    ${iAm?.organizer ? `<button class="btn" type="button" id="lock">${order.locked ? 'Reopen ordering' : 'Close ordering'}</button>` : ''}`;
  if ($('copy-text')) $('copy-text').onclick = () => copy(orderText(), 'Order copied');
  if ($('lock')) $('lock').onclick = () => mutate(() => updateDoc(doc(db, 'orders', orderId), { locked: !order.locked }));
}

function orderText() {
  const out = [`${order.menu.name}${order.title ? ': ' + order.title : ''}`, ''];
  order.menu.sections.forEach((s) => s.items.forEach((it) => {
    const lines = order.lines.filter((l) => l.itemId === it.id);
    if (!lines.length) return;
    out.push(`${totals(lines).count} x ${it.name}`);
    for (const l of lines) out.push(`    ${person(l.personId).name}${l.qty > 1 ? ' x' + l.qty : ''}${l.note ? ': ' + l.note : ''}`);
  }));
  const all = totals(order.lines);
  out.push('', `Total: ${all.text} before tax and tip (${plural(all.count, 'item')})`, '', 'By person');
  for (const p of order.people) {
    const lines = order.lines.filter((l) => l.personId === p.id);
    if (lines.length) out.push(`${p.name}: ${totals(lines).text}`);
  }
  return out.join('\n');
}

// ---------- actions ----------
let toastTimer;
function toast(msg) {
  const t = $('toast');
  // An open dialog covers the page, so the message has to sit inside it to be seen.
  ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(t);
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { window.prompt('Copy this:', text); }
}

function invite() {
  const url = location.origin + location.pathname;
  if (navigator.share) navigator.share({ title: document.title, url }).catch(() => {});
  else copy(url, 'Invite link copied');
}

const explain = (e) => (e?.code === 'not-found' ? 'Someone already removed that.' : e?.code === 'permission-denied'
  ? (order?.locked ? 'Ordering is closed.' : 'That change is not allowed.')
  : 'That did not save. Check your connection and try again.');

// The page shows a change before the server confirms it, so say so if that takes a while.
async function mutate(fn) {
  const slow = setTimeout(() => toast('Still saving. Keep this page open.'), 4000);
  try { await fn(); return true; }
  catch (e) { console.error(e); toast(explain(e)); return false; }
  finally { clearTimeout(slow); }
}

function openSheet(itemId) {
  if (!canEdit()) return toast('Ordering is closed.');
  sheetItem = items.get(itemId);
  const mine = order.lines.find((l) => l.itemId === itemId && l.personId === uid);
  sheetMine = mine || null;
  sheetQty = mine?.qty || 1;
  $('sheet-name').textContent = sheetItem.name;
  $('sheet-desc').textContent = sheetItem.description || '';
  $('sheet-desc').hidden = !sheetItem.description;
  $('sheet-price').textContent = priceLabel(sheetItem);
  $('sheet-note').value = mine?.note || '';
  $('sheet-save').textContent = mine ? 'Save changes' : 'Add to order';
  $('sheet-remove').hidden = !mine;
  $('sheet-error').textContent = '';
  $('qty').textContent = sheetQty;
  $('sheet').showModal();
}

const lineRef = (itemId) => doc(db, 'orders', orderId, 'lines', `${uid}_${itemId}`);
// Changing a line that is already gone comes back as "not allowed"; say what really happened.
async function changeLine(ref, data) {
  try { await updateDoc(ref, data); }
  catch (e) { throw e?.code === 'permission-denied' && !order.lines.some((l) => l.id === ref.id) ? { code: 'not-found' } : e; }
}
function saveLine() {
  const note = $('sheet-note').value.trim().slice(0, 300);
  if (!sheetMine) return setDoc(lineRef(sheetItem.id), { uid, itemId: sheetItem.id, qty: sheetQty, note });
  // Someone else may have changed the quantity while the sheet was open; only overwrite it if you did too.
  return changeLine(lineRef(sheetItem.id), sheetQty === sheetMine.qty ? { note } : { note, qty: sheetQty });
}

$('menu').addEventListener('click', (e) => {
  const btn = e.target.closest('.item-btn, .mine-mark');
  if (btn && order) openSheet(btn.closest('.item').dataset.id);
});
$('qty-down').onclick = () => { sheetQty = Math.max(1, sheetQty - 1); $('qty').textContent = sheetQty; };
$('qty-up').onclick = () => { sheetQty = Math.min(99, sheetQty + 1); $('qty').textContent = sheetQty; };
$('sheet-cancel').onclick = () => $('sheet').close();
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });
$('sheet-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const adding = !sheetMine;
  const saved = mutate(saveLine);
  $('sheet').close();
  if (await saved) toast(adding ? 'Added to order' : 'Changes saved');
});
$('sheet-remove').onclick = async () => {
  const removed = mutate(() => deleteDoc(lineRef(sheetItem.id)));
  $('sheet').close();
  if (await removed) toast('Removed from order');
};

$('open-check').onclick = () => { renderCheck(); $('check').showModal(); $('check').scrollTop = 0; };
$('close-check').onclick = () => $('check').close();
document.querySelector('.switch').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  view = b.dataset.view; renderCheck();
});
$('tally').addEventListener('click', (e) => {
  const b = e.target.closest('[data-line]');
  if (!b) return;
  const ref = doc(db, 'orders', orderId, 'lines', b.dataset.line);
  // increment() so two people tapping at once both count.
  mutate(() => (b.dataset.step ? changeLine(ref, { qty: increment(Number(b.dataset.step)) }) : deleteDoc(ref)));
});

// ---------- joining ----------
function askName() {
  if ($('join').open) return;
  $('join-sub').textContent = `${organizerName()} started ${order.title ? `"${order.title}"` : 'a group order'} at ${order.menu.name}. Your name goes next to what you pick.`;
  $('join-name').value = store.get(NAME_KEY) || '';
  $('join').showModal();
}
$('join').addEventListener('cancel', (e) => e.preventDefault());
$('join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('join-name').value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { $('join-error').textContent = 'Enter your name.'; return; }
  try {
    await setDoc(doc(db, 'orders', orderId, 'people', uid), { name, joinedAt: serverTimestamp() });
    store.set(NAME_KEY, name);
    $('join').close();
  } catch (err) { console.error(err); $('join-error').textContent = 'That did not save. Check your connection and try again.'; }
});

// ---------- start: sign in quietly, then listen for live changes ----------
let stops = [];
let retryTimer;

function listen() {
  clearTimeout(retryTimer);
  stops.forEach((stop) => stop());
  const ref = doc(db, 'orders', orderId);
  // A listener that errors never comes back by itself, so start over shortly.
  const fail = (e) => {
    console.error(e);
    if (!order) notFound('This order could not be loaded.');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(listen, 3000);
  };
  const when = (p) => p.joinedAt?.toMillis?.() ?? Date.now();
  stops = [
    onSnapshot(ref, (s) => { raw.order = s.exists() ? s.data() : null; compose(); }, fail),
    onSnapshot(collection(ref, 'people'), (s) => {
      raw.people = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => when(a) - when(b));
      compose();
    }, fail),
    onSnapshot(collection(ref, 'lines'), (s) => {
      raw.lines = s.docs.map((d) => ({ id: d.id, personId: d.data().uid, ...d.data() }));
      compose();
    }, fail),
  ];
}

// After a phone sleeps or changes networks the live connection can go quiet without
// closing, and Firestore takes most of a minute to notice. Ask the server for one small
// document; if no answer comes, reconnect, which also catches up on anything missed.
let checking = false;
async function checkConnection(wait) {
  if (checking || document.hidden || !uid) return;
  checking = true;
  let timer;
  try {
    await Promise.race([
      getDocFromServer(doc(db, 'orders', orderId, 'people', uid)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer')), wait); }),
    ]);
  } catch {
    try { await disableNetwork(db); } finally { await enableNetwork(db); }
  } finally { clearTimeout(timer); checking = false; }
}

function start() {
  if (!/^[A-Za-z0-9]{6,40}$/.test(orderId)) return notFound('This order link is not complete.');
  // Signing in or out on the home page in another tab changes who this tab is, too.
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      uid = null;
      try { await signInAnonymously(auth); }
      catch (e) { console.error(e); if (order) toast('Lost the connection. Reload the page.'); else notFound('This order could not be loaded.'); }
      return;
    }
    if (user.uid === uid) return;
    uid = user.uid;
    raw.order = raw.people = raw.lines = undefined;
    listen();
  });
  setInterval(() => checkConnection(4000), 10000);
  const wake = () => checkConnection(2000);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
  window.addEventListener('online', wake);
}
start();
