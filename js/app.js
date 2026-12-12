import * as src from './fr24.js';
import { hm, dayKey, dayLabel, shortDay, longDate, dur, rel, lateness, offsetMin, distanceKm, num, nowS } from './format.js';
import { icon } from './icons.js';
import { fetchLive } from './adsb.js';
import { LATE, esc, clean, store, toneOf, statusOf, airborne, isFinal, arrEstimate, borderNote, pick, fetchFlight, readSnap } from './flight.js';
import * as watch from './watch.js';

const view = document.getElementById('view');
const topSearch = document.getElementById('top-search');
const FLIGHT_REFRESH = 60_000;
const BOARD_REFRESH = 120_000;
const LIVE_REFRESH = 15_000;   // aircraft position while the map is on screen
const TRAIL_REFRESH = 300_000; // full flown track, between position updates we extend it locally

let token = 0;     // bumps on every navigation so stale responses are dropped
let timer = 0;
let liveTimer = 0;
let boardState = null;
let pending = null;
let teardown = null; // the current view's cleanup, run by the next route()

const hhmm = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const viewerTime = () => hhmm(Date.now());

// ---------- navigation

function go(url, { replace = false } = {}) {
  history.replaceState({ scroll: scrollY, board: boardState?.() }, ''); // stamp where we are, so back can return here
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  route();
  scrollTo(0, 0);
  view.focus({ preventScroll: true }); // keep keyboard/screen-reader context after a page swap
}

function route() {
  clearTimeout(timer);
  clearTimeout(liveTimer);
  teardown?.();
  teardown = null;
  boardState = null;
  pending = null;
  token++;
  const q = new URLSearchParams(location.search);
  const flight = clean(q.get('flight'));
  topSearch.hidden = !flight;
  topSetting.hidden = !flight;
  topSetting.querySelector('input').checked = store.get('autoJev', true);
  refreshDatalists();
  if (flight) return flightView(flight, q.get('date'), clean(q.get('from')));
  const description = q.get('find')?.trim().slice(0, 160);
  if (description) return findView(description, q);
  const airport = clean(q.get('airport')) || store.get('airport', 'ALC');
  homeView(airport, q.get('board') === 'arrivals' ? 'arrivals' : 'departures');
}

function later(fn, ms) {
  clearTimeout(timer);
  timer = setTimeout(() => (document.hidden ? (pending = fn) : fn()), ms);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && pending) { const fn = pending; pending = null; fn(); }
});

document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

// A second paste into an already populated search box should not split the
// original sentence or push a long description beyond the input limit.
document.addEventListener('paste', e => {
  const input = e.target;
  if (!input.matches('.js-flight-search [name=q]')) return;
  const pasted = e.clipboardData?.getData('text/plain')?.trim();
  if (pasted && pasted === input.value.trim()) {
    e.preventDefault();
    input.setSelectionRange(input.value.length, input.value.length);
  }
});

document.addEventListener('keydown', e => {
  if (e.target.id === 'q-home' && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});

document.addEventListener('submit', async e => {
  const form = e.target;
  e.preventDefault();
  if (form.matches('.js-flight-search')) {
    const input = form.elements.q;
    const text = input.value.trim().replace(/\s+/g, ' ');
    if (text.length < 2) {
      input.setCustomValidity('Enter a flight number or describe your flight');
      form.reportValidity();
      return;
    }
    input.blur();
    const number = text.toUpperCase().replace(/[\s-]/g, '');
    const direct = /^(?:[A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})\d{1,4}[A-Z]?$/.test(number)
      && !/^(?:at|to|by|in|for)\s+\d/i.test(text) && !/^(?:jet2|\d{1,2}[ap]m)$/i.test(text);
    go(direct ? `?flight=${number}` : `?find=${encodeURIComponent(text)}`);
  } else if (form.matches('.js-airport')) {
    const input = form.elements.ap;
    const raw = input.value.trim();
    const submit = form.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    let code;
    try {
      const { airportCode, airports } = await import('./search.js?v=3');
      const db = await airports();
      if (!form.isConnected || input.value.trim() !== raw) return;
      code = airportCode(db, input);
      if (!code) return;
    } catch {
      if (!form.isConnected || input.value.trim() !== raw) return;
      if (!/^[a-z]{3}$/i.test(raw)) {
        input.setCustomValidity('Enter the three-letter airport code while city search is unavailable.');
        input.reportValidity();
        return;
      }
      code = raw.toUpperCase();
    } finally { submit.disabled = false; }
    go(`?airport=${code}&board=${form.dataset.mode}`);
  }
});

document.addEventListener('input', async e => {
  const input = e.target;
  input.setCustomValidity?.('');
  if (!input.matches('[data-airport]')) return;
  const choices = document.getElementById(input.id + '-options');
  choices.replaceChildren();
  const value = input.value;
  try {
    const { airportOptions, airports } = await import('./search.js?v=3');
    const options = airportOptions(await airports(), value);
    if (input.isConnected && input.value === value) {
      choices.replaceChildren(...options.filter(p => p.code !== value.trim().toUpperCase()).slice(0, 5).map(p => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip';
        btn.textContent = p.code + ' · ' + p.name + ', ' + p.cc;
        btn.setAttribute('aria-label', (input.labels[0]?.textContent.trim() || 'Airport') + ' ' + btn.textContent);
        btn.onclick = () => {
          input.value = p.code;
          input.setCustomValidity('');
          choices.replaceChildren();
          input.focus();
        };
        return btn;
      }));
    }
  } catch { /* Three-letter airport codes still work. */ }
});
addEventListener('popstate', e => {
  route();
  scrollTo(0, e.state?.scroll ?? 0);
  view.focus({ preventScroll: true });
});

// ---------- datalists for quick re-entry

function setDatalist(id, values) {
  let dl = document.getElementById(id);
  if (!dl) { dl = document.createElement('datalist'); dl.id = id; document.body.append(dl); }
  dl.innerHTML = values.map(v => `<option value="${esc(v)}">`).join('');
}

function refreshDatalists() {
  setDatalist('flight-nums', [...new Set([
    ...store.get('recent', []).map(r => r.n),
    ...Object.values(store.get('watch', {})).map(w => w.n),
  ])].slice(0, 8));
}

// ---------- status

// Short status for one row of an airport board.
function rowStatus(f, mode) {
  const dep = mode === 'departures';
  const s = statusOf(f);
  switch (f.state) {
    case 'canceled': return { ...s, text: 'Cancelled' };
    case 'diverted': return { ...s, text: 'Diverted' };
    case 'landed':
      return dep ? { ...s, text: `Departed ${hm(f.dep.actual, f.dep.tz)}`, past: true }
                 : { ...s, text: `Landed ${hm(f.arr.actual, f.arr.tz)}`, past: true };
    case 'airborne':
    case 'departed':
      return dep ? { ...s, text: `Departed ${hm(f.dep.actual, f.dep.tz)}`, past: true }
                 : { ...s, text: 'In the air' }; // the time column already shows the new arrival time
  }
  // The time column already shows the new departure time; say how late in words.
  if (s.label === 'Delayed') return { ...s, text: `Delayed ${dur(f.dep.est - f.dep.sched)}` };
  return { ...s, text: s.label };
}

// ---------- home: my flights

const MY_MAX = 4; // live cards on the home page; each costs a request or three

function remember(f) {
  const list = store.get('recent', []).filter(r => r.n !== f.number);
  // Remember the exact day and leg, so a card never swaps itself for another
  // day's flight with the same number.
  list.unshift({ n: f.number, r: `${f.dep.iata} → ${f.arr.iata}`, date: dayKey(f.dep.sched, f.dep.tz), from: f.dep.iata });
  store.set('recent', list.slice(0, 6));
}

// Watched flights stay above recent lookups, keyed by date and leg.
function myFlightsHTML() {
  const watching = store.get('watch', {});
  const watched = Object.values(watching).sort((a,b) => (a.date || '').localeCompare(b.date || ''))
    .map(r => ({ ...r, r: r.route, watched: true }));
  const recent = store.get('recent', []).filter(r =>
    !watching[`${r.n}|${r.date}|${r.from}`]).slice(0, MY_MAX);
  const group = (list, title) => !list.length ? '' : `<section class="mine">
    <h2 class="mine-title">${title}</h2>
    <ul class="mine-list">${list.map(r => {
      const snap = readSnap(r.n);
      return `<li data-n="${esc(r.n)}" data-watch="${r.watched ? esc(r.n + '|' + r.date + '|' + r.from) : ''}">${cardHTML(r, snap ? pick(snap.flights, r.date, r.from) : null)}</li>`;
    }).join('')}</ul>
  </section>`;
  return group(watched, 'Flights with alerts') + group(recent, 'Recently viewed');
}

function cardHTML(r, f) {
  const forget = r.watched ? '' : `<button class="mf-x" type="button" data-forget="${esc(r.n)}" aria-label="Remove ${esc(r.n)} from recently viewed">×</button>`;
  if (!f) {
    const query = new URLSearchParams({ flight: r.n });
    if (r.date) query.set('date', r.date);
    if (r.from) query.set('from', r.from);
    return `<a class="mf" href="?${esc(query)}" data-nav><span class="mf-num">${esc(r.n)}</span>
      <span class="mf-main"><b>${esc(r.r)}</b><small>Checking…</small></span><span class="mf-side"></span></a>${forget}`;
  }
  const s = statusOf(f);
  const day = dayLabel(f.dep.sched, f.dep.tz);
  const line = f.state === 'landed' ? `${day} · landed ${hm(f.arr.actual, f.arr.tz)}`
    : airborne(f) ? `In the air · lands ${hm(f.arr.est ?? f.arr.sched, f.arr.tz)}`
    : f.state === 'canceled' ? `${day} · was ${hm(f.dep.sched, f.dep.tz)}`
    : `${day} · departs ${hm(f.dep.est ?? f.dep.sched, f.dep.tz)}`;
  const box = f.state === 'landed' ? f.arr.belt : airborne(f) ? null : f.dep.gate;
  const bell = watch.isWatched(f) ? icon('bellOn', 'i mf-bell') : '';
  return `<a class="mf tone-${s.tone}" href="${flightUrl(f)}" data-nav>
      <span class="mf-num">${esc(f.number)}</span>
      <span class="mf-main"><b>${esc(f.dep.iata)} → ${esc(f.arr.iata)}</b><small>${esc(line)}</small></span>
      <span class="mf-side"><span class="mf-status">${bell}<span class="dot"></span>${s.label}</span>${box ? `<span class="mini-plate" title="${f.state === 'landed' ? 'Bag belt' : 'Gate'}">${esc(box)}</span>` : ''}</span>
    </a>${forget}`;
}

async function loadCards(my, fresh) {
  const items = [...view.querySelectorAll('.mine-list li')];
  await Promise.all(items.map(async li => {
    const n = li.dataset.n;
    const watched = store.get('watch', {})[li.dataset.watch];
    const r = watched ? { ...watched, watched: true, r: watched.route }
      : store.get('recent', []).find(x => x.n === n) ?? { n, r: '' };
    if (li.dataset.watch && !watched) return;
    const giveUp = () => { // offline and nothing saved: say so instead of "Checking…" forever
      const note = li.querySelector('.mf small');
      if (my !== token || !li.isConnected || !note) return;
      const snap = readSnap(n);
      note.textContent = snap && pick(snap.flights, r.date, r.from)
        ? `${r.date || r.r} · Saved ${rel(snap.at / 1000)}` : 'Can’t check just now';
    };
    try {
      const { f } = await fetchFlight(n, { date: r.date, from: r.from, fresh, gateHours: 12 });
      if (my === token && li.isConnected) {
        if (f) {
          if (!r.date) { // entry saved by an older version: pin the day it shows
            r.date = dayKey(f.dep.sched, f.dep.tz);
            r.from = f.dep.iata;
            const list = store.get('recent', []);
            const at = list.findIndex(x => x.n === r.n);
            if (at > -1) { list[at] = r; store.set('recent', list); }
          }
          watch.observe(f);
          const focused = li.contains(document.activeElement) && document.activeElement.tagName;
          li.innerHTML = cardHTML(r, f);
          if (focused) li.querySelector(focused)?.focus({ preventScroll: true });
        }
        else giveUp();
      }
    } catch { giveUp(); }
  }));
}

view.addEventListener('click', e => {
  const x = e.target.closest('[data-forget]');
  if (!x) return;
  store.set('recent', store.get('recent', []).filter(r => r.n !== x.dataset.forget));
  const mine = x.closest('#my-flights');
  if (mine) {
    mine.innerHTML = myFlightsHTML();
    document.getElementById('q-home').focus({ preventScroll: true });
    loadCards(token, false);
  }
});

// ---------- home: search + airport board

function jevSetting() {
  return `<label class="jev-setting"><input type="checkbox" data-jev ${store.get('autoJev', true) ? 'checked' : ''}>
    <span>Send unclear searches to Jev by TypeSafe</span></label>`;
}
document.addEventListener('change', e => {
  if (e.target.matches('[data-jev]')) store.set('autoJev', e.target.checked);
});
const topSetting = document.createElement('div');
topSetting.className = 'wrap top-setting';
topSetting.innerHTML = jevSetting();
topSearch.parentElement.after(topSetting);

view.addEventListener('click', e => {
  if (!e.target.closest('.clear-search')) return;
  const input = view.querySelector('#q-home');
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
});

function searchForm(value = '') {
  return `<form class="search search-big js-flight-search" role="search">
    <label class="sr-only" for="q-home">Flight number or description</label>
    ${icon('search')}
    <textarea id="q-home" rows="1" name="q" maxlength="160" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" placeholder="Flight number or route">${esc(value)}</textarea>
    <button type="button" aria-label="Clear search" class="clear-search">×</button>
    <button>Find</button>
  </form>${jevSetting()}`;
}

async function findView(text, params) {
  const my = token;
  document.title = 'Find a flight · Airside';
  view.innerHTML = `<section class="hero finder">
    <h1 class="hero-title">Find a flight</h1>${searchForm(text)}
    <div id="matches"><p role="status">Finding flights…</p></div>
    <p class="search-help"><a data-nav href="./">Back to the airport board</a></p>
  </section>`;
  const target = view.querySelector('#matches');
  try {
    const { showResults } = await import('./results.js?v=3');
    if (my === token) await showResults(target, text, params, () => my === token, flightUrl, go);
  } catch {
    if (my === token) target.innerHTML = `<p>Couldn’t load flight search. Check your connection and try again, or enter a flight number.</p>`;
  }
}

function homeView(iata, mode) {
  const my = token;
  document.title = 'Airside';
  view.innerHTML = `
    <section class="hero">
      <h1 class="hero-title">Find your flight</h1>
      ${searchForm()}
      <p class="search-help">Try <a data-nav href="?flight=FR2660">FR2660</a> or <a data-nav href="?find=6am+to+Murcia">6am to Murcia</a></p>
      <div id="my-flights">${myFlightsHTML()}</div>
    </section>
    <section class="board" aria-labelledby="board-title">
      <div class="board-head">
        <div>
          <h2 id="board-title" class="board-title">${icon(mode === 'departures' ? 'departure' : 'arrival', 'i board-icon')}<span id="board-name">${esc(iata)}</span></h2>
          <p class="board-sub" id="board-sub" role="status">Loading the live board…</p>
        </div>
        <form class="airport js-airport" data-mode="${mode}">
          <label for="ap">Airport</label>
          <input id="ap" name="ap" type="search" data-airport required placeholder="City or code" value="${esc(iata)}" maxlength="65" autocomplete="off" autocapitalize="off" spellcheck="false" aria-controls="ap-options">
          <button>Show</button>
        </form>
        <div id="ap-options" class="airport-options">${store.get('airports', []).filter(c => c !== iata && /^[A-Z]{3}$/.test(c)).slice(0,3).map(c =>
          `<a class="chip" data-nav href="?airport=${c}&board=${mode}">${c} ${mode}</a>`).join('')}</div>
      </div>
      <div class="board-tools">
        <nav class="seg" aria-label="Board">
          <a href="?airport=${esc(iata)}&board=departures" data-nav ${mode === 'departures' ? 'aria-current="page"' : ''}>Departures</a>
          <a href="?airport=${esc(iata)}&board=arrivals" data-nav ${mode === 'arrivals' ? 'aria-current="page"' : ''}>Arrivals</a>
        </nav>
        <label class="sr-only" for="filter">Filter flights</label>
        <input id="filter" type="search" placeholder="Filter by city, flight or airline" autocomplete="off">
      </div>
      <div class="rows-head" aria-hidden="true"><span>Time</span><span>${mode === 'departures' ? 'To' : 'From'}</span><span>Flight</span><span>${mode === 'departures' ? 'Gate' : 'Belt'}</span><span>Status</span></div>
      <div class="rows" id="rows">${skeletonRows(20)}</div>
      <p class="empty" id="no-match" hidden>No flights match that filter in the flights loaded so far.</p>
      <button class="more" id="more" hidden>Show later flights</button>
    </section>`;

  const rowsEl = document.getElementById('rows');
  const filter = document.getElementById('filter');
  const more = document.getElementById('more');
  let pages = 1, total = 1, apt = null, visible = 20, lastOk = 0;
  const saved = history.state?.board;
  let restoreScroll = history.state?.scroll;
  if (saved) {
    filter.value = saved.filter;
    pages = saved.pages;
    visible = saved.visible;
  }
  boardState = () => ({ filter: filter.value, pages, visible });
  // Minute-rounded so a pagination click shares the refresh's URL; slides
  // forward on every refresh so long-lived tabs keep the window current.
  let from = Math.floor((nowS() - 45 * 60) / 60) * 60;

  const applyFilter = () => {
    const q = filter.value.trim().toLowerCase();
    const rows = [...rowsEl.querySelectorAll('a.row')];
    let shown = 0;
    rows.forEach((r, i) => { r.hidden = q ? !r.dataset.q.includes(q) : i >= visible; shown += !r.hidden; });
    document.getElementById('no-match').hidden = !q || shown > 0;
    // While filtering, keep "Show later flights" reachable whenever further
    // pages exist — otherwise "no match" could be about unloaded rows.
    more.hidden = !rows.length || (q ? pages >= total : rows.length <= visible && pages >= total);
  };
  filter.addEventListener('input', applyFilter);

  const subOk = () => {
    lastOk = Date.now();
    document.getElementById('board-sub').innerHTML =
      `${esc(apt.name)} · ${esc(apt.iata)} · local time <b>${hm(nowS(), apt.tz)}</b> · updated ${viewerTime()} your time`;
  };
  const subStale = () => {
    const at = lastOk ? ` the ${hhmm(lastOk)} copy` : ' an earlier copy';
    document.getElementById('board-sub').innerHTML =
      `${esc(apt.name)} · ${esc(apt.iata)} · <b>couldn’t refresh</b> · showing${at}, retrying`;
  };

  const load = async (fresh) => {
    if (more.disabled) return later(() => load(fresh), 1000);
    more.disabled = true;
    const start = Math.floor((nowS() - 45 * 60) / 60) * 60; // keep the last few departed flights in view
    loadCards(my, fresh);
    let results;
    try {
      results = [];
      for (let p = 1; p <= pages; p++) {
        const r = await src.board(iata, mode, {
          from: start, page: p, limit: 40, details: p === 1, airport: results[0]?.airport, fresh,
        });
        if (my !== token) return;
        results.push(r);
        if (!r || p >= r.pages) break;
      }
      from = start;
      pages = results.length;
    } catch (e) {
      if (my !== token) return;
      if (apt) subStale(); // keep the rows on screen, but say how old they are
      else {
        document.getElementById('board-sub').textContent = 'Couldn’t load the board · retrying…';
        rowsEl.innerHTML = problemHTML(e);
      }
      later(() => load(true), BOARD_REFRESH);
      return;
    } finally {
      more.disabled = false;
    }
    if (my !== token) return;
    if (!results[0]?.airport) {
      rowsEl.innerHTML = `<div class="problem"><p><b>No airport found for “${esc(iata)}”.</b></p><p>Check the 3-letter code on your ticket, for example ALC for Alicante or MAN for Manchester.</p></div>`;
      document.getElementById('board-sub').textContent = '';
      return;
    }
    apt = results[0].airport;
    total = results[0].pages;
    store.set('airport', iata);
    store.set('airports', [...new Set([iata, ...store.get('airports', [])])].slice(0, 8));
    document.title = `${apt.city} ${mode} · Airside`;
    document.getElementById('board-name').textContent = apt.city || apt.name;
    subOk();
    more.textContent = 'Show later flights';
    const rows = results.flatMap(r => r.rows);
    rowsEl.innerHTML = rows.length ? rows.map(f => rowHTML(f, mode)).join('')
      : `<p class="empty">No ${mode} listed for the next few hours.</p>`;
    applyFilter();
    if (restoreScroll != null) {
      scrollTo(0, restoreScroll);
      restoreScroll = null;
    }
    later(() => load(true), BOARD_REFRESH);
  };

  more.addEventListener('click', async () => {
    more.textContent = 'Show later flights';
    // While filtering, every loaded row is already shown, so a click must
    // fetch the next page rather than just reveal cached ones.
    const filtering = !!filter.value.trim();
    if (pages >= total || (!filtering && rowsEl.querySelectorAll('a.row').length > visible)) {
      visible += 20;
      return applyFilter();
    }
    more.disabled = true;
    const page = pages + 1;
    try {
      const r = await src.board(iata, mode, { from, page, limit: 40, details: false, airport: apt });
      if (my === token && r) {
        pages = page;
        visible += 20;
        total = r.pages;
        if (r.rows.length) rowsEl.insertAdjacentHTML('beforeend', r.rows.map(f => rowHTML(f, mode)).join(''));
      }
    } catch {
      more.textContent = 'Couldn’t load later flights · Retry';
    }
    if (my === token) { more.disabled = false; applyFilter(); }
  });

  load(false);
}

function rowHTML(f, mode) {
  const dep = mode === 'departures';
  const here = dep ? f.dep : f.arr;
  const there = dep ? f.arr : f.dep;
  const s = rowStatus(f, mode);
  const best = here.actual ?? here.est;
  const moved = best && Math.abs(best - here.sched) >= 5 * 60 && !s.past;
  const digits = f.airline?.iata && f.number.startsWith(f.airline.iata) ? f.number.slice(f.airline.iata.length) : '';
  const icaoNumber = f.airline?.icao && digits ? f.airline.icao + digits : '';
  const q = [there.city, there.iata, f.number, icaoNumber, f.airline?.name, ...f.codeshares].join(' ').toLowerCase();
  const gate = dep ? here.gate : here.belt;
  return `<a class="row tone-${s.tone}${s.past ? ' is-past' : ''}" href="?flight=${esc(f.number)}&date=${dayKey(f.dep.sched, f.dep.tz)}&from=${esc(f.dep.iata)}" data-nav data-q="${esc(q)}">
    <span class="r-time"><b${moved ? ' class="was"' : ''}>${hm(here.sched, here.tz)}</b>${moved ? `<i>${hm(best, here.tz)}</i>` : ''}</span>
    <span class="r-place"><b>${esc(there.city || there.name)}</b> <span class="code-sm">${esc(there.iata)}</span></span>
    <span class="r-flight"><b>${esc(f.number)}</b> ${esc(f.airline?.name ?? '')}</span>
    <span class="r-gate">${gate ? `<span class="mini-plate" title="${dep ? 'Gate' : 'Baggage belt'}">${esc(gate)}</span>` : ''}</span>
    <span class="r-status">${airborne(f) ? icon('cruise', 'i r-live') : '<span class="dot"></span>'}${esc(s.text)}</span>
  </a>`;
}

const skeletonRows = n => Array.from({ length: n }, () => '<div class="row is-loading"><span></span><span></span><span></span></div>').join('');

function problemHTML(e, retry = true) {
  const msg = e?.kind === 'blocked'
    ? 'The live data source is busy or refusing requests. This usually clears within a minute.'
    : e?.kind === 'network' ? 'Could not reach the live data source. Check your connection.'
    : esc(e?.message ?? 'Something went wrong while loading flight data.');
  return `<div class="problem"><p><b>Live data unavailable.</b> ${msg}</p>
    ${retry ? '<p>Airside keeps retrying on its own.</p>' : ''}</div>`;
}

// ---------- flight page

const flightUrl = f => {
  const date = dayKey(f.dep.sched, f.dep.tz);
  return `?flight=${encodeURIComponent(f.number)}&date=${date}&from=${encodeURIComponent(f.dep.iata)}`;
};

// What a refresh is compared against, so an unchanged minute can leave the DOM
// (and focus, and selection) alone and only the "updated" line moves.
// sig() covers the selected flight's own plates; listSig() covers everything the
// whole flight list feeds: the day strip, punctuality chart and history table.
const sig = f => [
  f.state, f.divertedTo ?? '', f.dep.sched, f.dep.actual ?? '', f.dep.est ?? '',
  f.dep.gate ?? '', f.dep.terminal ?? '', f.dep.desk ?? '',
  f.arr.sched, f.arr.actual ?? '', f.arr.est ?? '', f.arr.gate ?? '', f.arr.terminal ?? '', f.arr.belt ?? '',
  f.aircraft.reg ?? '', f.aircraft.model ?? '', f.callsign ?? '', f.codeshares.join(','), f.airline?.name ?? '',
].join('|');
const listSig = flights => flights.map(g => [
  dayKey(g.dep.sched, g.dep.tz), g.state, g.divertedTo ?? '',
  g.dep.actual ?? '', g.dep.est ?? '', g.arr.actual ?? '', g.arr.est ?? '', g.aircraft.reg ?? '',
].join('|')).join(',');

function flightView(number, date, from) {
  const my = token;
  document.title = `${number} · Airside`;
  topSearch.elements.q.value = number;
  view.innerHTML = `<div class="loading-flight"><p class="plate-num">${esc(number)}</p><p>Finding ${esc(number)}…</p></div>`;
  let current = null;            // the flight on screen
  let last = null;               // { flights, f, meta, listSig, sig } as last rendered
  let map = null, mapLib = null; // moving map, loaded on first need
  let empty = 0;                 // "no flight found" replies, retried briefly
  const live = { pos: null, trail: null, at: 0, trailAt: 0 };
  teardown = () => { map?.destroy(); map = null; view.onclick = null; };

  // Position polling runs on its own 15 s clock while the flight is in the air.
  const tick = async () => {
    if (my !== token || !current || !airborne(current)) return;
    if (!document.hidden) {
      const wantTrail = Date.now() - live.trailAt > TRAIL_REFRESH;
      try {
        const r = await fetchLive(current, { trail: wantTrail });
        if (my !== token) return;
        if (r.pos) {
          live.pos = r.pos;
          live.at = Date.now();
          if (wantTrail && r.trail) { live.trail = r.trail; live.trailAt = Date.now(); }
          else if (live.trail) live.trail.push([r.pos.lat, r.pos.lon, r.pos.alt]);
        }
      } catch { /* keep the last fix; the map falls back to an estimate when it goes stale */ }
      if (my !== token) return;
      showLive();
    }
    liveTimer = setTimeout(tick, LIVE_REFRESH);
  };

  const showLive = () => {
    if (!mapLib || !current) return;
    map?.update(current, live);
    const track = view.querySelector('.route .track');
    if (track) track.style.setProperty('--p', mapLib.flownShare(current, live).toFixed(3));
  };

  const mountMap = async () => {
    const slot = view.querySelector('.map-slot');
    if (!slot) { map?.destroy(); map = null; return; }
    try { mapLib ??= await import('./map.js'); }
    catch {
      if (slot.isConnected) slot.textContent = 'Map unavailable. Flight details are shown below.';
      return;
    }
    if (my !== token || !slot.isConnected) return;
    const fresh = !map;
    map ??= mapLib.createMap();
    map.attach(view.querySelector('.map-slot') ?? slot);
    showLive();
    if (fresh) { clearTimeout(liveTimer); tick(); }
  };

  const adopt = f => {
    if (current && (current.number !== f.number || current.dep.sched !== f.dep.sched)) Object.assign(live, { pos: null, trail: null, at: 0, trailAt: 0 });
    current = f;
  };

  const load = async (fresh) => {
    let r;
    try {
      r = await fetchFlight(number, {
        date, from, fresh,
        onList: (flights, f) => {
          // First data of the visit (or replacing a saved/offline copy): show it
          // fast, before gate lookups finish. Later refreshes wait for the full
          // result so the no-op check below can decide whether to redraw.
          if (my === token && (!last || last.meta.saved || last.meta.offline)) {
            adopt(f); render(flights, f, { at: Date.now(), alias: flights.aliasOf });
          }
        },
      });
    } catch (e) {
      if (my !== token) return;
      // No signal: keep showing what we last knew, and say how old it is.
      if (last) render(last.flights, last.f, { ...last.meta, offline: true });
      else view.innerHTML = `<div class="loading-flight"><p class="plate-num">${esc(number)}</p>${problemHTML(e)}</div>`;
      later(() => load(true), FLIGHT_REFRESH);
      return;
    }
    if (my !== token) return;
    if (!r.f) {
      if (last) {
        render(last.flights, last.f, { ...last.meta, offline: true });
        later(() => load(true), FLIGHT_REFRESH);
        return;
      }
      if (date && r.flights.length) {
        view.innerHTML = `<div class="problem"><p>No ${esc(number)} flight listed for ${esc(date)}${from ? ' from ' + esc(from) : ''}.</p>
          <a href="?flight=${number}" data-nav>See available dates for ${number}</a></div>`;
        return;
      }
      view.innerHTML = `<div class="loading-flight"><p class="plate-num">${esc(number)}</p>
        <div class="problem"><p><b>No flight found for ${esc(number)}.</b></p>
        <p>Check the number on your booking: it is the airline’s two-letter code and up to four digits, like FR2660 or U22014. Three-letter ICAO codes such as EZY2024 also work for many airlines.${empty < 2 ? ' Airside will check again shortly in case the flight has only just appeared.' : ''}</p></div></div>`;
      if (++empty < 3) later(() => load(true), FLIGHT_REFRESH); // a hiccup can look like "not found"
      return;
    }
    empty = 0;
    adopt(r.f);
    // last.sig is the signature as rendered; r.f is a fresh object that has just
    // had the latest known gates merged in, so a difference means new information.
    const same = last && !last.meta.offline && !last.meta.saved &&
      last.listSig === listSig(r.flights) && last.sig === sig(r.f);
    if (same) {
      // Nothing a traveller would notice has changed: leave the DOM (and any
      // selection or focus) alone while updating the clocks and countdown.
      last = { flights: r.flights, f: r.f, meta: { at: Date.now(), alias: r.alias }, listSig: last.listSig, sig: last.sig };
      const detail = view.querySelector('.status-detail');
      if (detail) detail.innerHTML = statusOf(r.f).detail;
      const stamp = view.querySelector('#stamp');
      if (stamp) stamp.innerHTML = stampHTML(r.f);
      const source = view.querySelector('.source');
      if (source) source.textContent = `Live data from Flightradar24, last checked at ${viewerTime()} your time.`;
    } else {
      render(r.flights, r.f, { at: Date.now(), alias: r.alias });
    }
    remember(r.f);
    watch.observe(r.f);
    later(() => load(true), isFinal(r.f) ? 15 * 60_000 : FLIGHT_REFRESH);
  };

  const render = (flights, f, meta) => {
    // Snapshot the signatures now: merge() mutates these objects in place, so
    // comparing live objects would always look "unchanged".
    last = { flights, f, meta, listSig: listSig(flights), sig: sig(f) };
    const scroller = view.querySelector('.days');
    const keep = scroller?.scrollLeft;
    view.innerHTML = flightHTML(flights, f, meta);
    document.title = `${f.number} · ${statusOf(f).label.replace(/&amp;/g, '&')} · Airside`;
    const days = view.querySelector('.days');
    const on = days?.querySelector('[aria-current]');
    if (days && on) days.scrollLeft = keep ?? on.offsetLeft - days.clientWidth / 2 + on.clientWidth / 2;
    mountMap();
  };

  // Alerts button: re-render in place so the button and the note update.
  view.onclick = async e => {
    if (!current || !last) return;
    if (!e.target.closest('#watch')) return;
    await watch.toggle(current);
    if (my === token) {
      render(last.flights, last.f, last.meta);
      view.querySelector('#watch')?.focus({ preventScroll: true });
    }
  };

  // A saved copy shows instantly (and is all there is without signal).
  const snap = readSnap(number);
  if (snap) {
    const f = pick(snap.flights, date, from);
    if (f) {
      adopt(f);
      render(snap.flights, f, { at: snap.at, saved: true });
    }
  }
  load(false);
}

// Phones get the system share sheet; elsewhere the link goes to the clipboard.
const canShare = typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;

view.addEventListener('click', async e => {
  const btn = e.target.closest('#copy');
  if (!btn) return;
  const url = new URL(btn.dataset.link, location.href).href;
  if (canShare) {
    try { await navigator.share({ title: document.title, url }); } catch { /* closed the sheet */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    btn.lastChild.textContent = ' Link copied';
  } catch {
    btn.lastChild.textContent = ' Copy from the address bar';
  }
  setTimeout(() => { if (btn.isConnected) btn.lastChild.textContent = ' Copy link'; }, 2400);
});

const stampTail = f => `updated ${viewerTime()} your time${isFinal(f) ? '' : ' · refreshes every minute'}`;
const stampHTML = f => `${longDate(f.dep.sched, f.dep.tz)} · ${stampTail(f)}`;

function flightHTML(flights, f, meta = {}) {
  const s = statusOf(f);
  const at = hhmm(meta.at ?? Date.now());
  const watching = watch.isWatched(f);
  const perm = watch.notifyPermission();
  const ago = meta.at && Date.now() - meta.at > 60_000 ? rel(meta.at / 1000) : 'a moment ago';
  const updated = meta.offline ? `last updated ${at} your time`
    : meta.saved ? `saved copy from ${at} your time, updating…`
    : stampTail(f);
  return `
    ${meta.offline ? `<p class="offline" role="status"><b>Couldn’t refresh.</b> Showing what Airside last saw at ${at} (${ago}). It updates by itself when live data returns.</p>` : ''}
    <nav class="crumbs"><a href="?airport=${esc(f.dep.iata)}&board=departures" data-nav>${icon('back')}${esc(f.dep.city || f.dep.iata)} departures</a></nav>
    <header class="fl-head">
      <p class="plate-num">${esc(f.number)}</p>
      <div class="fl-title">
        <h1>${esc(f.dep.city)} to ${esc(f.arr.city)}</h1>
        <p class="sub">${esc(f.airline?.name ?? '')}</p>
      </div>
      <div class="fl-actions">
        ${isFinal(f) && !watching ? '' : `<button class="ghost watch-btn" id="watch" type="button" aria-pressed="${watching}">${icon(watching ? 'bellOn' : 'bell')}<span>${watching ? 'Alerts on' : 'Alert me'}</span></button>`}
        <button class="ghost" id="copy" data-link="${esc(flightUrl(f))}" type="button">${icon('link')}<span> ${canShare ? 'Share' : 'Copy link'}</span></button>
      </div>
    </header>
    ${meta.alias && meta.alias !== f.number ? `<p class="hint">${icon('search')}You searched for ${esc(meta.alias)}; this flight is listed as ${esc(f.number)}, the airline’s two-letter code.</p>` : ''}
    ${daysHTML(flights, f)}
    <section class="status tone-${s.tone}">
      <p class="status-main" aria-live="polite"><span class="dot"></span><strong>${s.label}</strong>${s.note ? `<span class="status-note">${esc(s.note)}</span>` : ''}</p>
      ${!isFinal(f) && !airborne(f) && (f.dep.terminal || f.dep.gate) ? `<p class="gate-now">${[f.dep.terminal && 'Terminal ' + esc(f.dep.terminal), f.dep.gate && 'Gate ' + esc(f.dep.gate)].filter(Boolean).join(' · ')}</p>` : ''}
      <p class="status-detail">${s.detail}</p>
      <p class="status-meta" id="stamp">${longDate(f.dep.sched, f.dep.tz)} · ${updated}</p>
      ${watching ? `<p class="status-meta alert-note">${icon('bellOn')}You'll get an alert when the gate or terminal appears or changes, the departure time moves, at take-off and landing, if the flight is cancelled or diverted, and when the bag belt is assigned, while Airside is open${
        perm === 'denied' ? '. Notifications are blocked for this site in your browser settings, so alerts only show on this page' : perm === 'unsupported' ? '. This browser can only show them on this page' : ''}.</p>` : ''}
    </section>
    <section class="route" aria-label="Route">
      <div class="route-bar">
        <p class="rb-end"><span class="code">${esc(f.dep.iata)}</span><span class="city">${esc(f.dep.city)}</span></p>
        ${trackHTML(f)}
        <p class="rb-end rb-arr"><span class="code">${esc(f.arr.iata)}</span><span class="city">${esc(f.arr.city)}</span></p>
      </div>
      ${airborne(f) ? '<div class="map-slot"></div>' : ''}
      <div class="ends">${endHTML(f, 'dep')}${endHTML(f, 'arr')}</div>
    </section>
    ${recordHTML(flights)}
    ${detailsHTML(flights, f, meta)}`;
}

function daysHTML(flights, sel) {
  if (flights.length < 2) return '';
  const counts = new Map();
  for (const f of flights) {
    const date = dayKey(f.dep.sched, f.dep.tz);
    counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  return `<nav class="days" aria-label="Other dates">${flights.map(f => {
    const tone = f.dep.sched < nowS() ? statusOf(f).tone : null;
    const legs = counts.get(dayKey(f.dep.sched, f.dep.tz));
    return `<a class="day" href="${flightUrl(f)}" data-nav ${f === sel ? 'aria-current="date"' : ''}>
      ${tone ? `<span class="dot tone-${tone}"></span>` : ''}${dayLabel(f.dep.sched, f.dep.tz)}${legs > 1 ? ` · ${esc(f.dep.iata)}–${esc(f.arr.iata)}` : ''}</a>`;
  }).join('')}</nav>`;
}

function progress(f) {
  if (f.state === 'landed') return 1;
  if (f.state !== 'airborne' && f.state !== 'departed') return 0;
  const a = f.dep.actual ?? f.dep.sched, b = f.arr.est ?? f.arr.sched;
  return Math.min(0.96, Math.max(0.04, (nowS() - a) / (b - a)));
}

function trackHTML(f) {
  const p = progress(f);
  const km = distanceKm(f.dep, f.arr);
  return `<div class="track" style="--p:${p.toFixed(3)}">
    <div class="track-line"><span class="track-fill"></span>${icon('cruise', 'track-plane')}</div>
    <p class="track-meta">${f.arr.sched && f.dep.sched ? dur(f.arr.sched - f.dep.sched) : ''}${km ? ` · ${num(km)} km` : ''}</p>
  </div>`;
}

const plate = (label, v) => `<div class="plate${v ? '' : ' is-empty'}"><span>${label}</span><b>${v ? esc(v) : '–'}</b></div>`;

function endHTML(f, side) {
  const a = f[side];
  const dep = side === 'dep';
  const guess = dep ? null : arrEstimate(f); // before take-off: carried over from the departure delay
  const best = a.actual ?? a.est ?? guess;
  const moved = best && a.sched && Math.abs(best - a.sched) >= 60;
  const tone = best ? toneOf(best - a.sched) : 'idle';
  const gateLabel = a.gate && /^[A-Z]$/.test(a.gate) ? 'Gate area' : 'Gate';
  const note = borderNote(f, side);
  return `<div class="end">
    <p class="end-label">${icon(dep ? 'departure' : 'arrival')}${dep ? 'Departure' : 'Arrival'} · ${esc(a.name || a.iata)}</p>
    <dl class="times">
      <div><dt>Scheduled</dt><dd${moved ? ' class="was"' : ''}>${hm(a.sched, a.tz)}</dd></div>
      <div><dt>${a.actual ? (dep ? 'Departed' : 'Landed') : 'Expected'}</dt><dd class="t-${best ? tone : 'idle'}">${best ? `${guess && best === guess ? '≈\u2009' : ''}${hm(best, a.tz)}` : '–'}</dd></div>
    </dl>
    <p class="tz">Local time (${esc(a.tzAbbr || a.tz)}), ${longDate(a.sched, a.tz)}${guess && best === guess ? '. Estimated from the departure time until the plane takes off.' : ''}</p>
    <div class="plates">
      ${plate('Terminal', a.terminal)}${plate(gateLabel, a.gate)}${dep ? plate('Check-in', a.desk) : plate('Bag belt', a.belt)}
    </div>
    ${dep && !a.gate ? '<p class="tz">The gate usually appears here a few hours before departure.</p>' : ''}
    ${note ? `<p class="hint">${icon('passport')}${note}</p>` : ''}
  </div>`;
}

// Secondary information lives in folds. Their open state survives the
// once-a-minute refresh and is remembered between visits.
const openFolds = new Set(store.get('folds', []));
view.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches?.('details.fold')) return;
  if (d.open) openFolds.add(d.id); else openFolds.delete(d.id);
  store.set('folds', [...openFolds]);
}, true);

const fold = (id, title, hint, body) => `<details class="fold" id="${id}"${openFolds.has(id) ? ' open' : ''}>
  <summary><span class="fold-title">${title}</span>${hint ? `<span class="fold-hint">${hint}</span>` : ''}</summary>
  <div class="fold-body">${body}</div>
</details>`;

function recordHTML(flights) {
  const now = nowS();
  // The lookup asks for at most 100 records over a bounded window, so this
  // ceiling only matches the source's own cap — it never hides returned data.
  const done = flights.filter(f => (f.state === 'landed' && f.arr.actual) ||
    ((f.state === 'canceled' || f.state === 'diverted') && f.dep.sched < now)).slice(-100);
  const past = flights.filter(f => f.dep.sched < now - 3600 && f.state !== 'scheduled').reverse();
  if (!past.length) return '';
  // Stats and chart cover the window shown, so the numbers match the bars.
  const flown = done.filter(f => f.arr.actual);
  const delays = flown.map(f => (f.arr.actual - f.arr.sched) / 60);
  const onTime = delays.filter(d => d < LATE / 60).length;
  const sorted = [...delays].sort((a, b) => a - b);
  const median = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : 0;
  const pct = done.length ? Math.round(onTime / done.length * 100) : null;
  const usually = median > 0 ? `usually ${median} min late` : median < 0 ? `usually ${-median} min early` : 'usually on schedule';
  const hint = done.length >= 2 ? `${pct}% on time · ${usually}` : `${past.length} recent flight${past.length > 1 ? 's' : ''}`;
  return fold('record', 'Punctuality', hint, `${done.length >= 2 ? chartHTML(done, delays, onTime, median, pct) : ''}
    <h3>Recent flights</h3>
    ${historyHTML(past.slice(0, 100))}`);
}

function chartHTML(done, delays, onTime, median, pct) {
  const lost = done.length - delays.length;
  const avgLate = delays.length ? Math.round(delays.reduce((t, d) => t + Math.max(0, d), 0) / delays.length) : 0;
  const top = Math.max(30, Math.ceil(Math.max(0, ...delays) / 15) * 15);
  const bottom = Math.max(15, Math.ceil(Math.max(0, ...delays.map(d => -d)) / 15) * 15);
  const span = top + bottom;
  const y = v => ((top - v) / span * 100).toFixed(2); // % from top
  const bars = done.map(f => {
    if (!f.arr.actual) {
      return `<div class="col"><span class="x" style="top:${y(0)}%">×</span><span class="lbl down" style="top:${y(0)}%">${f.state === 'canceled' ? 'Cncl' : 'Div'}</span></div>`;
    }
    const d = Math.round((f.arr.actual - f.arr.sched) / 60);
    const hi = Math.max(d, 0), lo = Math.min(d, 0);
    const label = d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '0';
    return `<div class="col" title="${shortDay(f.dep.sched, f.dep.tz)}: ${lateness(d * 60)}">
      <span class="bar tone-${toneOf(d * 60)}" style="top:${y(hi)}%;height:${Math.max(0.8, (hi - lo) / span * 100).toFixed(2)}%"></span>
      <span class="lbl ${d >= 0 ? 'up' : 'down'}" style="top:${y(d >= 0 ? hi : lo)}%">${label}</span>
    </div>`;
  }).join('');
  return `<div class="stats">
      <p><b>${pct}%</b><span>on time, ${onTime} of ${done.length}</span></p>
      <p><b>${median > 0 ? '+' : median < 0 ? '−' : ''}${Math.abs(median)} min</b><span>typical arrival</span></p>
      <p><b>${avgLate} min</b><span>average delay</span></p>
      ${lost ? `<p><b>${lost}</b><span>cancelled or diverted</span></p>` : ''}
    </div>
    <figure class="chart">
      <div class="chart-plot" role="img" aria-label="Arrival minutes late or early for each of the last ${done.length} flights">
        <span class="rule zero" style="top:${y(0)}%"></span>
        <span class="rule limit" style="top:${y(15)}%"><em>15 min late</em></span>
        ${bars}
      </div>
      <div class="chart-days">${done.map(f => `<span>${shortDay(f.dep.sched, f.dep.tz).replace(' ', '<br>')}</span>`).join('')}</div>
      <figcaption>Minutes early or late at arrival. A flight counts as on time if it lands less than 15 minutes after schedule.</figcaption>
    </figure>`;
}

function historyHTML(past) {
  return `<div class="table-wrap"><table class="hist">
      <thead><tr><th scope="col">Date</th><th scope="col">Departed</th><th scope="col">Landed</th><th scope="col" class="opt">In the air</th><th scope="col" class="opt">Aircraft</th><th scope="col">Arrival</th></tr></thead>
      <tbody>${past.map(f => {
        const s = statusOf(f);
        const d = f.arr.actual ? f.arr.actual - f.arr.sched : null;
        return `<tr>
          <th scope="row"><a href="${flightUrl(f)}" data-nav>${shortDay(f.dep.sched, f.dep.tz)}</a></th>
          <td>${hm(f.dep.actual, f.dep.tz)}</td>
          <td>${hm(f.arr.actual, f.arr.tz)}</td>
          <td class="opt">${f.dep.actual && f.arr.actual ? dur(f.arr.actual - f.dep.actual) : '–'}</td>
          <td class="opt">${esc(f.aircraft.reg || '–')}</td>
          <td><span class="pill tone-${s.tone}">${d != null ? esc(lateness(d)) : esc(s.label)}</span></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
}

function detailsHTML(flights, f, meta) {
  const flown = flights.filter(x => x.dep.actual && x.arr.actual);
  const avg = flown.length ? flown.reduce((t, x) => t + x.arr.actual - x.dep.actual, 0) / flown.length : null;
  const diff = (offsetMin(f.arr.tz, f.arr.sched) - offsetMin(f.dep.tz, f.dep.sched)) / 60;
  const km = distanceKm(f.dep, f.arr);
  const model = f.aircraft.model || f.aircraft.code;
  const codes = a => [a.iata, a.icao].filter(Boolean).map(esc).join(' · ');
  const rows = [
    ['Aircraft', model ? `${esc(model)}${f.aircraft.model && f.aircraft.code ? ` <small>${esc(f.aircraft.code)}</small>` : ''}` : 'Not assigned yet'],
    ['Registration', f.aircraft.reg ? esc(f.aircraft.reg) : 'Not assigned yet'],
    f.callsign && ['Callsign', esc(f.callsign)],
    f.codeshares.length && ['Also sold as', esc(f.codeshares.join(', '))],
    ['From', `${esc(f.dep.name)} <small>${codes(f.dep)}</small>`],
    ['To', `${esc(f.arr.name)} <small>${codes(f.arr)}</small>`],
    km && ['Distance', `${num(km)} km <small>${num(Math.round(km / 1.852))} nm direct</small>`],
    ['Scheduled gate to gate', dur(f.arr.sched - f.dep.sched)],
    avg && ['Usual time in the air', `${dur(avg)} <small>over ${flown.length} flights</small>`],
    ['Time difference', diff === 0 ? 'Same time zone' : `${esc(f.arr.city)} is ${dur(Math.abs(diff) * 3600)} ${diff > 0 ? 'ahead' : 'behind'}`],
  ].filter(Boolean);
  const hint = [model, f.aircraft.reg].filter(Boolean).map(esc).join(' · ');
  return fold('details', 'Flight details', hint, `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <p class="source">Data from Flightradar24, last updated at ${hhmm(meta.at)} your time.</p>`);
}

// Offline support and alert notifications.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* file:// or blocked */ });
watch.startWatcher();

route();
