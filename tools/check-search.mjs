// Offline search and intent tests. No paid service calls or secrets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { airportOptions, indexAirports, parse, rank, search } from '../js/search.js';
import intent from '../netlify/functions/intent.mjs';

const db = indexAirports(JSON.parse(readFileSync(new URL('../data/airports.json', import.meta.url))));
const query = s => parse(s, db);
const example = query('Flight at 6am to Murcia');
assert.deepEqual(example.to.codes, ['RMU']);
assert.equal(example.minute, 360);
assert.equal(example.arrival, false);
for (const place of ['Bradford', 'Bradford Airport', 'Leeds', 'Leeds Bradford', 'Leeds-Bradford']) {
  assert.deepEqual(query('from ' + place).from.codes, ['LBA']);
}
const bradford = 'flying from bradford to alicante around 6am what flight is it?';
const splitPaste = bradford.slice(0, 3) + bradford + bradford.slice(3);
for (const text of [bradford, splitPaste, bradford + ' ' + bradford, bradford + ' from LBA to ALC']) {
  const trip = query(text);
  assert.equal(trip.hits.length, 2);
  assert.deepEqual(trip.from.codes, ['LBA']);
  assert.deepEqual(trip.to.codes, ['ALC']);
  assert.equal(trip.minute, 360);
}
assert.equal(query('from Bradford to Alicante via Manchester').hits.length, 3);
assert.equal(query('from Bradford to Bradford').hits.length, 2);
assert.deepEqual(query('6am from bradford to Murcia').from.codes, ['LBA']);
assert.deepEqual(query('from Alicante to Bradford').to.codes, ['LBA']);
for (const place of ['BFD', 'Bradford Regional', 'Bradford PA', 'Bradford USA', 'Bradford Pennsylvania']) {
  assert.deepEqual(query('from ' + place).from.codes, ['BFD']);
}
assert.equal(query('from Brum to Murcia about six').hour, 6);
assert.equal(query('Ryanair landing in Birmingham around 8 tonight').minute, 1200);
assert.equal(query('picking someone up from Spain around lunchtime').arrival, true);
assert.equal(query('from Spain to MAN').from.country, 'ES');
assert.equal(query('to Murica').to.fuzzy, true);
assert.equal(query('to London').to.codes.includes('LHR'), true);
assert.equal(query('to Málaga').to.codes[0], 'AGP');
assert.equal(query('from Manchester to Alicante tomorrow morning').from.codes.includes('MAN'), true);
assert.equal(query('from MAN to ALC').to.codes[0], 'ALC');
assert.equal(query('arriving at 12am in Murcia').minute, 0);
assert.equal(query('from RMU at 25:40').invalid, true);
assert.equal(query('Getting on the plane in Murcia at 6am').unsure.key, 'murcia');
assert.equal(query('to RMU from XYZ').missing, 'from');
assert.equal(query('from Brum to Murcia at 6 on 20 July 2030').day, '2030-07-20');
assert.equal(query('ALC MAN').to.codes[0], 'MAN');
const dep = Date.parse('2030-07-20T05:00:00Z') / 1000; // 06:00 in Birmingham
const flight = (number, shift = 0) => ({
  number, dep: { iata: 'BHX', tz: 'Europe/London', sched: dep + shift, cc: 'GB' },
  arr: { iata: 'RMU', tz: 'Europe/Madrid', sched: dep + 9600 + shift, cc: 'ES' },
});
const rows = [flight('LS10', 1800), flight('FR2154'), flight('FR2154'), flight('FR30', 7200)];
assert.deepEqual(rank(rows, example, dep - 60).map(m => m.f.number), ['FR2154','LS10']);
assert.equal(rank(rows, query('Ryanair landing in Murcia at 9:40am'), dep - 60)[0].distance, 0);
assert.equal(rank(rows, query('from MAN to Murcia'), dep - 60).length, 0);
assert.equal(rank(rows, query('to Murcia on 2030-07-21'), dep - 60).length, 0);
assert.equal(rank(rows, query('to Murcia on 2030-07-20 at 06:00'), dep - 60).length, 2);
const differentDays = [flight('FR11', 86400), flight('FR22', 600), flight('FR33', 1800)];
assert.deepEqual(rank(differentDays, example, dep - 3600).map(m => m.f.number), ['FR22', 'FR33', 'FR11']);
assert.equal(airportOptions(db, 'bradford')[0].code, 'LBA');
const late = query('from BHX to RMU 2030-07-20 at 3am');
const other = await search(late, () => true, async () => ({
  airport: { iata: 'BHX', tz: 'Europe/London' }, pages: 1,
  rows: [...differentDays, { ...flight('WRONG'), arr: { iata: 'ALC' } }],
}));
assert.equal(other.matches.length, 0);
assert.deepEqual(other.alternatives.map(m => m.f.number), ['FR22','FR33']);
const checked = [];
const first = await search(example, () => true, async (code, mode, { page = 1 }) => {
  assert.equal(code, 'RMU');
  assert.equal(mode, 'arrivals');
  checked.push(page);
  return { airport: { iata: 'RMU', tz: 'Europe/Madrid' }, pages: 5, rows: page === 4 ? rows : [] };
});
assert.deepEqual(checked, [1,2,3]);
assert.equal(first.more, true);
assert.equal((await first.next()).matches.length, 2);

const request = (text, origin = 'http://localhost:8787', extra = {}) => new Request('https://example.com/api/intent', {
  method: 'POST', headers: { origin }, body: JSON.stringify({ text, ...extra, questions: { bogus: 'ignored' } }),
});
globalThis.Netlify = { env: { get: () => undefined } };
assert.equal((await intent(request('query', 'https://example.org'))).status, 403);
assert.equal((await intent(request('a'.repeat(161)))).status, 400);
assert.equal((await intent(request('Murcia'))).status, 503);
globalThis.Netlify.env.get = key => key === 'TYPESAFE_API_KEY' ? 'mock' : undefined;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
  assert.deepEqual(Object.keys(JSON.parse(options.body).questions), ['direction','time']);
  return Response.json({ answers: { direction: { choice: 'from', confidence: .97 },
    time: { choice: 'arrival', confidence: .5 } } });
};
assert.deepEqual(await (await intent(request('Murcia'))).json(), { direction: 'from', time: 'unclear' });
const airportRequest = codes => request('from Manc', undefined, { airport: 'from', codes });
assert.equal((await intent(airportRequest(['bad code']))).status, 400);
globalThis.fetch = async () => Response.json({ answers: { airport: { choice: 'MAN', confidence: .95 } } });
assert.equal((await (await intent(airportRequest())).json()).airport, 'MAN');
assert.equal((await (await intent(airportRequest(['LBA']))).json()).airport, 'unclear');
globalThis.fetch = async () => Response.json({ answers: { airport: { choice: 'MAN', confidence: .78 } } });
assert.equal((await (await intent(airportRequest())).json()).airport, 'unclear');
console.log('Passed airport, time, ranking, pagination and Jev boundary checks.');
