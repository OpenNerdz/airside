// Deterministic browser test. Uses the same local server and Playwright setup as shot.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? `${process.env.HOME}/projects/weather-showcase/node_modules/playwright-core`);
const base = process.argv[2] ?? 'http://127.0.0.1:8787/';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? '/data/data/com.termux/files/usr/bin/chromium-browser',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
});
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const airport = { code: { iata: 'ALC' }, name: 'Alicante', timezone: { name: 'Europe/Madrid' } };
  const flight = (number, origin = airport) => ({
    identification: { number: { default: number } },
    airport: { origin, destination: { code: { iata: 'MAN' }, name: 'Manchester' } },
    status: { generic: { status: { text: 'scheduled' } } },
    time: { scheduled: { departure: 1893539700, arrival: 1893546900 } },
  });
  const requests = [];
  let lists = 0;
  await page.route('https://api.flightradar24.com/**', async route => {
    const url = new URL(route.request().url());
    const reply = response => route.fulfill({ json: { result: { response } } });
    if (url.pathname.endsWith('/list.json')) {
      lists++;
      return reply({ data: [flight('FR22')] });
    }
    const n = Number(url.searchParams.get('page'));
    requests.push(n);
    if (requests.length === 2) return route.fulfill({ status: 503 });
    const data = [{ flight: flight('FR' + n + n, {}) }];
    return reply({ airport: { pluginData: {
      details: n === 1 ? airport : undefined,
      schedule: { departures: { page: { current: n, total: 2 }, data } },
    } } });
  });
  await page.goto(base);
  await page.waitForSelector('a.row');
  await page.fill('#filter', 'FR22');
  await page.click('#more');
  await page.getByText(/Retry$/).waitFor();
  await page.click('#more');
  await page.click('a.row:visible');
  await page.waitForSelector('#copy');
  assert.deepEqual(requests, [1, 2, 2]);
  assert.match(page.url(), /date=2030-01-02&from=ALC/);
  assert.match(await page.getAttribute('#copy', 'data-link'), /date=2030-01-02&from=ALC/);
  await page.goBack();
  await page.waitForSelector('a.row:visible');
  assert.equal(await page.inputValue('#filter'), 'FR22');
  assert.equal(await page.locator('a.row:visible').count(), 1);
  await page.goto(base + '?flight=FR22&date=2030-01-01&from=ALC');
  await page.click('.problem a');
  await page.waitForSelector('#copy');
  assert.match(await page.getAttribute('#copy', 'data-link'), /date=2030-01-02&from=ALC/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: url => { window.copied = url; } } });
  });
  await page.click('#copy');
  assert.match(await page.evaluate(() => window.copied), /flight=FR22&date=2030-01-02&from=ALC/);
  await page.click('#watch');
  await page.waitForSelector('#watch[aria-pressed=true]');
  await page.evaluate(async () => {
    const { readSnap } = await import('./js/flight.js');
    const { observe } = await import('./js/watch.js');
    const f = readSnap('FR22').flights[0];
    f.dep.est = f.dep.sched + 600;
    observe(f);
    observe(f);
  });
  assert.equal(await page.locator('.toast').count(), 1);
  assert.match(await page.innerText('.toast'), /10 min late/);
  await page.click('#watch');
  await page.waitForSelector('#watch[aria-pressed=false]');
  const before = lists;
  await page.evaluate(async () => {
    const { findFlight } = await import('./js/fr24.js');
    await Promise.all([1, 2].map(() => findFlight('FR22', { fresh: true })));
  });
  assert.equal(lists - before, 1);
  // Search descriptions take a separate path from flight numbers.
  await page.setViewportSize({ width: 320, height: 740 });
  const intentUrl = 'https://airside-live.netlify.app/api/intent';
  const unclear = base + '?find=getting+on+the+plane+in+Murcia+at+6am';
  let calls = 0;
  await page.route(intentUrl, route => {
    calls++;
    return route.fulfill({ status: 503 });
  });
  await page.goto(unclear);
  await page.getByText('Which way are you flying?').waitFor();
  assert.equal(calls, 1);
  await page.unroute(intentUrl);
  await page.route(intentUrl, route => {
    calls++;
    const { text } = route.request().postDataJSON();
    const json = text === 'Murcia' ? { direction: 'unclear' } :
      text === 'from Manc' ? { airport: 'MAN' } : { direction: 'from', time: 'departure' };
    return route.fulfill({ json });
  });
  await page.reload();
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /From .*RMU/);
  await page.getByText('Choose manually').click();
  await page.getByText('To MURCIA').click();
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /To .*RMU/);
  assert.equal(calls, 2);
  await page.goto(base + '?find=Murcia');
  await page.getByText('Which way are you flying?').waitFor();
  await page.fill('#q-home', 'from Manc');
  await page.press('#q-home', 'Enter');
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /Manchester .*MAN/);
  assert.equal(calls, 4);
  await page.fill('#q-home', 'from Bradford');
  await page.press('#q-home', 'Enter');
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /Leeds Bradford/);
  assert.equal(calls, 4);
  const routeText = 'flying from bradford to alicante around 6am what flight is it?';
  await page.fill('#q-home', routeText);
  assert.equal(await page.locator('#q-home').evaluate(input => {
    input.setSelectionRange(3, 3);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', input.value);
    return input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }), false);
  await page.fill('#q-home', routeText.slice(0,3) + routeText + routeText.slice(3));
  await page.press('#q-home', 'Enter');
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /Leeds Bradford .*LBA.*To ALC.*06:00/);
  assert.equal(calls, 4);
  await page.uncheck('.hero [data-jev]');
  await page.goto(unclear);
  await page.getByText('Which way are you flying?').waitFor();
  assert.equal(calls, 4);
  await page.check('.hero [data-jev]');
  await page.fill('#q-home', 'from Alicante to Manchester at six');
  await page.press('#q-home', 'Enter');
  await page.getByText('6 am', { exact: true }).click();
  await page.getByText('MAN · Manchester, GB').click();
  await page.waitForSelector('#found');
  assert.match(await page.innerText('#matches h2'), /From ALC · To MAN/);
  await page.fill('#q-home', 'from ALC to MAN 2030-01-02 at 00:15');
  await page.press('#q-home', 'Enter');
  await page.waitForSelector('.match');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.match(await page.getAttribute('.match', 'href'), /flight=FR11&date=2030-01-02&from=ALC/);
  await page.click('#found .more');
  await page.waitForSelector('.match[href*=FR22]');
  await page.click('.match[href*=FR22]');
  await page.waitForSelector('#copy');
  await page.click('#watch');
  await page.waitForSelector('#watch[aria-pressed=true]');
  await page.click('.brand');
  await page.waitForSelector('#my-flights [data-watch^=FR22] a');
  assert.match(await page.getAttribute('#my-flights [data-watch^=FR22] a','href'), /flight=FR22&date=2030-01-02&from=ALC/);
  await page.fill('#ap','Alicante');
  await page.waitForSelector('#ap-options .chip', { state: 'attached' });
  await page.press('#ap','Enter');
  await page.waitForURL('**/?airport=ALC&board=departures');
  await page.fill('#q-home','from ALC to MAN 2030-01-02 at 05:00');
  await page.press('#q-home','Enter');
  await page.getByText('Show all times').waitFor();
  await page.waitForSelector('#found .match');
  assert.equal(await page.locator('.best').count(), 0);
  await page.click('#edit-search');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await page.fill('#edit-trip [name=from]','Alicante');
  await page.fill('#edit-trip [name=clock]','00:15');
  await page.click('#edit-trip button.ghost');
  await page.waitForSelector('.best');
  await page.click('.best');
  await page.waitForSelector('#copy');
  await page.fill('#q-top', 'FR 22');
  await page.press('#q-top', 'Enter');
  await page.waitForURL('**/?flight=FR22');
  assert.deepEqual(errors, []);
  console.log('Passed pagination retry, filter restoration, date selection, sharing, delay alerts, request deduplication and description search.');
} finally {
  await browser.close();
}
