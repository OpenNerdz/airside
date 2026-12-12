// Fixed questions only. The browser never receives a provider key or controls model options.
const origins = new Set(['https://opennerdz.github.io', 'http://127.0.0.1:8787', 'http://localhost:8787']);
// A constrained set for nicknames when the local index found no close spelling.
const common = {
  LBA: 'Leeds Bradford', MAN: 'Manchester UK', LPL: 'Liverpool John Lennon',
  NCL: 'Newcastle upon Tyne', BHX: 'Birmingham UK', EMA: 'East Midlands',
  BRS: 'Bristol', EDI: 'Edinburgh', GLA: 'Glasgow', DUB: 'Dublin',
  LHR: 'Heathrow', LGW: 'Gatwick', STN: 'Stansted', LTN: 'Luton',
  RMU: 'Murcia Corvera', ALC: 'Alicante', AGP: 'Malaga', PMI: 'Palma Mallorca',
  BCN: 'Barcelona', TFS: 'Tenerife South', FAO: 'Faro', ACE: 'Lanzarote',
};
const questions = {
  direction: {
    type: 'choice', instructions: 'Is the named airport the origin or destination of the flight?',
    criteria: { from: 'Origin', to: 'Destination', unclear: 'Missing, multiple places or ambiguous' },
  },
  time: {
    type: 'choice', instructions: 'What event does the time or pickup in this flight search refer to?',
    criteria: { departure: 'Take-off', arrival: 'Landing or meeting a passenger', unclear: 'Unspecified' },
  },
};

export default async function intent(req) {
  const origin = req.headers.get('origin');
  if (!origins.has(origin)) return new Response(null, { status: 403 });
  const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type', 'Cache-Control': 'no-store', Vary: 'Origin' };
  const empty = status => new Response(null, { status, headers });
  if (req.method === 'OPTIONS') return empty(204);
  if (req.method !== 'POST') return empty(405);
  if (Number(req.headers.get('content-length')) > 1024) return empty(413);
  const body = await req.json().catch(() => null);
  const text = body?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 160) return empty(400);
  const tasks = { ...questions };
  if (['from', 'to', 'unknown'].includes(body.airport)) {
    const codes = body.codes ?? [];
    if (!Array.isArray(codes) || codes.length > 8 ||
        codes.some(c => typeof c !== 'string' || !/^[A-Z]{3}$/.test(c))) return empty(400);
    const choices = codes.length ? Object.fromEntries(codes.map(c => [c, common[c] || 'IATA airport ' + c])) : common;
    const side = { from: 'departure airport', to: 'destination airport', unknown: 'single named airport' }[body.airport];
    tasks.airport = {
      type: 'choice',
      instructions: 'Identify the ' + side + ' from a clear nickname or spelling error. Choose unclear if absent, ambiguous or outside the list. Never infer from the other end of the route.',
      criteria: { ...choices, unclear: 'No clear match, including cities with several airports' },
    };
  }
  const key = Netlify.env.get('TYPESAFE_API_KEY');
  if (!key) return empty(503);
  const base = Netlify.env.get('TYPESAFE_BASE_URL') || 'https://api.typesafe.ai';
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/v1/systemone', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'jev-latest', state: text, questions: tasks }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return empty(502);
    const { answers } = await res.json();
    const read = k => {
      const answer = answers?.[k];
      return Object.hasOwn(tasks[k].criteria, answer?.choice) && answer.confidence >= (k === 'airport' ? 0.9 : 0.8)
        ? answer.choice : 'unclear';
    };
    const result = { direction: read('direction'), time: read('time') };
    if (tasks.airport) result.airport = read('airport');
    return Response.json(result, { headers });
  } catch { return empty(502); }
}

export const config = {
  path: '/api/intent',
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 12 },
};
