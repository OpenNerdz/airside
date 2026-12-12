// Only loaded for descriptions. All flight identities, times and routes come from the feed.
import { board } from './fr24.js';
import { dayKey, hm, offsetMin, nowS } from './format.js';

const normal = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\d]+/gu, ' ').trim();
const aliases = {
  rio: 'GIG SDU', murcia: 'RMU', brum: 'BHX', heathrow: 'LHR', gatwick: 'LGW', stansted: 'STN',
  luton: 'LTN', 'london city': 'LCY', london: 'LHR LGW STN LTN LCY SEN YXU',
  majorca: 'PMI', mallorca: 'PMI', palma: 'PMI', tenerife: 'TFS TFN',
  'tenerife south': 'TFS', 'tenerife north': 'TFN', 'gran canaria': 'LPA',
  lanzarote: 'ACE', fuerteventura: 'FUE', 'east midlands': 'EMA',
  bradford: 'LBA', 'leeds bradford': 'LBA', 'bradford uk': 'LBA',
  'bradford pennsylvania': 'BFD', 'bradford pa': 'BFD', 'bradford usa': 'BFD', 'bradford us': 'BFD',
  belfast: 'BFS BHD', 'new york': 'JFK LGA EWR', paris: 'CDG ORY BVA',
  'newcastle upon tyne': 'NCL', 'costa del sol': 'AGP', 'glasgow prestwick': 'PIK',
};
const airlines = {
  ryanair: 'FR RK', easyjet: 'U2 EC DS', jet2: 'LS', 'british airways': 'BA',
  wizz: 'W6 W9 W4', tui: 'BY', vueling: 'VY', 'aer lingus': 'EI', emirates: 'EK',
  klm: 'KL', lufthansa: 'LH', iberia: 'IB', 'air france': 'AF', norwegian: 'DY D8',
};
const words = new Set(('a am pm air at to on in by it my me the for and any about flight flights plane from into out of ' +
  'take off up pick get fly go via is was can you find show this with airport around near today tomorrow yesterday ' +
  'morning tonight afternoon evening early late midnight noon landing arriving leaving going departing headed ' +
  'arrives lands departs leaves day next now want need looking when where time lunchtime tomorow someone arrivals departures getting boarding one two three four five six seven eight nine ten eleven twelve').split(' '));

export function indexAirports(rows) {
  const places = new Map(), names = new Map(), countries = new Map();
  const regions = new Intl.DisplayNames(['en'], { type: 'region' });
  const add = (key, code) => {
    key = normal(key);
    if (!key || words.has(key)) return;
    if (!names.has(key)) names.set(key, new Set());
    names.get(key).add(code);
  };
  for (const [code, city, cc, name] of rows) {
    places.set(code, { code, city, cc, name: name || city });
    add(city, code);
    add(name, code);
    if (/^[A-Z]{2}$/.test(cc)) countries.set(normal(regions.of(cc)), cc);
  }
  for (const [key, codes] of Object.entries(aliases)) {
    names.set(key, new Set(codes.split(' ').filter(c => places.has(c))));
  }
  // An explicit airport code takes precedence over a same-named town.
  for (const code of places.keys()) {
    if (!words.has(code.toLowerCase())) names.set(code.toLowerCase(), new Set([code]));
  }
  return { places, names, countries };
}

let data;
export function airports() {
  return data ??= fetch(new URL('../data/airports.json', import.meta.url))
    .then(r => { if (!r.ok) throw Error('Airport list unavailable'); return r.json(); })
    .then(indexAirports).catch(e => { data = null; throw e; });
}

// Single typo or adjacent transposition. Always ask before using a fuzzy match.
function close(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.length > b.length
    ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
function readTime(raw) {
  const hours = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const text = raw.toLowerCase().replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g,
    word => String(hours.indexOf(word) + 1)).replace(/([ap])\.m\.?/g, '$1m');
  const clock = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*([ap]m)\b|\b(\d{1,2}):([0-5]\d)\b|\b(\d{2})([0-5]\d)\b(?!-)/);
  if (clock) {
    let h = +(clock[1] ?? clock[4] ?? clock[6]);
    const m = +(clock[2] ?? clock[5] ?? clock[7] ?? 0);
    if (m > 59 || h > 23 || (clock[3] && (h > 12 || !h))) return { invalid: true };
    if (clock[3]) h = h % 12 + (clock[3] === 'pm' ? 12 : 0);
    return { minute: h * 60 + m, radius: 90 };
  }
  if (/\b\d{1,2}:\d{2}\b/.test(text)) return { invalid: true };
  const bare = text.match(/\b(?:at|about|around|by|near|roughly) (\d{1,2})\b|\b(\d{1,2}) (?:tonight|this evening|in the morning)\b/);
  if (bare) {
    const hour = +(bare[1] ?? bare[2]);
    if (hour > 23) return { invalid: true };
    if (hour === 0 || hour > 12) return { minute: hour * 60, radius: 90 };
    if (/\b(tonight|evening|afternoon|night)\b/.test(text)) return { minute: (hour % 12 + 12) * 60, radius: 90 };
    if (text.includes('morning')) return { minute: hour % 12 * 60, radius: 90 };
    return { hour, radius: 90 };
  }
  for (const [part, minute, radius] of [
    ['early morning', 360, 120], ['morning', 510, 210], ['afternoon', 900, 180],
    ['evening', 1200, 180], ['tonight', 1260, 180], ['lunchtime', 780, 90],
    ['noon', 720, 60], ['midnight', 0, 60],
  ]) if (text.includes(part)) return { minute, radius, part };
  return {};
}

// Resolve named dates without a year to the next occurrence.
const months = 'january february march april may june july august september october november december'.split(' ');
function calendarDate(text) {
  const iso = text.match(/\b\d{4}-\d\d-\d\d\b/);
  if (iso) return { day: iso[0], phrase: iso[0] };
  const match = [...text.toLowerCase().matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?(?: of)?\s+([a-z]+)(?:\s+(\d{4}))?\b/g)]
    .find(m => months.some(month => m[2] === month || m[2] === month.slice(0,3)));
  if (!match) return null;
  const month = months.findIndex(m => match[2] === m || match[2] === m.slice(0,3));
  const now = new Date();
  let year = Number(match[3] || now.getFullYear());
  const suffix = [month + 1, +match[1]].map(n => String(n).padStart(2,'0')).join('-');
  if (!match[3] && year + '-' + suffix < dayKey(now.getTime()/1000, Intl.DateTimeFormat().resolvedOptions().timeZone)) year++;
  return { day: year + '-' + suffix, phrase: match[0] };
}

export function parse(text, db) {
  text = text.replace(/\btomorow\b/gi, 'tomorrow');
  const calendar = calendarDate(text);
  if (calendar) text = text.toLowerCase().replace(calendar.phrase, ' ');
  const q = normal(text.replace(/\beasy\s+jet\b/gi, 'easyjet').replace(/\bjet\s+2\b/gi, 'jet2'));
  const tokens = q.split(' ');
  const airline = Object.keys(airlines).find(k => (' ' + q + ' ').includes(' ' + k + ' '));
  const day = calendar?.day ||
    q.match(/\b(today|tomorrow|yesterday|tonight)\b/)?.[0] || weekdays.find(d => tokens.includes(d));
  const time = readTime(text);
  const arrival = /\b(arriv\w*|land\w*|pick\w*(?: \w+){0,3} up|pickup|collect\w*|touch down)\b/.test(q);
  const hits = [];
  let side;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === 'from') { side = 'from'; continue; }
    if (['to','into','towards'].includes(t)) { side = 'to'; continue; }
    if (words.has(t) || weekdays.includes(t) || /\d/.test(t) || airline?.split(' ').includes(t)) continue;
    for (let n = Math.min(5, tokens.length - i); n; n--) {
      const key = tokens.slice(i, i + n).join(' ');
      const codes = db.names.get(key), country = db.countries.get(key);
      if (!codes && !country) continue;
      // A repeated route (including a paste inside the original text) is still
      // one journey. Keep different airports and opposite directions distinct.
      const duplicate = hits.some(h => h.side === side && (h.key === key ||
        (codes?.size === 1 && h.codes.length === 1 && codes.has(h.codes[0]))));
      if (!duplicate) hits.push({ key, codes: [...(codes ?? [])], country: codes ? null : country, side });
      side = null;
      i += n - 1;
      break;
    }
  }
  if (hits.length < 2) {
    for (const t of tokens) {
      if (t.length < 5 || words.has(t) || weekdays.includes(t) || /\d/.test(t) ||
          hits.some(h => h.key.includes(t)) || airline?.includes(t)) continue;
      const codes = new Set();
      for (const [name, list] of db.names) if (close(t, name)) for (const code of list) codes.add(code);
      if (codes.size && codes.size <= 8) {
        hits.push({ key: t, codes: [...codes], fuzzy: true, side: tokens[tokens.indexOf(t)-1] === 'from' ? 'from' : side });
        break;
      }
    }
  }
  const result = { ...time, day, airline, arrival, hits };
  for (const h of hits) if (h.side) result[h.side] = h;
  for (const h of hits) {
    if (h.side) continue;
    if (!result.from && (result.to || hits.length > 1)) result.from = h;
    else if (result.from || arrival || /\b(bound|going|headed)\b/.test(q)) result.to = h;
    else if (/\b(depart\w*|leaving|takes off)\b/.test(q)) result.from = h;
    else result.unsure = h;
  }
  if ((tokens.includes('from') && !result.from) || (tokens.includes('to') && !result.to)) {
    result.missing = tokens.includes('from') && !result.from ? 'from' : 'to';
  }
  return result;
}

function localDay(day, tz, now) {
  if (!day) return null;
  if (day.includes('-')) return day;
  const date = new Date(dayKey(now, tz) + 'T00:00:00Z');
  const delta = weekdays.includes(day) ? (weekdays.indexOf(day) - date.getUTCDay() + 7) % 7
    : day === 'tomorrow' ? 1 : day === 'yesterday' ? -1 : 0;
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function rank(rows, query, now = nowS(), outside = false) {
  const matches = new Map();
  for (const f of rows) {
    if (['from','to'].some(k => {
      const h = query[k], place = k === 'from' ? f.dep : f.arr;
      return h && (h.country ? h.country !== place.cc : !h.codes.includes(place.iata));
    })) continue;
    if (query.airline && !airlines[query.airline].split(' ').includes(f.airline?.iata || f.number.slice(0,2)) &&
        !normal(f.airline?.name ?? '').includes(query.airline)) continue;
    const side = query.arrival ? f.arr : f.dep;
    if (!side.sched) continue;
    const day = localDay(query.day, side.tz, now);
    if (day ? dayKey(side.sched, side.tz) !== day : side.sched < now - 3600) continue;
    const [h, m] = hm(side.sched, side.tz).split(':').map(Number);
    const diff = Math.abs(h * 60 + m - (query.minute ?? h * 60 + m));
    const distance = Math.min(diff, 1440 - diff);
    if ((distance > (query.radius ?? 0)) !== outside) continue;
    const id = [f.number, f.dep.sched, f.dep.iata, f.arr.iata].join('/');
    const date = dayKey(side.sched, side.tz);
    const finished = query.arrival ? f.arr.actual : f.dep.actual;
    const inactive = !day && (finished || side.sched < now || ['canceled','diverted'].includes(f.state));
    matches.set(id, { f, distance, at: side.sched, date, inactive: !!inactive });
  }
  // An earlier travel day wins over a closer clock time on a later day.
  return [...matches.values()].sort((a,b) => a.inactive - b.inactive ||
    a.date.localeCompare(b.date) || a.distance - b.distance || a.at - b.at);
}

// Search the destination's arrivals when the origin is unknown. The time in
// "6am to Murcia" still refers to departure, in each origin's own time zone.
export async function search(query, active, getBoard = board) {
  const dep = query.from?.codes[0], arr = query.to?.codes[0];
  const useArrivals = !!arr && (query.arrival || !dep);
  const code = useArrivals ? arr : dep;
  const mode = useArrivals ? 'arrivals' : 'departures';
  const now = nowS();
  let from = Math.floor((now - 3600) / 60) * 60;
  let first = await getBoard(code, mode, { from });
  if (!first?.airport) throw Error('No board');
  const airport = first.airport;
  const nearby = first.rows;
  const date = localDay(query.day, airport.tz, now);
  const sameSide = useArrivals === query.arrival;
  if (date || (sameSide && query.minute != null)) {
    const midnight = Date.parse((date || dayKey(now, airport.tz)) + 'T00:00:00Z') / 1000;
    const start = midnight + (sameSide && query.minute != null ? (query.minute - query.radius) * 60 : 0);
    let target = start - offsetMin(airport.tz, start) * 60 - (!sameSide && query.arrival ? 86400 : 0);
    if (!date && target + 2 * query.radius * 60 < now - 3600) target += 86400;
    if (!date) target = Math.max(from, target);
    if (active() && (target < from || target - from > 3600)) {
      from = target;
      first = await getBoard(code, mode, { from, airport, details: false });
    }
  }
  const rows = [...first.rows];
  let page = 1;
  const results = () => {
    const matches = rank(rows, query, now);
    const alternatives = !matches.length && query.minute != null
      ? rank([...nearby, ...rows], query, now, true).slice(0, 3) : [];
    return { matches, alternatives, more: page < first.pages, airport, mode };
  };
  const next = async () => {
    const r = await getBoard(code, mode, { from, page: page + 1, details: false, airport });
    rows.push(...r.rows);
    page++;
    return results();
  };
  while (active() && page < Math.min(3, first.pages) && !results().matches.length) await next();
  return { ...results(), next };
}

// Use the same local names and aliases for the board picker and route editor.
export function airportOptions(db, value) {
  const key = normal(value);
  if (!key) return [];
  const codes = new Set(db.names.get(key));
  for (const [name, list] of db.names) {
    if (codes.size >= 10) break;
    if (name.startsWith(key)) for (const code of list) codes.add(code);
  }
  return [...codes].map(code => db.places.get(code)).slice(0, 10);
}

export function airportCode(db, input) {
  const value = input.value.trim();
  const codes = db.names.get(normal(value));
  const code = db.places.has(value.toUpperCase()) ? value.toUpperCase()
    : codes?.size === 1 ? [...codes][0] : '';
  if (!code && value) {
    input.setCustomValidity(codes?.size ? 'Choose one of the suggested airports.' : 'Check the city or enter the airport code.');
    input.reportValidity();
    return null;
  }
  return code;
}
