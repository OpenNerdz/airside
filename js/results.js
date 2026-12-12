import { airports, parse, search } from './search.js?v=3';
import { esc, statusOf, store } from './flight.js';
import { hm, dayLabel, shortDay } from './format.js';

function matchHTML({ f }, url, best = false) {
  const status = statusOf(f);
  const day = dayLabel(f.dep.sched, f.dep.tz);

  const end = place => `<span class="match-end"><strong>${hm(place.sched, place.tz)} ${esc(place.iata)}</strong>
    <small>${place.sched ? shortDay(place.sched, place.tz) : 'Time unknown'}</small></span>`;
  return `<a class="match${best ? ' best' : ''}" href="${esc(url(f))}" data-nav>
    ${best ? '<span class="best-label">Best match</span>' : ''}
    <span class="match-head"><span><b class="mf-num">${esc(f.number)}</b> ${esc(f.airline?.name)}</span>
      <span class="tone-${status.tone}"><span class="dot"></span> ${status.label}</span></span>
    <b class="trip-day">${day} · ${esc(f.dep.city || f.dep.iata)} → ${esc(f.arr.city || f.arr.iata)}</b>
    <span class="match-route">${end(f.dep)}<span aria-hidden="true">→</span>${end(f.arr)}</span>
    <span class="match-action">Track flight <span aria-hidden="true">→</span></span>
  </a>`;
}

// Reuse a successful interpretation when the traveller changes the day or
// returns from tracking. Keep only the last request, in this tab's memory.
let lastIntent;
async function interpret(payload) {
  const body = JSON.stringify(payload);
  if (lastIntent?.body === body) return lastIntent.result;
  const response = await fetch('https://airside-live.netlify.app/api/intent', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body, signal: AbortSignal.timeout(4500), referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw Error('Interpreter unavailable');
  const result = await response.json();
  lastIntent = { body, result };
  return result;
}

async function assist(root, text, q, db, params, active) {
  if (!store.get('autoJev', true) || params.has('manual') || /@|https?:|\d{6,}/i.test(text)) return;
  const fuzzy = q.hits.find(h => h.fuzzy && !params.has(h === q.from ? 'from' : 'to'));
  const missing = q.missing && !params.has(q.missing) ? q.missing : null;
  const unknown = !q.hits.length && !params.has('from') && !params.has('to');
  if (!q.unsure && !fuzzy && !missing && !unknown) return;
  const payload = { text };
  if (fuzzy) {
    payload.airport = fuzzy === q.from ? 'from' : fuzzy === q.to ? 'to' : 'unknown';
    payload.codes = fuzzy.codes;
  } else if (missing || unknown) {
    payload.airport = missing || 'unknown';
  }
  root.innerHTML = '<p role="status">Jev is checking your description…</p>';
  let answer;
  try { answer = await interpret(payload); }
  catch { return; }
  if (!active() || !store.get('autoJev', true) || !answer) return;

  const direction = ['from','to'].includes(answer.direction) ? answer.direction : null;
  let applied = false;
  if (q.unsure && direction) {
    q[direction] = q.unsure;
    delete q.unsure;
    applied = true;
  }
  const code = answer.airport;
  if (payload.airport && db.places.has(code)) {
    if (fuzzy && fuzzy.codes.includes(code)) {
      fuzzy.codes = [code];
      fuzzy.fuzzy = false;
      applied = true;
    } else if (!fuzzy && (missing || unknown)) {
      const chosen = params.get('direction');
      const side = missing || (['from', 'to'].includes(chosen) ? chosen : direction);
      const hit = { codes: [code], key: db.places.get(code).name, inferred: true };
      if (side && !q[side] && !q[side === 'to' ? 'from' : 'to']?.codes.includes(code)) {
        q[side] = hit;
        delete q.missing;
        applied = true;
      } else if (!side) q.unsure = hit;
    }
  }
  if (applied && !params.has('event') && answer.time === 'arrival') q.arrival = true;
  return applied;
}

export async function showResults(root, text, params, active, url, go) {
  const db = await airports();
  if (!active()) return;
  const q = parse(text, db);
  if (['today','tomorrow'].includes(params.get('day'))) q.day = params.get('day');
  if (params.get('day') === 'any') delete q.day;
  if (params.get('time') === 'any') {
    delete q.minute;
    delete q.hour;
    delete q.part;
  }
  const link = (label, patch) => {
    const p = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) p.set(key, value);
    return `<a class="chip" data-nav href="?${esc(p)}">${esc(label)}</a>`;
  };
  const ask = (title, choices = '') => {
    root.innerHTML = `<h2>${esc(title)}</h2><div class="chips">${choices}</div>`;
  };
  const direction = params.get('direction');
  if (q.unsure && ['from','to'].includes(direction)) {
    q[direction] = q.unsure;
    delete q.unsure;
  }
  if (params.has('event')) q.arrival = params.get('event') === 'arrival';
  if (q.invalid || (q.day?.includes('-') && (!Number.isFinite(Date.parse(q.day)) ||
      new Date(q.day).toISOString().slice(0,10) !== q.day))) {
    return ask('Check the date and time. Try “6am tomorrow to Murcia”.');
  }
  if (q.hour) {
    const period = params.get('period');
    if (!['am','pm'].includes(period)) {
      return ask('Which time did you mean?', link(q.hour + ' am', { period: 'am' }) +
        link(q.hour + ' pm', { period: 'pm' }));
    }
    q.minute = (q.hour % 12 + (period === 'pm' ? 12 : 0)) * 60;
  }
  if (q.hits.length > 2) return ask('Enter one departure and one arrival airport.');
  const assisted = await assist(root, text, q, db, params, active);
  if (!active()) return;
  if (q.missing && q.hits.length) {
    return ask(`Check the airport you’re flying ${q.missing}. Try its three-letter code.`);
  }
  if (q.unsure) {
    const label = q.unsure.key.toUpperCase();
    return ask('Which way are you flying?', link('From ' + label, { direction: 'from' }) +
      link('To ' + label, { direction: 'to' }));
  }
  for (const side of ['from','to']) {
    const hit = q[side];
    const choice = params.get(side);
    if (choice && db.places.has(choice) && (!hit || hit.codes.includes(choice))) {
      q[side] = { codes: [choice] };
    } else if (hit && (hit.fuzzy || hit.codes.length > 1)) {
      const recent = store.get('airports', []);
      const priority = code => recent.includes(code) ? 0 : db.places.get(code).cc === 'GB' ? 1 : 2;
      const choices = hit.codes.sort((a,b) => priority(a) - priority(b)).map(code => {
        const place = db.places.get(code);
        return link(`${code} · ${place.name}, ${place.cc}`, { [side]: code });
      });
      return ask(hit.fuzzy ? 'Did you mean one of these airports?' :
        side === 'from' ? 'Which airport are you leaving from?' : 'Which airport are you flying to?', choices.join(''));
    }
  }
  if (!q.from?.codes.length && !q.to?.codes.length) {
    const side = q.missing || (q.from?.country ? 'to' : q.to?.country ? 'from' : q.arrival ? 'to' : 'from');
    ask(`Add the airport you’re flying ${side}`, store.get('airports', []).slice(0,5)
      .filter(c => db.places.has(c)).map(c => link(c + ' · ' + db.places.get(c).city, { [side]: c })).join(''));
    root.insertAdjacentHTML('beforeend', '<p>Include a city or airport code in your search, for example “from Spain to Manchester”.</p>');
    return;
  }
  if (q.from?.codes[0] && q.from.codes[0] === q.to?.codes[0]) {
    return ask('Choose different departure and arrival airports.');
  }
  const region = hit => {
    if (hit.country) return hit.key;
    const code = hit.codes[0];
    const place = db.places.get(code);
    // Show the resolved name when a search uses a different local name.
    if (hit.inferred || (hit.key && hit.key !== code.toLowerCase() && hit.key !== place.city.toLowerCase())) {
      return place.name + ' (' + code + ')';
    }
    return code;
  };
  const time = q.part || (q.minute != null ? [Math.floor(q.minute / 60), q.minute % 60].map(v => String(v).padStart(2,'0')).join(':') : '');
  const displayDay = q.day ? q.day[0].toUpperCase() + q.day.slice(1) : 'Upcoming';
  const summary = [q.from && 'From ' + region(q.from), q.to && 'To ' + region(q.to), displayDay,
    q.airline, time && (q.arrival ? 'Landing ' : 'Departing ') + time].filter(Boolean).join(' · ');
  const isoDay = /^\d{4}-\d{2}-\d{2}$/.test(q.day) ? q.day : '';
  const field = (name, label) => {
    const hit = q[name];
    return `<label>${label}<input type="search" data-airport id="city-${name}" name="${name}" aria-controls="city-${name}-options"
      autocomplete="off" value="${esc(hit?.country ? hit.key : hit?.codes[0])}" placeholder="City or code" maxlength="45"></label>`;
  };
  const dayLink = d => d === q.day ? `<span class="chip selected" aria-current="true">${displayDay}</span>`
    : link(d === 'today' ? 'Today' : 'Tomorrow', { day: d });
  root.innerHTML = `<div class="criteria">
    <h2>${esc(summary)}</h2>
    ${assisted ? `<p class="search-help">Jev interpreted your search. ${link('Choose manually', { manual: 1 })}</p>` : ''}
    <div class="chips">${q.day ? link('Any day', { day: 'any' }) : '<span class="chip selected" aria-current="true">Any day</span>'}${dayLink('today')}${dayLink('tomorrow')}
      <button class="chip" type="button" aria-expanded="false" aria-controls="edit-trip" id="edit-search">Edit search</button>
    </div>
    <form id="edit-trip" hidden>
      ${field('from','From')}${field('to','To')}
      <div id="city-from-options" class="airport-options"></div>
      <div id="city-to-options" class="airport-options"></div>
      <label>Date<input type="date" name="date" value="${isoDay}" aria-describedby="date-note"></label>
      <label>Time<input type="time" name="clock" value="${q.part ? '' : time}"></label>
      <p id="date-note">${isoDay ? 'Clear the date for any upcoming day.' : 'Blank date keeps “' + esc(displayDay) + '”.'}${q.part ? ' Blank time keeps ' + esc(q.part) + '. ' + link('Clear time', { time: 'any' }) : ''}</p>
      <label>Time refers to<select name="when"><option value="departure">Departure</option>
        <option value="arrival" ${q.arrival ? 'selected' : ''}>Arrival</option></select></label>
      <button class="ghost">Apply changes</button>
    </form>
    <p class="search-help">Local times${time && !q.part ? ' · within 90 minutes' : ''}${time ? ' · ' + link(q.arrival ? 'Use departure time' : 'Use arrival time', { event: q.arrival ? 'departure' : 'arrival' }) : ''}</p>
    </div><div id="found"><p role="status">Checking live schedules…</p></div>`;
  const edit = root.querySelector('#edit-trip');
  const toggle = root.querySelector('#edit-search');
  toggle.onclick = () => {
    edit.hidden = !edit.hidden;
    toggle.setAttribute('aria-expanded', String(!edit.hidden));
  };
  edit.onsubmit = e => {
    e.preventDefault();
    const input = edit.elements;
    const read = side => input[side].value.trim();
    const from = read('from');
    const to = read('to');
    if (from.toLowerCase() === to.toLowerCase()) {
      input.to.setCustomValidity(from ? 'Choose a different destination.' : 'Add a departure or arrival airport.');
      input.to.reportValidity();
      return;
    }
    const day = input.date.value || (isoDay ? '' : q.day);
    const revised = [q.airline, from && 'from ' + from, to && 'to ' + to, day,
      input.when.value === 'arrival' && 'landing', input.clock.value || q.part].filter(Boolean).join(' ');
    go('?find=' + encodeURIComponent(revised));
  };
  edit.oninput = () => edit.elements.to.setCustomValidity('');
  edit.onkeydown = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      toggle.click();
      toggle.focus();
    }
  };
  const found = root.querySelector('#found');
  const draw = ({ matches, alternatives, more, airport, mode }, next) => {
    if (!active()) return;
    const top = matches[0];
    const highlight = q.minute != null && top && !top.inactive && top.at >= Date.now() / 1000 && !['canceled','diverted'].includes(top.f.state);
    found.innerHTML = matches.length ? `<p role="status" class="search-help" tabindex="-1">${matches.length} matching flight${matches.length === 1 ? '' : 's'} · ${q.day && q.minute != null ? 'Closest time first' : 'Earliest day first'}</p>
      ${matches.map((m,i) => matchHTML(m, url, highlight && i === 0)).join('')}`
      : `<p role="status" tabindex="-1">${alternatives.length ? 'No matches in that time window. Here are other scheduled times.' : 'No matches on the schedules checked.'}</p>
        ${time ? `<div class="chips">${link('Show all times', { time: 'any' })}</div>` : ''}
        ${alternatives.map(m => matchHTML(m, url)).join('')}`;
    if (more) {
      found.insertAdjacentHTML('beforeend', '<button class="more">Check later flights</button>');
      found.querySelector('.more').onclick = async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Checking…';
        try {
          const seen = new Set([...found.querySelectorAll('.match')].map(a => a.href));
          draw(await next(), next);
          if (!active()) return;
          const added = [...found.querySelectorAll('.match')].find(a => !seen.has(a.href));
          (added || found.querySelector('.more') || found.querySelector('[role=status]')).focus();
        }
        catch { btn.disabled = false; btn.textContent = 'Couldn’t load later flights · Retry'; }
      };
    }
    found.insertAdjacentHTML('beforeend', `<p class="search-help"><a href="?airport=${esc(airport.iata)}&board=${mode}" data-nav>View ${esc(airport.iata)} ${mode}</a></p>`);
  };
  try {
    const result = await search(q, active);
    draw(result, result.next);
  } catch {
    if (active()) found.innerHTML = `<p>Couldn’t check live schedules.</p>${link('Try again', {})}`;
  }
}
