// Fixed questions only. The browser never receives a provider key or controls model options.
const origins = new Set(['https://opennerdz.github.io', 'http://127.0.0.1:8787', 'http://localhost:8787']);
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
  const text = (await req.json().catch(() => null))?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 160) return empty(400);
  const key = Netlify.env.get('TYPESAFE_API_KEY');
  if (!key) return empty(503);
  const base = Netlify.env.get('TYPESAFE_BASE_URL') || 'https://api.typesafe.ai';
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/v1/systemone', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'jev-latest', state: text, questions }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return empty(502);
    const { answers } = await res.json();
    const read = k => {
      const answer = answers?.[k];
      return Object.hasOwn(questions[k].criteria, answer?.choice) && answer.confidence >= 0.8
        ? answer.choice : 'unclear';
    };
    return Response.json({ direction: read('direction'), time: read('time') }, { headers });
  } catch { return empty(502); }
}

export const config = {
  path: '/api/intent',
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 12 },
};
