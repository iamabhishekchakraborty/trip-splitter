import { execFileSync } from 'node:child_process';
import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export const app = 'http://localhost:5173';
export const googleClient = 'local-test.apps.googleusercontent.com';
export const googleScript = 'https://accounts.google.com/gsi/client';
export const api = 'http://127.0.0.1:54321';
const mail = 'http://127.0.0.1:54324/api/v1';
const db = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres?sslmode=disable';
let anon, admin;

function sql(input) {
  return execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', db], { input, encoding: 'utf8' }).trim();
}

export async function startLocal() {
  let status;
  try {
    status = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8', stdio: 'pipe' }));
  } catch {
    throw Error('Local Supabase unavailable. Start Docker and run supabase start, then npm run test:db.');
  }
  assert.equal(status.API_URL, api);
  anon = status.ANON_KEY;
  admin = status.SERVICE_ROLE_KEY;
  assert.ok(anon && admin && anon !== admin, 'Local CLI keys missing');
  assert.equal(sql("select to_regprocedure('public.trip_ledger(uuid)') is not null"), 't', 'Run npm run test:db first');
  assert.ok((await fetch(mail + '/messages?limit=1', { redirect: 'error' })).ok, 'Start local Mailpit');
  const source = app + '/src/lib/supabase.js';
  let server;
  if (!await fetch(source, { redirect: 'error' }).catch(() => null)) {
    server = await createServer({
      envFile: false,
      define: {
        'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify(googleClient),
        'import.meta.env.VITE_GOOGLE_ORIGIN': JSON.stringify(app),
        'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(api),
        'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(anon)
      },
      server: { host: 'localhost', port: 5173, strictPort: true, hmr: false }
    });
    await server.listen();
  }
  try {
    const module = await (await fetch(source, { redirect: 'error' })).text();
    assert.ok(module.includes(anon) && module.includes(api) && !module.includes(admin) && !module.includes('.supabase.co'),
      'Port 5173 must be free or serving this checkout with local Supabase only.');
    const google = await (await fetch(app + '/src/lib/google.js', { redirect: 'error' })).text();
    assert.ok(google.includes(googleClient) && google.includes(app),
      'Free port 5173 so the suite can start Vite with the local Google fixture.');
    return server;
  } catch (error) {
    await server?.close();
    throw error;
  }
}

// Only account provisioning uses the admin credential. Every REST assertion uses the actor's session.
async function request(path, key, bearer, body) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    headers: { apikey: key, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(12000)
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

export async function provision(email, name) {
  const password = randomUUID();
  const created = await request('/auth/v1/admin/users', admin, admin, { email, password, email_confirm: true });
  assert.equal(created.status, 200, 'Local fixture account creation failed');
  const login = await request('/auth/v1/token?grant_type=password', anon, anon, { email, password });
  assert.equal(login.status, 200, 'Local fixture session failed');
  const actor = { email, session: login.data, id: login.data.user.id };
  await rpc(actor, 'update_my_display_name', { p_display_name: name });
  return actor;
}

export function rest(actor, route, body) {
  return request('/rest/v1/' + route, anon, actor.session.access_token, body);
}

export async function rpc(actor, name, args = {}) {
  const { status, data } = await rest(actor, 'rpc/' + name, args);
  assert.ok(status >= 200 && status < 300, name + ' failed (' + status + '): ' + data?.message);
  return data;
}

async function messages(email) {
  const url = new URL(mail + '/search');
  url.searchParams.set('query', 'to:' + email);
  const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.ok(result.ok, 'Mailpit search failed');
  return (await result.json()).messages.filter(m => m.To.length === 1 && m.To[0].Address === email);
}

export async function magicLink(email) {
  const [message] = await messages(email);
  if (!message) return null;
  const response = await fetch(mail + '/message/' + encodeURIComponent(message.ID), { redirect: 'error' });
  const html = (await response.json()).HTML;
  const link = new URL(html.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.ok(link.origin === api && link.pathname === '/auth/v1/verify', 'Unexpected verification endpoint');
  assert.ok(new URL(link.searchParams.get('redirect_to')).origin === app, 'Unexpected auth redirect');
  return link.href;
}

// Match exact generated names only. No database resets, shared inbox clears or wildcard deletes.
export async function cleanup(id, emails) {
  assert.match(id, /^[a-f0-9]{16}$/);
  for (const address of emails) assert.ok(new RegExp('^e2e-' + id + '-[a-z]+@example[.]test$').test(address));
  if (!emails.length) return;
  const list = emails.map(email => "'" + email + "'").join(',');
  const remaining = sql(`begin;
    create temp table actors on commit drop as select id from auth.users where email in (${list});
    create temp table fixture_trips on commit drop as select id from trips
      where name in ('Goa ${id}', 'Private ${id}') and created_by in (select id from actors);
    delete from expenses where trip_id in (select id from fixture_trips);
    delete from trips where id in (select id from fixture_trips);
    delete from user_profiles where user_id in (select id from actors);
    delete from auth.users where id in (select id from actors);
    select (select count(*) from auth.users where email in (${list}))
      + (select count(*) from user_profiles where email in (${list}))
      + (select count(*) from trips where name in ('Goa ${id}', 'Private ${id}'));
    commit;`);
  assert.equal(remaining, '0', 'Fixture cleanup incomplete');
  for (const email of emails) {
    const IDs = (await messages(email)).map(message => message.ID);
    // Mailpit interprets an empty list as "delete all".
    if (!IDs.length) continue;
    assert.ok(IDs.every(id => typeof id === 'string' && id.length > 0));
    const result = await fetch(mail + '/messages', {
      method: 'DELETE', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ IDs })
    });
    assert.ok(result.ok, 'Mailpit message cleanup failed: ' + result.status);
    assert.equal((await messages(email)).length, 0);
  }
}
