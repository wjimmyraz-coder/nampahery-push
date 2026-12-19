// Nampahery Ahy: mandefa push (FCM) rehefa misy fijoroana vaovao ao amin'ny feed.
// Mandeha amin'ny GitHub Actions isaky ny 15 minitra. Tsy manoratra ny votoaty ao anaty log (public ny repo).
import { createSign } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const TOPIC = 'actualite';
const STATE = 'state.json';
const MAX_SEND = 5;
const SEEN_LIMIT = 300;
const KEEPALIVE_DAYS = 20;

let sa;
try { sa = JSON.parse(process.env.SA_KEY || '{}'); } catch { sa = {}; }
if (!sa.client_email || !sa.private_key || !sa.project_id) {
  console.error('SA_KEY tsy hita na tsy mety.');
  process.exit(1);
}
const project = sa.project_id;
const b64u = (b) => Buffer.from(b).toString('base64url');

async function failure(prefix, res) {
  let status = '';
  try { status = (await res.json())?.error?.status || ''; } catch { /* tsy misy JSON */ }
  return new Error(`${prefix} ${res.status} ${status}`.trim());
}

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + signature }),
  });
  if (!res.ok) throw await failure('Token', res);
  return (await res.json()).access_token;
}

async function latestFeed(token) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'feed' }],
      orderBy: [{ field: { fieldPath: 'publishedAt' }, direction: 'DESCENDING' }],
      limit: 20,
    } }),
  });
  if (!res.ok) throw await failure('Firestore', res);
  return (await res.json())
    .filter((r) => r.document)
    .map((r) => {
      const f = r.document.fields || {};
      return {
        id: r.document.name.split('/').pop(),
        title: f.title?.stringValue || '',
        published: f.publishedAt?.timestampValue || '',
      };
    })
    .filter((x) => x.published);
}

async function send(token, story) {
  const body = (story.title || '').trim().slice(0, 120) || 'Fijoroana vaovao';
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      topic: TOPIC,
      notification: { title: 'Fijoroana vaovao ao amin\u2019ny Actualit\u00e9', body },
      data: { type: 'feed', storyId: story.id },
      android: { priority: 'HIGH', notification: { channel_id: 'actualite', tag: story.id } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
    } }),
  });
  if (!res.ok) throw await failure('FCM', res);
}

const VERSES = JSON.parse(readFileSync(new URL('./verses.json', import.meta.url), 'utf8'));
const TZ = 'Indian/Antananarivo';
const VERSE_FROM_HOUR = 5;
const VERSE_UNTIL_HOUR = 11;

function localNow() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const y = get('year'), m = get('month'), d = get('day'), h = get('hour');
  return { y, m, d, h, key: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}

function verseOfDay(now) {
  const n = Math.floor(Date.UTC(now.y, now.m - 1, now.d) / 86400000);
  return VERSES[((n % VERSES.length) + VERSES.length) % VERSES.length];
}

async function sendVerse(token, verse) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      topic: 'verset',
      notification: { title: verse.ref, body: `${verse.head}. ${verse.body}` },
      data: { type: 'verset' },
      android: { priority: 'HIGH', ttl: '21600s', notification: { channel_id: 'verset', tag: 'verset' } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
    } }),
  });
  if (!res.ok) throw await failure('FCM verset', res);
}

const mode = process.argv[2] || 'poll';
const token = await accessToken();

if (mode === 'test') {
  await send(token, { id: 'test', title: 'Fitsapana: mandeha ny notification' });
  console.log('test: voalefa');
  process.exit(0);
}

if (mode === 'verse') {
  await sendVerse(token, verseOfDay(localNow()));
  console.log('verset: voalefa (fitsapana)');
  process.exit(0);
}

const items = await latestFeed(token);
const today = new Date().toISOString().slice(0, 10);
let state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : null;

if (!state) {
  writeFileSync(STATE, JSON.stringify({ seen: items.map((i) => i.id), touched: today }, null, 1) + '\n');
  console.log(`init: feed=${items.length}, tsy nisy notification`);
  process.exit(0);
}

const fresh = items.filter((i) => !state.seen.includes(i.id)).reverse();
let sent = 0;
let problem = null;
for (const item of fresh) {
  if (sent < MAX_SEND) {
    try { await send(token, item); sent++; } catch (e) { problem = e; break; }
  }
  state.seen.push(item.id);
}
state.seen = state.seen.slice(-SEEN_LIMIT);
const nowLocal = localNow();
if (nowLocal.h >= VERSE_FROM_HOUR && nowLocal.h < VERSE_UNTIL_HOUR && state.lastVerse !== nowLocal.key) {
  try {
    await sendVerse(token, verseOfDay(nowLocal));
    state.lastVerse = nowLocal.key;
    console.log('verset: voalefa');
  } catch (e) {
    problem = problem || e;
  }
}
const age = (Date.parse(today) - Date.parse(state.touched || today)) / 86400000;
if (fresh.length || age >= KEEPALIVE_DAYS) state.touched = today;
writeFileSync(STATE, JSON.stringify(state, null, 1) + '\n');
console.log(`feed=${items.length} vaovao=${fresh.length} voalefa=${sent}`);
if (problem) { console.error(problem.message); process.exit(1); }
