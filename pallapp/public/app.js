// Pallsporing – Klokkargarden. Grensesnitt (ingen rammeverk, ingen byggesteg).
// All data lagres i den felles databasen via /api. Nettleseren husker bare sist brukte
// verpedato/antall brett, og en påbegynt leveringsrute som ikke er registrert ennå.

const EGG_PER_TRAY = 30;
const PALLET_SIZES = [200, 228];
const view = document.getElementById('view');
const dialog = document.getElementById('dialog');
let me = { user: '' };

/** Dagens dato i Norge (ÅÅÅÅ-MM-DD). Regnes ut hver gang den brukes, slik at appen
 *  ikke henger igjen på gårsdagen når den står åpen over natten. */
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' }).format(new Date());
let renderedDay = today();
let deliveryDateMemo = null; // sist valgte leveringsdato samme dag
let onResume = null; // kjøres når appen tas fram igjen (settes av skjermbildet som vises)

// ---------------------------------------------------------------------------
// Hjelpere
// ---------------------------------------------------------------------------

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const nf = new Intl.NumberFormat('nb-NO');
const num = (n) => nf.format(n);
const fmtDate = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '');
const period = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);
const fmtTime = (iso) =>
  new Date(iso).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Oslo' });
const weekday = new Intl.DateTimeFormat('nb-NO', { weekday: 'long', timeZone: 'UTC' });
const addDays = (s, n) => new Date(Date.parse(`${s}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** «23.12», med årstall når det ikke er i år. */
const shortDate = (s) => (s.slice(0, 4) === today().slice(0, 4) ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : fmtDate(s));
const shortPeriod = (a, b) => (a === b ? shortDate(a) : a.slice(0, 7) === b.slice(0, 7) ? `${a.slice(8, 10)}.–${shortDate(b)}` : `${shortDate(a)}–${shortDate(b)}`);
const relDay = (s) => ({ [today()]: 'I dag', [addDays(today(), 1)]: 'I morgen', [addDays(today(), -1)]: 'I går' })[s];
const dayName = (s) => {
  const wd = weekday.format(new Date(`${s}T12:00:00Z`));
  return `${relDay(s) || wd[0].toUpperCase() + wd.slice(1)} ${shortDate(s)}`;
};
const longDate = (s) => `${relDay(s) ? `${relDay(s).toLowerCase()}, ` : ''}${weekday.format(new Date(`${s}T12:00:00Z`))} ${fmtDate(s)}`;
const count = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const trayTotal = (list) => list.reduce((n, p) => n + p.trays, 0);
/** «4 × 200, 2 × 228» – lagerbeholdning fordelt på pallstørrelse. */
const sizeSplit = (list) => {
  const n = new Map();
  for (const p of list) n.set(p.trays, (n.get(p.trays) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t, k]) => `${k} × ${num(t)}`).join(', ') + (n.size > 3 ? ' m.m.' : '');
};
const orderText = (p) => p.order_ref || (p.order_missing ? 'Mangler' : '–');
const eggs = (trays) => `${num(trays)} brett (${num(trays * EGG_PER_TRAY)} egg)`;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      method === 'GET'
        ? 'Får ikke kontakt med serveren. Sjekk nettet og prøv igjen.'
        : 'Fikk ikke bekreftet lagringen. Sjekk nettet og prøv igjen. Samme pall kan ikke lagres to ganger.',
    );
  }
  if (res.type === 'opaqueredirect' || res.status === 401) {
    showLoginExpired();
    throw new ApiError('Innloggingen er utløpt. Last siden på nytt og logg inn. Ingenting ble lagret.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ikke JSON */
  }
  if (!data && res.status === 403) {
    showLoginExpired();
    throw new ApiError('Ingen tilgang eller utløpt innlogging. Last siden på nytt. Ingenting ble lagret.');
  }
  if (!res.ok || !data) {
    throw new ApiError(data?.error || `Serverfeil (${res.status}). Ingenting ble lagret.`, res.status);
  }
  return data;
}

function showLoginExpired() {
  if (document.getElementById('login-expired')) return;
  document.body.prepend(
    h('div', { id: 'login-expired', class: 'msg msg-warn', style: 'margin:12px' },
      'Innloggingen er utløpt. ',
      h('button', { class: 'btn-primary btn-sm', onclick: () => location.reload() }, 'Logg inn på nytt')),
  );
}

function msg(kind, title, sub) {
  return h('div', { class: `msg msg-${kind}`, role: kind === 'err' ? 'alert' : 'status' },
    kind === 'ok' ? h('span', { class: 'big' }, '✓ ', title) : title,
    sub ? h('span', { class: 'sub' }, sub) : null);
}

function setMsg(container, node) {
  container.replaceChildren(...(node ? [node] : []));
  if (node) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
}

function setTitle(t) {
  document.getElementById('title').textContent = t;
  document.title = `${t} – Pallsporing`;
}

const sectionHead = (title, note) => h('div', { class: 'sechead' }, h('h2', {}, title), h('span', { class: 'muted' }, note));

/** Pall som liten brikke: nummer, brett og verpedato. Åpner pallsiden. */
const palletLink = (p) => h('a', { class: `pal${p.blocked ? ' sperret' : ''}${p.voided ? ' void' : ''}`, href: `#pall/${p.id}` },
  h('b', {}, p.pallet_no), h('small', {}, p.blocked ? 'Sperret' : p.recall_ids.length ? 'Berørt' : `${num(p.trays)} · ${shortPeriod(p.lay_from, p.lay_to)}`));

/** Rad med store valgknapper der ett valg er aktivt. */
function segment(options, onPick, extra = '') {
  const btns = options.map(([v, t, sub]) => h('button', { type: 'button', class: 'seg', 'data-v': v, onclick: () => onPick(v) },
    h('b', {}, t), sub ? h('small', {}, sub) : null));
  return {
    el: h('div', { class: `segs ${extra}`, style: `--n:${options.length}` }, btns),
    set: (v) => btns.forEach((b, i) => {
      b.classList.toggle('on', options[i][0] === v);
      b.setAttribute('aria-pressed', String(options[i][0] === v));
    }),
  };
}

function badges(p) {
  const out = [h('span', { class: `badge b-${p.status}` }, { lager: 'På lager', levert: 'Levert', annullert: 'Annullert' }[p.status])];
  if (p.blocked) out.push(h('span', { class: 'badge b-sperret' }, 'Sperret'));
  if (p.recall_ids?.length) out.push(h('span', { class: 'badge b-berort' }, 'Berørt'));
  return out;
}

const store = {
  get(k) {
    try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignorer */ }
  },
};

/** Knapp som låses mens en lagring pågår (hindrer dobbeltklikk). */
async function busy(button, text, fn) {
  const old = button.textContent;
  button.disabled = true;
  button.textContent = text;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = old;
  }
}

const clean = (children) => children.flat(Infinity).filter((c) => c != null && c !== false);

/** Tegner en visning (lister flates ut, tomme verdier hoppes over). */
function render(...children) {
  view.replaceChildren(...clean(children));
}

function openDialog(title, ...children) {
  // Fokus settes på overskriften, slik at dialogen alltid åpnes fra toppen.
  dialog.replaceChildren(h('h2', { class: 'dialogtitle', tabIndex: -1, autofocus: true }, title), ...clean(children));
  dialog.showModal();
  dialog.scrollTop = 0;
}
function closeDialog() {
  dialog.close();
}

let storesCache = null;
async function loadStores(force = false) {
  if (!storesCache || force) storesCache = (await api('GET', '/api/stores')).stores;
  return storesCache;
}

function storeOptions(stores, selected, emptyLabel = 'Velg butikk …') {
  return [
    h('option', { value: '' }, emptyLabel),
    ...stores.map((s) => h('option', { value: s.id, selected: String(s.id) === String(selected) }, s.name)),
  ];
}

// ---------------------------------------------------------------------------
// 1. Ny pall
// ---------------------------------------------------------------------------

async function viewNew() {
  setTitle('Ny pall');
  const last = store.get('pall.sist') || {};
  const sameDay = last.dato === today();

  // --- Pallnummer: neste nummer vises stort, slik det står på kortet ---
  let next = null;      // forslag fra serveren
  let manual = false;   // brukeren skriver nummeret selv
  const bigNo = h('div', { class: 'bigno', id: 'next_no' }, '…');
  const no = h('input', {
    class: 'big', id: 'pallet_no', inputMode: 'numeric', autocomplete: 'off', autocapitalize: 'characters',
    enterKeyHint: 'done', maxLength: 20, 'aria-label': 'Pallnummer', oninput: () => upd(),
  });
  const switchBtn = h('button', { type: 'button', class: 'btn-link', id: 'other_no', onclick: () => {
    manual = !manual;
    no.value = '';
    upd();
    if (manual) no.focus();
  } });
  const noHint = h('span');
  const noCard = h('div', { class: 'card nocard' }, bigNo, no, h('div', { class: 'nohint' }, noHint, ' ', switchBtn));
  const noValue = () => (manual || !next ? no.value.trim() : next);

  async function loadNext() {
    try {
      next = (await api('GET', '/api/next-pallet-no')).next;
    } catch { /* behold forrige forslag; serveren stopper uansett et nummer som er brukt */ }
    upd();
  }

  // --- Verpedato: i går, i dag, eller egne datoer ---
  const yesterday = addDays(today(), -1);
  const from = h('input', { type: 'date', id: 'lay_from', max: today(), value: today() });
  const to = h('input', { type: 'date', id: 'lay_to', max: today() });
  let day = 'idag';
  if (sameDay && last.fra) {
    const single = !last.til || last.til === last.fra;
    day = single && last.fra === today() ? 'idag' : single && last.fra === yesterday ? 'igar' : 'annen';
    from.value = last.fra;
    to.value = single ? '' : last.til;
  }
  const dayBtns = segment([
    ['igar', 'I går', shortDate(yesterday)],
    ['idag', 'I dag', shortDate(today())],
  ], (v) => { day = v; upd(); });
  const dayLink = h('button', { type: 'button', class: 'btn-link', id: 'other_day', onclick: () => { day = 'annen'; upd(); } },
    'Annen dato eller flere dager');
  const dayBox = h('div', { class: 'row daterow' }, field('Verpet fra', from), field('Til (hvis flere dager)', to));
  const layFrom = () => (day === 'idag' ? today() : day === 'igar' ? yesterday : from.value);
  const layTo = () => (day === 'annen' && to.value ? to.value : layFrom());

  // --- Pallstørrelse ---
  let size = PALLET_SIZES.includes(last.brett) ? last.brett : null;
  const other = h('input', { id: 'trays_other', inputMode: 'numeric', pattern: '[0-9]*', 'aria-label': 'Annet antall brett', placeholder: 'Antall brett', oninput: () => upd() });
  const sizeBtns = segment(PALLET_SIZES.map((n) => [n, String(n), 'brett']), (v) => { size = v; upd(); }, 'big');
  const otherLink = h('button', { type: 'button', class: 'btn-link', id: 'other_size', onclick: () => { size = 'annet'; upd(); other.focus(); } }, 'Annet antall');
  if (Number.isInteger(last.brett) && !PALLET_SIZES.includes(last.brett)) {
    size = 'annet';
    other.value = last.brett;
  }
  const trayValue = () => (size === 'annet' ? Number(other.value) : size);

  // --- Lagreknappen står fast nederst, med kvitteringen rett over ---
  const status = h('div', { class: 'dockmsg' });
  const save = h('button', { type: 'submit', class: 'btn-primary btn-block', id: 'save' });
  let locked = false;
  function upd() {
    const auto = !manual && !!next;
    bigNo.classList.toggle('hidden', !auto);
    no.classList.toggle('hidden', auto);
    bigNo.textContent = next || '';
    noHint.textContent = auto ? 'Står dette på kortet?' : 'Skriv nummeret som står på kortet.';
    switchBtn.textContent = auto ? 'Annet nummer' : `Bruk ${next}`;
    switchBtn.classList.toggle('hidden', !next);
    dayBtns.set(day);
    dayBox.classList.toggle('hidden', day !== 'annen');
    dayLink.classList.toggle('hidden', day === 'annen');
    sizeBtns.set(size);
    other.classList.toggle('hidden', size !== 'annet');
    otherLink.classList.toggle('hidden', size === 'annet');
    if (!locked) save.textContent = noValue() ? `Lagre pall ${noValue()}` : 'Lagre pall';
  }

  const todayList = h('div');
  const form = h('form', { class: 'screen', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (locked) return;
    const body = { pallet_no: noValue(), lay_from: layFrom(), lay_to: layTo(), trays: trayValue() };
    // Rask kontroll i nettleseren; serveren kontrollerer alt på nytt.
    const errs = [];
    if (!body.pallet_no) errs.push('Skriv inn pallnummer.');
    if (!body.lay_from) errs.push('Velg verpedato.');
    if (body.lay_from && body.lay_from > body.lay_to) errs.push('Verpedato fra kan ikke være senere enn til.');
    if (!Number.isInteger(body.trays) || body.trays <= 0) errs.push(size ? 'Antall brett må være et positivt heltall.' : 'Velg pallstørrelse.');
    if (errs.length) return setMsg(status, msg('err', errs.join(' ')));

    locked = true;
    save.disabled = true;
    save.textContent = 'Lagrer …';
    try {
      const { pallet: p } = await api('POST', '/api/pallets', body);
      store.set('pall.sist', { dato: today(), fra: p.lay_from, til: p.lay_to, brett: p.trays });
      setMsg(status, h('div', { class: 'msg msg-ok slim', role: 'status' },
        h('div', {}, h('b', {}, `✓ Pall ${p.pallet_no} er lagret`), h('span', { class: 'sub' }, `${num(p.trays)} brett · verpet ${shortPeriod(p.lay_from, p.lay_to)}`)),
        h('a', { href: `#pall/${p.id}` }, 'Rett')));
      save.textContent = `✓ ${p.pallet_no} lagret`;
      navigator.vibrate?.(60);
      no.value = '';
      manual = false;
      renderToday(todayList);
      // Knappen er låst et øyeblikk etter lagring, slik at et dobbelttrykk ikke registrerer neste pall.
      await Promise.all([loadNext(), new Promise((r) => setTimeout(r, 1200))]);
    } catch (err) {
      // Nummeret byttes bare når serveren sier at det er brukt. Ved nettfeil blir det stående, slik at
      // et nytt forsøk aldri registrerer neste nummer på samme kort.
      const used = err.status === 409;
      if (used && !manual) await loadNext();
      setMsg(status, msg('err', used ? `Pall ${body.pallet_no} er allerede registrert. Kontroller nummeret på kortet.` : err.message));
    } finally {
      locked = false;
      save.disabled = false;
      upd();
    }
  } },
  noCard,
  h('div', { class: 'cols' },
    h('section', {}, h('h2', {}, 'Verpet'), dayBtns.el, dayLink, dayBox),
    h('section', {}, h('h2', {}, 'Størrelse'), sizeBtns.el, otherLink, other)),
  todayList,
  h('div', { class: 'dock' }, status, save));

  render(form);
  upd();
  renderToday(todayList);
  loadNext();
  // Når telefonen tas opp igjen kan andre ha registrert paller: hent neste nummer på nytt.
  onResume = () => { if (!manual && !locked) loadNext(); };
}

async function renderToday(container) {
  try {
    const { pallets } = await api('GET', '/api/pallets?limit=200');
    const packed = pallets.filter((p) => p.packed_date === today() && !p.voided);
    if (!packed.length) return container.replaceChildren();
    container.replaceChildren(
      sectionHead('Pakket i dag', `${count(packed.length, 'pall', 'paller')} · ${num(trayTotal(packed))} brett`),
      h('div', { class: 'pals' }, packed.slice(0, 12).map(palletLink)));
  } catch {
    container.replaceChildren();
  }
}

// ---------------------------------------------------------------------------
// 2. Levering
// ---------------------------------------------------------------------------
// Butikken velges først, og butikkene er selve ruten: hver butikk viser hva den får.
// Ruten lagres på telefonen til den er registrert, så den tåler fanebytte og omlasting.

const ROUTE_KEY = 'pall.rute';
const STORES_SHOWN = 9; // resten ligger bak «Alle butikker» når det er minst tre til

function savedRoute() {
  const r = store.get(ROUTE_KEY);
  return r && r.user === me.user && Array.isArray(r.stops) && r.stops.some((s) => s.pallets?.length) ? r : null;
}
/** Prikk på fanen så lenge en rute er påbegynt, men ikke registrert. */
function updRouteDot() {
  const on = !!savedRoute();
  const tab = document.querySelector('.tabs a[data-tab=levering]');
  tab.classList.toggle('dot', on);
  tab.title = on ? 'Du har en rute som ikke er registrert' : '';
}

async function viewDelivery(flash) {
  setTitle('Levering');
  const result = h('div', {}, flash);
  render(result, h('p', { class: 'muted' }, 'Laster paller …'));

  let pallets, stores;
  try {
    [{ pallets }, stores] = await Promise.all([api('GET', '/api/pallets?status=leverbar&limit=1000'), loadStores(true)]);
  } catch (err) {
    return render(msg('err', err.message));
  }
  pallets.sort((a, b) => a.pallet_no.localeCompare(b.pallet_no, 'nb', { numeric: true }));
  const byId = new Map(pallets.map((p) => [p.id, p]));

  // --- Ruten: butikk-id → { order, pallets: Set } ---
  const stops = new Map();
  let current = null;
  let date = deliveryDateMemo?.day === today() ? deliveryDateMemo.value : today();
  const saved = savedRoute();
  if (saved) {
    const gone = [];
    for (const s of saved.stops) {
      if (!stores.some((x) => x.id === s.store)) continue;
      const ids = s.pallets.filter((p) => byId.has(p.id) || !gone.push(p.no)).map((p) => p.id);
      if (ids.length || s.order) stops.set(s.store, { order: s.order || '', pallets: new Set(ids) });
    }
    date = saved.date || date;
    const notes = [];
    if (gone.length) notes.push(`${gone.length === 1 ? 'Pall' : 'Pallene'} ${gone.join(', ')} er ikke lenger på lager og er tatt ut av ruten.`);
    if (saved.day !== today() && stops.size) notes.push(`Ruten ble påbegynt ${fmtDate(saved.day)} og er ikke registrert. Kontroller leveringsdatoen.`);
    if (notes.length) result.append(msg('warn', notes.join(' ')));
  }
  const filled = () => [...stops].filter(([, s]) => s.pallets.size)
    .map(([id, s]) => ({ store: stores.find((x) => x.id === id), order: s.order.trim(), pallets: pallets.filter((p) => s.pallets.has(p.id)) }));
  function persist() {
    if (date) deliveryDateMemo = { day: today(), value: date };
    store.set(ROUTE_KEY, !stops.size ? null : {
      user: me.user, day: today(), date,
      stops: [...stops].map(([id, s]) => ({ store: id, order: s.order, pallets: [...s.pallets].map((i) => ({ id: i, no: byId.get(i).pallet_no })) })),
    });
    updRouteDot();
  }

  // --- Leveringsdato ---
  const tomorrow = addDays(today(), 1);
  let otherDate = date !== today() && date !== tomorrow;
  const dateInput = h('input', { type: 'date', id: 'delivery_date', 'aria-label': 'Leveringsdato', value: date, onchange: () => { date = dateInput.value; upd(); persist(); } });
  const dateBtns = segment([
    ['idag', 'I dag', shortDate(today())],
    ['imorgen', 'I morgen', shortDate(tomorrow)],
    ['annen', 'Annen dato', ''],
  ], (v) => {
    otherDate = v === 'annen';
    if (!otherDate) date = v === 'idag' ? today() : tomorrow;
    dateInput.value = date;
    upd();
    persist();
  });

  // --- Butikker, sist brukte først ---
  const recent = (list) => [...list].sort((a, b) => (b.last_delivery || '').localeCompare(a.last_delivery || '') || a.name.localeCompare(b.name, 'nb'));
  let showAll = stores.length < STORES_SHOWN + 3;
  const shops = h('div', { class: 'shops' });
  let shopEls = [];
  function drawShops() {
    shopEls = recent(stores).map((s) => {
      const sub = h('small');
      const el = h('button', { type: 'button', class: 'shop', onclick: () => pick(s.id) }, h('b', {}, s.name), sub);
      return { s, el, sub };
    });
    const extra = h('button', { type: 'button', class: 'shop ghost', id: 'all_stores', onclick: () => { showAll = true; upd(); } },
      h('b', {}, `Alle butikker (${stores.length})`));
    const add = h('button', { type: 'button', class: 'shop ghost', id: 'new_store', onclick: newStore }, h('b', {}, '+ Ny butikk'));
    shops.replaceChildren(...shopEls.map((x) => x.el), extra, add);
    shops._extra = extra;
  }
  function pick(id) {
    // Butikker som ble trykket på uten at noe ble fylt inn, blir ikke med i ruten.
    if (current !== null && current !== id) {
      const s = stops.get(current);
      if (s && !s.pallets.size && !s.order.trim()) stops.delete(current);
    }
    current = id;
    if (!stops.has(id)) stops.set(id, { order: '', pallets: new Set() });
    order.value = stops.get(id).order;
    setMsg(result, null);
    upd();
    // På telefon ligger pallene på én rad som sveipes: vis de valgte, ellers de laveste numrene.
    const first = palEls.find((x) => x.el.classList.contains('on'))?.el;
    palBox.scrollLeft = first ? first.offsetLeft - palBox.offsetLeft - 16 : 0;
    // Hold valgt butikk og raden etter synlig over pallvalget, så neste trykk ikke krever rulling.
    const vis = [...shops.children].filter((el) => !el.classList.contains('hidden'));
    const at = vis.indexOf(shopEls.find((x) => x.s.id === id).el);
    vis[Math.min(at + 2, vis.length - 1)].scrollIntoView({ block: 'nearest' });
    vis[at].scrollIntoView({ block: 'nearest' });
  }
  function newStore() {
    openDialog('Ny butikk', storeForm(null, async (s) => {
      stores = await loadStores(true);
      closeDialog();
      drawShops();
      pick(s.id);
    }, closeDialog));
  }

  // --- Ordrenummer og paller for valgt butikk ---
  const order = h('input', { id: 'order_ref', inputMode: 'numeric', autocomplete: 'off', maxLength: 60, enterKeyHint: 'done',
    placeholder: 'Kan legges inn senere',
    oninput: () => { stops.get(current).order = order.value; upd(); persist(); },
    onkeydown: (e) => { if (e.key === 'Enter') order.blur(); } });
  const filter = h('input', { type: 'search', class: 'finn', placeholder: 'Finn pall', inputMode: 'numeric', 'aria-label': 'Finn pallnummer', oninput: () => upd() });
  const manyPallets = pallets.length > 24;
  if (manyPallets) order.placeholder = 'Kan vente';
  const orderField = h('div', { class: `orderrow${manyPallets ? ' tre' : ''}` },
    h('label', { htmlFor: 'order_ref' }, 'Ordrenr.'), order, manyPallets ? filter : null);
  const palEls = pallets.map((p) => ({ p, el: h('button', { type: 'button', class: 'pal', onclick: () => {
    const set = stops.get(current).pallets;
    set.has(p.id) ? set.delete(p.id) : set.add(p.id);
    upd();
    persist();
  } }, h('b', {}, p.pallet_no), h('small', {}, `${num(p.trays)} · ${shortPeriod(p.lay_from, p.lay_to)}`)) }));
  const palHead = sectionHead('Paller på lager', '');
  const palHint = h('p', { class: 'muted' });
  const palBox = h('div', { class: 'pals' }, palEls.map((x) => x.el));
  let pickBox;
  const clear = h('button', { type: 'button', class: 'btn-link', id: 'clear_route', onclick: () => {
    if (!confirm('Tømme ruten? Ingenting er registrert ennå.')) return;
    stops.clear();
    current = null;
    order.value = '';
    persist();
    upd();
  } }, 'Tøm');

  const sum = h('span');
  const go = h('button', { type: 'button', class: 'btn-primary btn-block', id: 'review', onclick: review });

  function upd() {
    dateBtns.set(otherDate ? 'annen' : date === today() ? 'idag' : 'imorgen');
    dateInput.classList.toggle('hidden', !otherDate);

    shopEls.forEach(({ s, el, sub }, i) => {
      const stop = stops.get(s.id);
      const n = stop?.pallets.size || 0;
      const on = current === s.id;
      el.classList.toggle('on', on);
      el.classList.toggle('done', !on && n > 0);
      el.classList.toggle('hidden', !showAll && i >= STORES_SHOWN && !on && !stop);
      el.setAttribute('aria-pressed', String(on));
      sub.textContent = n ? `${count(n, 'pall', 'paller')} · ${stop.order.trim() || 'uten ordrenr.'}` : on ? 'Velg paller' : '';
    });
    shops._extra.classList.toggle('hidden', showAll || shopEls.every((x) => !x.el.classList.contains('hidden')));

    const name = stores.find((s) => s.id === current)?.name;
    orderField.classList.toggle('hidden', !name);
    order.setAttribute('aria-label', `Ordrenummer for ${name || ''}`);

    const taken = new Set([...stops].filter(([id]) => id !== current).flatMap(([, s]) => [...s.pallets]));
    const mine = stops.get(current)?.pallets || new Set();
    const q = filter.value.trim().toUpperCase();
    for (const { p, el } of palEls) {
      el.classList.toggle('hidden', taken.has(p.id) || (!!q && !p.pallet_no.includes(q) && !mine.has(p.id)));
      el.classList.toggle('on', mine.has(p.id));
      el.setAttribute('aria-pressed', String(mine.has(p.id)));
    }
    const left = pallets.length - taken.size - mine.size;
    palHead.lastChild.textContent = pallets.length ? `${left} igjen` : '';
    palHint.textContent = !pallets.length ? 'Ingen paller på lager. Registrer dem under Ny pall først.'
      : current === null ? 'Velg butikk først.' : left + mine.size === 0 ? 'Alle paller er fordelt på butikkene.' : '';
    palHint.classList.toggle('hidden', !palHint.textContent);
    palBox.classList.toggle('hidden', current === null);
    pickBox.classList.toggle('active', current !== null);

    const f = filled();
    const all = f.flatMap((l) => l.pallets);
    sum.textContent = f.length
      ? `${count(f.length, 'butikk', 'butikker')} · ${count(all.length, 'pall', 'paller')} · ikke registrert ennå`
      : current === null ? 'Velg butikk' : 'Velg paller';
    go.textContent = f.length > 1 ? `Se over ${f.length} leveringer` : 'Se over leveringen';
    go.disabled = !f.length;
    clear.classList.toggle('hidden', !f.length);
  }

  function review() {
    const lines = filled();
    const forgotten = [...stops].filter(([, s]) => !s.pallets.size && s.order.trim()).map(([id]) => stores.find((x) => x.id === id).name);
    if (forgotten.length) return setMsg(result, msg('err', `${forgotten.join(', ')} har ordrenummer, men ingen paller. Velg paller eller fjern ordrenummeret.`));
    if (!date) return setMsg(result, msg('err', 'Velg leveringsdato.'));
    const all = lines.flatMap((l) => l.pallets);
    const missing = lines.filter((l) => !l.order).length;
    const errBox = h('div');
    const ok = h('button', { class: 'btn-primary btn-block', id: 'confirm', onclick: () => busy(ok, 'Lagrer …', async () => {
      try {
        const { deliveries } = await api('POST', '/api/deliveries/batch', {
          delivery_date: date,
          deliveries: lines.map((l) => ({ store_id: l.store.id, order_ref: l.order, pallet_ids: l.pallets.map((p) => p.id) })),
        });
        stops.clear();
        persist();
        closeDialog();
        window.scrollTo(0, 0);
        viewDelivery(receipt(deliveries));
      } catch (err) {
        setMsg(errBox, msg('err', err.message));
      }
    }) }, lines.length === 1 ? 'Registrer levering' : `Registrer ${lines.length} leveringer`);
    openDialog(
      lines.length === 1 ? 'Stemmer leveringen?' : 'Stemmer ruten?',
      h('p', { class: `when-line${date === today() ? '' : ' warn'}` }, `Leveres ${longDate(date)}`),
      h('ul', { class: 'stoplist' }, lines.map((l) => h('li', {},
        h('div', {}, h('b', {}, l.store.name), h('span', { class: l.order ? 'muted' : 'miss' }, l.order || 'Uten ordrenr.')),
        l.pallets.map((p) => h('div', {}, h('span', {}, `Pall ${p.pallet_no}`), h('span', {}, `${num(p.trays)} brett`)))))),
      h('div', { class: 'dialogdock' },
        h('p', {}, h('b', {}, `${count(all.length, 'pall', 'paller')} · ${eggs(trayTotal(all))}`)),
        missing ? h('p', { class: 'small' }, `${missing === lines.length && missing > 1 ? 'Alle' : missing} mangler ordrenummer. Du kan legge dem inn i Oversikt når de er klare i Tripletex.`) : null,
        errBox, ok, h('button', { class: 'btn-block plain', onclick: closeDialog }, 'Gå tilbake og endre')),
    );
  }

  function receipt(ds) {
    const paller = ds.flatMap((d) => d.pallets);
    const missing = ds.filter((d) => !d.delivery.order_ref).length;
    return h('div', { class: 'msg msg-ok', role: 'status' },
      h('span', { class: 'big' }, `✓ ${count(ds.length, 'levering', 'leveringer')} registrert`),
      h('span', { class: 'sub' }, `${count(paller.length, 'pall', 'paller')} · ${eggs(trayTotal(paller))} · ${longDate(ds[0].delivery.delivery_date)}`),
      h('ul', { class: 'receipt' }, ds.map((d) => h('li', {}, h('b', {}, d.delivery.store_name), ` ${d.pallets.map((p) => p.pallet_no).join(', ')}`))),
      missing ? h('a', { href: '#oversikt?status=mangler' }, `Legg inn ordrenummer (${missing} mangler)`) : null);
  }

  drawShops();
  render(
    h('div', { class: 'screen' },
      result,
      h('div', { class: 'cols lev' },
        h('div', {},
          h('section', { class: 'when' }, h('h2', {}, 'Leveres'), dateBtns.el, dateInput),
          h('section', { 'aria-label': 'Butikk' }, shops)),
        pickBox = h('section', { id: 'pick' },
          orderField,
          palHead, palHint,
          palBox)),
      h('div', { class: 'dock' }, h('div', { class: 'docksum' }, sum, clear), go)),
  );
  upd();
  persist();
}

function storeForm(s, onSaved, onCancel) {
  const name = h('input', { value: s?.name || '', maxLength: 100, autocomplete: 'off' });
  const phone = h('input', { type: 'tel', value: s?.phone || '', maxLength: 40 });
  const email = h('input', { type: 'email', value: s?.email || '', maxLength: 120 });
  const reason = h('input', { maxLength: 300, placeholder: 'f.eks. skrivefeil i navnet' });
  const out = h('div');
  const btn = h('button', { type: 'submit', class: 'btn-primary btn-sm' }, s ? 'Lagre endring' : 'Lagre butikk');
  return h('form', { class: 'storeform', onsubmit: async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await busy(btn, 'Lagrer …', async () => {
      try {
        const body = { name: name.value, phone: phone.value, email: email.value };
        const r = s
          ? await api('PUT', `/api/stores/${s.id}`, { ...body, reason: reason.value })
          : await api('POST', '/api/stores', body);
        setMsg(out, msg('ok', `Butikken «${r.store.name}» er lagret`));
        await onSaved(r.store);
      } catch (err) {
        setMsg(out, msg('err', err.message));
      }
    });
  } },
  field('Butikknavn', name),
  h('div', { class: 'row stack-sm' }, field('Telefon (valgfritt)', phone), field('E-post (valgfritt)', email)),
  s ? field('Årsak til endringen', reason) : null,
  out,
  h('div', { class: 'actions' }, btn, onCancel ? h('button', { type: 'button', class: 'btn-sm', onclick: onCancel }, 'Avbryt') : null));
}

// ---------------------------------------------------------------------------
// 3. Oversikt og søk
// ---------------------------------------------------------------------------

const FIRST_PAGE = 100;
const MAX_ROWS = 1000;

async function viewOverview(params) {
  setTitle('Oversikt');
  const q = new URLSearchParams(params || '');
  const stores = await loadStores(true).catch(() => []);
  let limit = FIRST_PAGE;
  let seq = 0;

  // Søket ligger i adressen, slik at «Tilbake» fra en pall viser samme treff.
  function setQ(k, v) {
    v ? q.set(k, v) : q.delete(k);
    history.replaceState(null, '', `#oversikt${q.size ? `?${q}` : ''}`);
    load();
  }
  const filters = () => {
    const f = new URLSearchParams(q);
    f.delete('velg');
    return f;
  };

  let timer;
  const search = h('input', {
    type: 'search', id: 'q', value: q.get('q') || '', placeholder: 'Søk pall, butikk eller ordre', 'aria-label': 'Søk pall, butikk eller ordre',
    autocomplete: 'off', enterKeyHint: 'search',
    oninput: () => { clearTimeout(timer); timer = setTimeout(() => setQ('q', search.value.trim()), 250); },
    onkeydown: (e) => { if (e.key === 'Enter') search.blur(); },
  });

  const CHIPS = [['', 'Alle'], ['lager', 'På lager'], ['levert', 'Levert']];
  const chips = CHIPS.map(([v, t]) => h('button', { type: 'button', class: 'chip', 'data-status': v, onclick: () => setQ('status', v) }, t));
  const moreBtn = h('button', { type: 'button', class: 'chip', id: 'more', onclick: () => { more.classList.toggle('hidden'); updFilters(); } }, 'Filtre');
  const missingChip = h('button', { type: 'button', class: 'chip on hidden', onclick: () => setQ('status', '') }, 'Mangler ordrenr. ✕');

  const dateField = (k, id) => h('input', { type: 'date', id, value: q.get(k) || '', onchange: (e) => {
    // Mens årstallet skrives på PC gir nettleseren datoer som år 0002; de hoppes over.
    if (!e.target.value || e.target.value >= '2000') setQ(k, e.target.value);
  } });
  const storeSel = h('select', { id: 'q_store', onchange: () => setQ('store', storeSel.value) }, storeOptions(stores, q.get('store'), 'Alle butikker'));
  const statusSel = h('select', { id: 'q_status', onchange: () => setQ('status', statusSel.value) },
    [['', 'Alle'], ['lager', 'På lager'], ['levert', 'Levert'], ['mangler', 'Mangler ordrenummer'], ['sperret', 'Sperret'], ['annullert', 'Annullert']]
      .map(([v, t]) => h('option', { value: v }, t)));
  const hasMore = ['store', 'from', 'to', 'dfrom', 'dto'].some((k) => q.get(k)) || ['sperret', 'annullert'].includes(q.get('status'));
  const more = h('div', { class: `card${hasMore ? '' : ' hidden'}`, id: 'filters' },
    h('div', { class: 'row' }, field('Butikk', storeSel), field('Status', statusSel)),
    h('div', { class: 'row' }, field('Verpet fra', dateField('from', 'q_from')), field('Verpet til', dateField('to', 'q_to'))),
    h('p', { class: 'hint', style: 'margin:-8px 0 16px' }, 'Finner alle paller der verpeperioden overlapper datoene.'),
    h('div', { class: 'row' }, field('Levert fra', dateField('dfrom', 'q_dfrom')), field('Levert til', dateField('dto', 'q_dto'))),
    h('button', { type: 'button', class: 'btn-link', onclick: () => { location.hash === '#oversikt' ? viewOverview() : (location.hash = '#oversikt'); } }, 'Nullstill søket'));

  function updFilters() {
    const st = q.get('status') || '';
    chips.forEach((c) => {
      c.classList.toggle('on', c.dataset.status === st);
      c.setAttribute('aria-pressed', String(c.dataset.status === st));
    });
    missingChip.classList.toggle('hidden', st !== 'mangler');
    statusSel.value = st;
    moreBtn.setAttribute('aria-expanded', String(!more.classList.contains('hidden')));
    moreBtn.classList.toggle('on', !more.classList.contains('hidden'));
  }

  const missingBox = h('div');
  const result = h('div', { id: 'treff' });
  const recallsBox = h('div');
  render(
    h('div', { class: 'searchbar' }, search, h('div', { class: 'chips' }, chips, moreBtn, missingChip)),
    more, missingBox, result, recallsBox, storeAdmin(stores),
    h('p', { class: 'muted small foot' }, `Innlogget som ${me.user}`));
  renderRecallList(recallsBox);
  loadMissing();
  await load();

  /** Påminnelse øverst når leveringer mangler ordrenummer. Vises ikke når alt er i orden. */
  async function loadMissing() {
    let n;
    try { n = (await api('GET', '/api/summary')).missing_orders; } catch { return; }
    missingBox.replaceChildren(...clean([n ? h('button', { type: 'button', class: 'notice', id: 'missing', onclick: () => setQ('status', 'mangler') },
      h('b', {}, `${count(n, 'levering', 'leveringer')} mangler ordrenummer`), h('span', {}, 'Legg inn')) : null]));
  }

  async function load() {
    const mine = ++seq;
    updFilters();
    const f = filters();
    const searched = f.size > 0;
    const choosing = q.has('velg');
    // Uten søk vises de nyeste først. Med søk eller tilbakekalling hentes alt, så summene stemmer.
    const n = searched || choosing ? MAX_ROWS : limit;
    let data;
    try {
      data = await api('GET', `/api/pallets?${f}${f.size ? '&' : ''}sort=levering&limit=${n}`);
    } catch (err) {
      if (mine === seq) setMsg(result, msg('err', err.message));
      return;
    }
    if (mine !== seq) return; // et nyere søk er på vei
    missingBox.classList.toggle('hidden', searched || choosing);
    if (choosing) return renderChoice(result, data, f, () => setQ('velg', ''));

    let list = data.pallets;
    // Siste levering kan være delt av grensen; den vises først når alle pallene er hentet.
    if (data.truncated && list.at(-1)?.delivery_id) {
      const cut = list.at(-1).delivery_id;
      const rest = list.filter((p) => p.delivery_id !== cut);
      if (rest.some((p) => p.delivery_id)) list = rest;
    }
    const by = (st) => list.filter((p) => p.status === st);
    const stock = by('lager').sort((a, b) => a.pallet_no.localeCompare(b.pallet_no, 'nb', { numeric: true }));
    const voided = by('annullert');
    const editOrders = q.get('status') === 'mangler';
    result.replaceChildren(...clean([
      searched ? h('p', { class: 'hits', role: 'status' }, h('b', {}, `Treff: ${count(list.length, 'pall', 'paller')}`), list.length ? ` · ${eggs(trayTotal(list))}` : '') : null,
      data.truncated && searched ? msg('warn', `Viser bare de ${num(list.length)} første. Avgrens søket for å se resten. Eksporten tar med alle.`) : null,
      !list.length ? h('p', { class: 'muted' }, editOrders ? 'Alle leveringer har ordrenummer.' : searched ? 'Ingen paller funnet.' : 'Ingen paller er registrert ennå.') : null,
      stock.length ? [sectionHead('På lager', `${count(stock.length, 'pall', 'paller')} · ${sizeSplit(stock)}`), h('div', { class: 'pals' }, stock.map(palletLink))] : null,
      deliveryDays(by('levert'), editOrders),
      voided.length ? [sectionHead('Annullert', count(voided.length, 'pall', 'paller')), h('div', { class: 'pals' }, voided.map(palletLink))] : null,
      data.truncated && !searched && limit < MAX_ROWS
        ? h('button', { type: 'button', class: 'btn-block plain', id: 'show_more', onclick: () => { limit = Math.min(limit + 200, MAX_ROWS); load(); } }, 'Vis eldre leveringer') : null,
      h('div', { class: 'actions tools' },
        h('a', { class: 'btn btn-sm', href: `/api/pallets.csv?${f}`, download: '' }, searched ? 'Eksporter treffet til Excel' : 'Eksporter alle paller til Excel'),
        h('button', { type: 'button', class: 'btn-sm', id: 'choose', onclick: () => { more.classList.remove('hidden'); setQ('velg', '1'); window.scrollTo(0, 0); } }, 'Velg paller for tilbakekalling')),
    ]));
  }

  /** Leveringer samlet per dag, og innenfor dagen per butikk. */
  function deliveryDays(list, editOrders) {
    const days = new Map();
    for (const p of list) {
      if (!days.has(p.delivery_date)) days.set(p.delivery_date, new Map());
      const d = days.get(p.delivery_date);
      if (!d.has(p.delivery_id)) d.set(p.delivery_id, []);
      d.get(p.delivery_id).push(p);
    }
    return [...days].map(([date, ds]) => {
      const all = [...ds.values()].flat();
      const stops = [...ds.values()].sort((a, b) => a[0].store_name.localeCompare(b[0].store_name, 'nb'));
      return [
        sectionHead(dayName(date), `${count(new Set(all.map((p) => p.store_id)).size, 'butikk', 'butikker')} · ${count(all.length, 'pall', 'paller')}`),
        h('ul', { class: 'days' }, stops.map((ps) => {
          const p0 = ps[0];
          ps.sort((a, b) => a.pallet_no.localeCompare(b.pallet_no, 'nb', { numeric: true }));
          return h('li', {},
            h('div', { class: 'stop' }, h('b', {}, p0.store_name),
              p0.order_ref ? h('span', { class: 'muted' }, p0.order_ref)
                : editOrders ? null
                : h('button', { type: 'button', class: 'btn-link miss', onclick: () => setQ('status', 'mangler') }, 'Mangler ordrenr.')),
            h('div', { class: 'nos' }, ps.map((p) => h('a', { href: `#pall/${p.id}`, class: p.recall_ids.length ? 'berort' : null }, p.pallet_no, p.recall_ids.length ? ' (berørt)' : ''))),
            editOrders ? orderForm(p0, loadMissing) : null);
        })),
      ];
    });
  }
}

/** Felt for å legge inn ordrenummer som manglet da pallen ble levert. */
function orderForm(p, onSaved) {
  const input = h('input', { inputMode: 'numeric', autocomplete: 'off', maxLength: 60, enterKeyHint: 'next', placeholder: 'Ordrenummer', 'aria-label': `Ordrenummer for ${p.store_name} ${fmtDate(p.delivery_date)}` });
  const btn = h('button', { type: 'submit', class: 'btn-primary btn-sm' }, 'Lagre');
  const err = h('div');
  const form = h('form', { class: 'orderform', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    if (!input.value.trim()) return setMsg(err, msg('err', 'Skriv inn ordrenummeret.'));
    await busy(btn, 'Lagrer …', async () => {
      try {
        const { delivery } = await api('POST', `/api/deliveries/${p.delivery_id}/order`, { order_ref: input.value });
        const box = form.parentElement;
        const nextInput = [...document.querySelectorAll('.orderform input')].find((i) => form.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING && !form.contains(i));
        form.replaceWith(h('p', { class: 'saved', role: 'status' }, `✓ Ordrenummer ${delivery.order_ref} er lagret`));
        nextInput?.focus();
        onSaved(box);
      } catch (ex) {
        setMsg(err, msg('err', ex.message));
      }
    });
  } }, h('div', {}, input, btn), err);
  return form;
}

/** Avkrysning av paller for tilbakekalling. Viser alle paller i søket, ikke bare de nyeste. */
function renderChoice(result, data, f, onCancel) {
  const pallets = data.pallets;
  const selected = new Set();
  const selText = h('div', { class: 'docksum' });
  const cancelBtn = h('button', { type: 'button', class: 'btn-link', onclick: onCancel }, 'Avbryt');
  const recallBtn = h('button', { class: 'btn-danger btn-block', id: 'mark', onclick: () => markAffected(pallets.filter((p) => selected.has(p.id))) }, 'Merk som berørt');
  const updSel = () => {
    selText.textContent = `${count(selected.size, 'pall', 'paller')} valgt`;
    dock.classList.toggle('hidden', !selected.size);
  };
  const dock = h('div', { class: 'dock' }, selText, recallBtn);
  const rows = pallets.map((p) => {
    const cb = h('input', { type: 'checkbox', 'aria-label': `Velg pall ${p.pallet_no}` });
    const tr = h('tr', {},
      h('td', { class: 'chk' }, cb),
      h('td', { 'data-l': 'Pall' }, h('a', { class: 'pno', href: `#pall/${p.id}` }, p.pallet_no)),
      h('td', { 'data-l': 'Verpet' }, period(p.lay_from, p.lay_to)),
      h('td', { class: 'num', 'data-l': 'Brett' }, num(p.trays)),
      h('td', {}, badges(p)),
      h('td', { 'data-l': 'Butikk' }, p.store_name || '–'),
      h('td', { 'data-l': 'Ordre' }, orderText(p)),
      h('td', { 'data-l': 'Levert' }, fmtDate(p.delivery_date) || '–'));
    cb.addEventListener('change', () => {
      cb.checked ? selected.add(p.id) : selected.delete(p.id);
      tr.classList.toggle('sel', cb.checked);
      updSel();
    });
    tr._cb = cb;
    tr._p = p;
    return tr;
  });
  const all = h('input', { type: 'checkbox', id: 'choose_all' });
  all.addEventListener('change', () => {
    for (const tr of rows) {
      tr._cb.checked = all.checked;
      all.checked ? selected.add(tr._p.id) : selected.delete(tr._p.id);
      tr.classList.toggle('sel', all.checked);
    }
    updSel();
  });
  updSel();
  result.replaceChildren(...clean([
    h('div', { class: 'sechead' }, h('h2', {}, 'Velg paller for tilbakekalling'), cancelBtn),
    h('p', { class: 'muted' }, 'Avgrens med søk eller filtre, for eksempel på verpedato. Kryss så av pallene som er berørt.'),
    data.truncated ? msg('warn', `Søket har flere enn ${num(pallets.length)} paller, og bare disse vises. Avgrens på dato eller butikk før du velger.`) : null,
    pallets.length
      ? [h('label', { class: 'radio' }, all, `Velg alle i treffet (${pallets.length})`),
          h('table', { class: 'list selectable' },
            h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Pall'), h('th', {}, 'Verpeperiode'), h('th', { class: 'num' }, 'Brett'),
              h('th', {}, 'Status'), h('th', {}, 'Butikk'), h('th', {}, 'Ordre/faktura'), h('th', {}, 'Levert'))),
            h('tbody', {}, rows))]
      : h('p', { class: 'muted' }, 'Ingen paller funnet.'),
    dock,
  ]));
}

function storeAdmin(stores) {
  const box = h('details', { class: 'card stores' });
  const out = h('div');
  function draw(list) {
    box.replaceChildren(
      h('summary', {}, `Butikker (${list.length})`),
      out,
      list.length ? h('ul', { class: 'history' }, list.map((s) => {
        const li = h('li', {},
          h('div', { class: 'what' }, s.name),
          h('div', { class: 'small muted' }, [s.phone, s.email].filter(Boolean).join(' · ') || 'Ingen kontaktinfo'),
          h('button', { class: 'btn-link', onclick: () => {
            li.replaceChildren(storeForm(s, async (saved) => {
              draw(await loadStores(true));
              setMsg(out, msg('ok', `${saved.name} er oppdatert`));
            }, () => draw(list)));
          } }, 'Endre'));
        return li;
      })) : h('p', { class: 'muted' }, 'Ingen butikker ennå. Legg til den første under Levering.'));
  }
  draw(stores);
  return box;
}

async function renderRecallList(box) {
  try {
    const { recalls } = await api('GET', '/api/recalls');
    if (!recalls.length) return;
    box.replaceChildren(
      h('h2', {}, 'Tilbakekallinger'),
      h('ul', {}, recalls.map((r) => h('li', {}, h('a', { href: `#tilbake/${r.id}` }, r.title), ` · ${fmtDate(r.opened_date)} · ${r.pallets} paller`))),
    );
  } catch {
    /* vises ikke */
  }
}

async function markAffected(chosen) {
  let recalls = [];
  try {
    recalls = (await api('GET', '/api/recalls')).recalls;
  } catch { /* bare ny */ }
  const title = h('input', { maxLength: 120, placeholder: `Tilbakekalling ${fmtDate(today())}` });
  const rNew = h('input', { type: 'radio', name: 'rc', checked: true });
  const rOld = h('input', { type: 'radio', name: 'rc' });
  const oldSel = h('select', { onchange: () => { rOld.checked = true; } }, recalls.map((r) => h('option', { value: r.id }, `${r.title} (${fmtDate(r.opened_date)})`)));
  title.addEventListener('focus', () => { rNew.checked = true; });
  const errBox = h('div');
  const ok = h('button', { class: 'btn-danger', onclick: async () => {
    await busy(ok, 'Lagrer …', async () => {
      try {
        const body = { pallet_ids: chosen.map((p) => p.id) };
        if (rOld.checked && oldSel.value) body.recall_id = Number(oldSel.value);
        else body.title = title.value;
        const r = await api('POST', '/api/recalls', body);
        closeDialog();
        location.hash = `#tilbake/${r.recall_id}`;
      } catch (err) {
        setMsg(errBox, msg('err', err.message));
      }
    });
  } }, `Merk ${chosen.length} ${chosen.length === 1 ? 'pall' : 'paller'} som berørt`);
  openDialog(
    'Tilbakekalling',
    h('p', {}, `Valgte paller: ${chosen.map((p) => p.pallet_no).join(', ')}`),
    h('label', { class: 'radio' }, rNew, 'Ny tilbakekalling'),
    field('Kort beskrivelse (valgfritt)', title),
    recalls.length ? [h('label', { class: 'radio' }, rOld, 'Legg til i eksisterende'), oldSel] : null,
    h('p', { class: 'hint', style: 'margin-top:12px' }, 'Leveringshistorikken endres ikke. Sperring og varsling gjøres i neste steg.'),
    errBox,
    h('div', { class: 'actions' }, ok, h('button', { onclick: closeDialog }, 'Avbryt')),
  );
}

// ---------------------------------------------------------------------------
// Pall – detaljer, rettelser og historikk
// ---------------------------------------------------------------------------

const FIELD_LABELS = {
  pallet_no: 'Pallnummer', lay_from: 'Verpet fra', lay_to: 'Verpet til', trays: 'Antall brett',
  packed_date: 'Pakkedato', delivery_id: 'Levering', blocked: 'Sperret', voided: 'Annullert',
  store_id: 'Butikk', order_ref: 'Ordre-/fakturanr', delivery_date: 'Leveringsdato', recall_id: 'Tilbakekalling',
  name: 'Navn', phone: 'Telefon', email: 'E-post',
};

async function viewPallet(id, flash) {
  setTitle('Pall');
  render(h('p', { class: 'muted' }, 'Laster …'));
  let data;
  try {
    data = await api('GET', `/api/pallets/${id}`);
  } catch (err) {
    return render(msg('err', err.message));
  }
  const { pallet: p, history, deliveries, recalls, stores } = data;
  const dMap = new Map(deliveries.map((d) => [d.id, d]));
  const sMap = new Map(stores.map((s) => [s.id, s.name]));
  const rMap = new Map(recalls.map((r) => [r.id, r]));

  const fmtVal = (k, v) => {
    if (v == null || v === '') return '–';
    if (k === 'delivery_id') {
      const d = dMap.get(v);
      return d ? `${d.store_name}, ${d.order_ref ? `ordre ${d.order_ref}` : 'uten ordrenummer'}` : `#${v}`;
    }
    if (k === 'order_ref' && String(v).toUpperCase() === 'MANGLER') return 'mangler';
    if (k === 'store_id') return sMap.get(v) || `#${v}`;
    if (k === 'recall_id') return rMap.get(v)?.title || `#${v}`;
    if (k === 'blocked' || k === 'voided') return v ? 'Ja' : 'Nei';
    if (/date|lay_/.test(k)) return fmtDate(v);
    return String(v);
  };

  const hist = h('ul', { class: 'history' }, history.map((a) => {
    const oldV = a.old_values ? JSON.parse(a.old_values) : null;
    const newV = a.new_values ? JSON.parse(a.new_values) : {};
    const prefix = a.entity === 'levering' ? 'Levering ' : '';
    let changes;
    if (oldV) {
      changes = Object.keys(newV).filter((k) => JSON.stringify(oldV[k]) !== JSON.stringify(newV[k]))
        .map((k) => `${FIELD_LABELS[k] || k}: ${fmtVal(k, oldV[k])} → ${fmtVal(k, newV[k])}`);
    } else {
      changes = Object.entries(newV).filter(([k, v]) => v != null && !['blocked', 'voided', 'delivery_id'].includes(k) || (k === 'delivery_id' && v))
        .map(([k, v]) => `${FIELD_LABELS[k] || k}: ${fmtVal(k, v)}`);
    }
    return h('li', {},
      h('div', { class: 'when' }, `${fmtTime(a.at)} · ${a.user}`),
      h('div', { class: 'what' }, prefix + a.action),
      changes.map((c) => h('div', { class: 'chg' }, c)),
      a.reason ? h('div', { class: 'why' }, `Årsak: ${a.reason}`) : null);
  }));

  const panel = h('div');
  const out = h('div');
  if (flash) out.append(flash);

  function reasonForm(title, fields, submitLabel, send, danger) {
    const reason = h('input', { maxLength: 300, required: true });
    const err = h('div');
    const btn = h('button', { type: 'submit', class: danger ? 'btn-danger' : 'btn-primary' }, submitLabel);
    panel.replaceChildren(h('form', { class: 'card narrow', onsubmit: async (e) => {
      e.preventDefault();
      if (!reason.value.trim()) return setMsg(err, msg('err', 'Skriv en kort årsak til endringen.'));
      await busy(btn, 'Lagrer …', async () => {
        try {
          await send(reason.value);
          viewPallet(id, msg('ok', 'Endringen er lagret', 'Tidligere verdier er bevart i historikken.'));
        } catch (ex) {
          setMsg(err, msg('err', ex.message));
        }
      });
    } },
    h('h2', { class: 'first' }, title),
    fields,
    field('Årsak (påkrevd)', reason),
    err,
    h('div', { class: 'actions' }, btn, h('button', { type: 'button', onclick: () => panel.replaceChildren() }, 'Avbryt'))));
    panel.scrollIntoView({ behavior: 'smooth' });
  }

  const actions = [];
  if (p.status !== 'annullert') {
    actions.push(h('button', { class: 'btn-sm', onclick: () => {
      const from = h('input', { type: 'date', value: p.lay_from, max: today() });
      const to = h('input', { type: 'date', value: p.lay_to, max: today() });
      const trays = h('input', { inputMode: 'numeric', value: p.trays });
      reasonForm('Rett verpedato / antall brett',
        [h('div', { class: 'row' }, field('Verpedato fra', from), field('Verpedato til', to)), field('Antall brett', trays)],
        'Lagre rettelse',
        (reason) => api('PUT', `/api/pallets/${id}`, { lay_from: from.value, lay_to: to.value, trays: Number(trays.value), reason }));
    } }, 'Rett verpedato / brett'));
  }
  if (p.status === 'levert') {
    actions.push(h('button', { class: 'btn-sm', onclick: async () => {
      const stores2 = await loadStores(true);
      const st = h('select', {}, storeOptions(stores2, p.store_id));
      const order = h('input', { value: p.order_ref || '', maxLength: 60, placeholder: 'Mangler' });
      const date = h('input', { type: 'date', value: p.delivery_date });
      reasonForm('Rett levering',
        [h('p', { class: 'hint' }, 'Gjelder hele leveringen, også andre paller på samme levering.'),
          field('Butikk', st), field('Ordre-/fakturanummer', order), field('Leveringsdato', date)],
        'Lagre rettelse',
        (reason) => api('PUT', `/api/deliveries/${p.delivery_id}`, {
          store_id: Number(st.value), delivery_date: date.value, reason,
          // Sendes bare når det er endret, så et nummer andre nettopp la inn ikke blir overskrevet.
          ...(order.value.trim() !== (p.order_ref || '') ? { order_ref: order.value } : {}),
        }));
    } }, 'Rett levering'));
    actions.push(h('button', { class: 'btn-sm', onclick: () => reasonForm('Fjern fra levering',
      [h('p', {}, 'Bruk dette bare hvis pallen er ført på feil levering. Pallen blir «på lager» igjen, og den opprinnelige leveringen står i historikken.')],
      'Fjern fra levering', (reason) => api('POST', `/api/pallets/${id}/undeliver`, { reason }), true) }, 'Fjern fra levering'));
  }
  if (p.blocked) {
    actions.push(h('button', { class: 'btn-sm', onclick: () => reasonForm('Opphev sperre', [],
      'Opphev sperre', (reason) => api('POST', `/api/pallets/${id}/unblock`, { reason })) }, 'Opphev sperre'));
  }
  if (p.status === 'lager') {
    actions.push(h('button', { class: 'btn-sm', onclick: () => reasonForm('Annuller pall',
      [h('p', {}, 'Bruk dette for feilregistreringer, f.eks. feil pallnummer. Pallen slettes ikke, og pallnummeret kan ikke brukes igjen. Registrer deretter riktig pall på nytt.')],
      'Annuller pall', (reason) => api('POST', `/api/pallets/${id}/void`, { reason }), true) }, 'Annuller (feilregistrering)'));
  }
  if (p.status === 'annullert') {
    actions.push(h('button', { class: 'btn-sm', onclick: () => reasonForm('Opphev annullering', [],
      'Opphev annullering', (reason) => api('POST', `/api/pallets/${id}/unvoid`, { reason })) }, 'Opphev annullering'));
  }

  render(
    h('button', { type: 'button', class: 'btn-link back', onclick: () => { window.history.length > 1 ? window.history.back() : (location.hash = '#oversikt'); } }, '← Tilbake'),
    h('div', { class: 'palhead' }, h('span', { class: 'bigno' }, p.pallet_no), h('div', {}, badges(p))),
    out,
    p.order_missing ? h('div', { class: 'card gold' }, h('h2', { class: 'first' }, 'Ordrenummer mangler'),
      h('p', { class: 'small' }, `Levert til ${p.store_name} ${fmtDate(p.delivery_date)}. Legg inn nummeret fra Tripletex.`),
      orderForm(p, () => viewPallet(id, msg('ok', 'Ordrenummeret er lagret')))) : null,
    h('div', { class: 'card' },
      h('dl', { class: 'facts' },
        h('dt', {}, 'Verpeperiode'), h('dd', {}, period(p.lay_from, p.lay_to)),
        h('dt', {}, 'Antall'), h('dd', {}, eggs(p.trays)),
        h('dt', {}, 'Pakket'), h('dd', {}, `${fmtDate(p.packed_date)} av ${p.created_by}`),
        h('dt', {}, 'Butikk'), h('dd', {}, p.store_name || '–'),
        h('dt', {}, 'Ordre/faktura'), h('dd', {}, orderText(p)),
        h('dt', {}, 'Leveringsdato'), h('dd', {}, fmtDate(p.delivery_date) || '–'),
        p.recall_ids.length ? [h('dt', {}, 'Tilbakekalling'),
          h('dd', {}, p.recall_ids.map((rid, i) => [i ? ', ' : '', h('a', { href: `#tilbake/${rid}` }, rMap.get(rid)?.title || `#${rid}`)]))] : null),
      actions.length ? h('div', { class: 'actions', style: 'margin-top:16px' }, actions) : null),
    panel,
    h('h2', {}, 'Historikk'),
    hist,
  );
}

// ---------------------------------------------------------------------------
// Tilbakekalling
// ---------------------------------------------------------------------------

async function viewRecall(id, flash) {
  setTitle('Tilbakekalling');
  render(h('p', { class: 'muted' }, 'Laster …'));
  let o;
  try {
    o = await api('GET', `/api/recalls/${id}`);
  } catch (err) {
    return render(msg('err', err.message));
  }
  const { recall, pallets, stores, summary: s } = o;
  const out = h('div');
  if (flash) out.append(flash);

  const blockBtn = s.in_stock_unblocked
    ? h('button', { class: 'btn-danger btn-block', onclick: async () => {
        if (!confirm(`Sperre ${s.in_stock_unblocked} paller på lager? De kan da ikke leveres.`)) return;
        await busy(blockBtn, 'Sperrer …', async () => {
          try {
            const r = await api('POST', `/api/recalls/${id}/block`, {});
            viewRecall(id, msg('ok', `${r.blocked} ${r.blocked === 1 ? 'pall er' : 'paller er'} sperret`));
          } catch (err) {
            setMsg(out, msg('err', err.message));
          }
        });
      } }, `Sperr ${s.in_stock_unblocked} ${s.in_stock_unblocked === 1 ? 'pall' : 'paller'} på lager`)
    : null;

  const stock = pallets.filter((p) => p.status === 'lager');

  const storeCards = stores.map((st) => {
    const noticeBox = h('div');
    function renderNotice(editing) {
      const n = st.notice;
      if (n && !editing) {
        noticeBox.replaceChildren(
          msg('ok', `Butikk varslet ${fmtDate(n.notified_date)}`,
            [n.note ? `Oppfølging: ${n.note}` : null, `Registrert av ${n.updated_by || n.created_by}`].filter(Boolean).join(' · ')),
          h('button', { class: 'btn-link', onclick: () => renderNotice(true) }, 'Endre varsling'));
        return;
      }
      const date = h('input', { type: 'date', value: n?.notified_date || today(), max: today() });
      const note = h('textarea', { maxLength: 500, placeholder: 'f.eks. Snakket med butikksjef, varer tatt ut av hylla' }, n?.note || '');
      const err = h('div');
      const btn = h('button', { type: 'submit', class: 'btn-primary' }, 'Registrer «Butikk varslet»');
      noticeBox.replaceChildren(h('form', { onsubmit: async (e) => {
        e.preventDefault();
        await busy(btn, 'Lagrer …', async () => {
          try {
            await api('POST', `/api/recalls/${id}/notices`, { store_id: st.id, notified_date: date.value, note: note.value });
            viewRecall(id, msg('ok', `Varsling av ${st.name} er registrert`));
          } catch (ex) {
            setMsg(err, msg('err', ex.message));
          }
        });
      } },
      n ? null : h('p', {}, h('span', { class: 'badge b-sperret' }, 'Ikke varslet')),
      h('div', { class: 'row stack-sm' }, field('Dato varslet', date), h('div')),
      field('Kort notat om oppfølging', note),
      err,
      h('div', { class: 'actions' }, btn, editing ? h('button', { type: 'button', onclick: () => renderNotice(false) }, 'Avbryt') : null)));
    }
    renderNotice(false);
    return h('div', { class: 'card store-card' },
      h('h3', {}, st.name),
      h('p', { class: 'small' },
        st.phone ? h('a', { href: `tel:${st.phone}` }, st.phone) : null,
        st.phone && st.email ? ' · ' : null,
        st.email ? h('a', { href: `mailto:${st.email}` }, st.email) : null,
        !st.phone && !st.email ? h('span', { class: 'muted' }, 'Ingen kontaktinfo registrert') : null),
      h('p', {}, h('b', {}, `${st.pallets} ${st.pallets === 1 ? 'pall' : 'paller'} · ${eggs(st.trays)}`)),
      h('table', { class: 'list', style: 'margin-bottom:12px' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Leveringsdato'), h('th', {}, 'Ordre/faktura'), h('th', {}, 'Paller'), h('th', { class: 'num' }, 'Brett'))),
        h('tbody', {}, st.deliveries.map((d) => h('tr', {},
          h('td', { 'data-l': 'Levert' }, fmtDate(d.delivery_date)),
          h('td', { 'data-l': 'Ordre' }, d.order_ref || 'Mangler'),
          h('td', { 'data-l': 'Paller' }, d.pallets.join(', ')),
          h('td', { class: 'num', 'data-l': 'Brett' }, num(d.trays)))))),
      noticeBox);
  });

  const notified = stores.filter((st) => st.notice).length;
  render(
    h('p', {}, h('a', { href: '#oversikt' }, '← Oversikt')),
    h('h2', { class: 'recalltitle' }, recall.title),
    h('p', { class: 'muted' }, `Opprettet ${fmtDate(recall.opened_date)} av ${recall.created_by}`),
    out,
    h('div', { class: 'kpis' },
      h('div', { class: 'kpi' }, h('b', {}, s.pallets), 'berørte paller'),
      h('div', { class: 'kpi' }, h('b', {}, s.in_stock), `på lager (${s.in_stock - s.in_stock_unblocked} sperret)`),
      h('div', { class: 'kpi' }, h('b', {}, s.delivered), `levert til ${stores.length} ${stores.length === 1 ? 'butikk' : 'butikker'}`),
      h('div', { class: 'kpi' }, h('b', {}, `${notified}/${stores.length}`), 'butikker varslet')),
    h('div', { class: 'actions', style: 'margin-bottom:16px' },
      h('a', { class: 'btn', href: `/api/recalls/${id}/csv`, download: '' }, 'Eksporter CSV')),
    h('p', { class: 'msg msg-warn' }, 'Appen sender ingen meldinger. Kontakt butikkene selv, og registrer varslingen her.'),

    h('h2', {}, `Paller på lager (${stock.length})`),
    blockBtn,
    stock.length
      ? h('ul', {}, stock.map((p) => h('li', {}, h('a', { href: `#pall/${p.id}` }, `Pall ${p.pallet_no}`), ` · ${period(p.lay_from, p.lay_to)} · ${num(p.trays)} brett `, badges(p))))
      : h('p', { class: 'muted' }, 'Ingen berørte paller på lager.'),

    h('h2', {}, `Butikker som har mottatt berørte paller (${stores.length})`),
    stores.length ? h('div', {}, storeCards) : h('p', { class: 'muted' }, 'Ingen berørte paller er levert.'),

    h('h2', {}, 'Alle berørte paller'),
    h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Pall'), h('th', {}, 'Verpeperiode'), h('th', { class: 'num' }, 'Brett'), h('th', {}, 'Status'), h('th', {}, 'Butikk'), h('th', {}, 'Ordre'), h('th', {}, 'Levert'))),
      h('tbody', {}, pallets.map((p) => h('tr', {},
        h('td', { 'data-l': 'Pall' }, h('a', { class: 'pno', href: `#pall/${p.id}` }, p.pallet_no)),
        h('td', { 'data-l': 'Verpet' }, period(p.lay_from, p.lay_to)),
        h('td', { class: 'num', 'data-l': 'Brett' }, num(p.trays)),
        h('td', {}, badges(p)),
        h('td', { 'data-l': 'Butikk' }, p.store_name || '–'),
        h('td', { 'data-l': 'Ordre' }, orderText(p)),
        h('td', { 'data-l': 'Levert' }, fmtDate(p.delivery_date) || '–'))))),
  );
}

// ---------------------------------------------------------------------------
// Ruting
// ---------------------------------------------------------------------------

async function router() {
  const hash = location.hash.slice(1) || 'ny';
  const [path, query] = hash.split('?');
  const [name, arg] = path.split('/');
  const tab = { ny: 'ny', levering: 'levering', oversikt: 'oversikt', pall: 'oversikt', tilbake: 'oversikt' }[name] || 'ny';
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (dialog.open) closeDialog();
  window.scrollTo(0, 0);
  renderedDay = today();
  onResume = null;
  if (name === 'levering') return viewDelivery();
  if (name === 'oversikt') return viewOverview(query);
  if (name === 'pall' && arg) return viewPallet(Number(arg));
  if (name === 'tilbake' && arg) return viewRecall(Number(arg));
  return viewNew();
}

async function start() {
  try {
    me = await api('GET', '/api/me');
    document.getElementById('who').textContent = me.user;
  } catch (err) {
    render(msg('err', err.message));
    return;
  }
  window.addEventListener('hashchange', router);
  // Ny dag siden skjermbildet ble tegnet (appen har stått åpen over natten): tegn på nytt med dagens dato.
  const resume = () => {
    if (document.hidden) return;
    if (renderedDay !== today()) router();
    else onResume?.();
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  updRouteDot();
  router();
}

start();
