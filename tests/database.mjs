import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const database = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres?sslmode=disable';

function psql(args, sql = '') {
  return new Promise((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', database, ...args]);
    let output = '';
    let errors = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { errors += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error(errors)));
    child.stdin.on('error', reject);
    child.stdin.end(sql);
  });
}

await psql(['--single-transaction', '-f', 'supabase/schema.sql']);
await psql(['-f', 'supabase/manual-tests/accept_trip_invitation.sql']);
await psql(['-f', 'supabase/manual-tests/ledger.sql']);
await psql(['-f', 'supabase/manual-tests/access.sql']);
await psql(['-f', 'supabase/manual-tests/privacy.sql']);
await psql(['-f', 'supabase/manual-tests/participants.sql']);
console.log('Schema, invitation, ledger, access, participants and privacy checks passed.');

// Hold the trip row in a third session until both clients are queued for it.
// The isolated fixture is committed so all three connections can see it.
const trip = randomUUID();
const accounts = [randomUUID(), randomUUID()];
async function race(commands, expectedError) {
  const tag = 'race-' + randomUUID();
  const holder = spawn('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', database]);
  let released = false;
  const closed = new Promise((resolve, reject) => {
    holder.on('error', reject);
    holder.on('close', code => code === 0 ? resolve() : reject(new Error('Lock holder failed')));
  });
  const ready = new Promise((resolve, reject) => {
    holder.stdout.on('data', data => { if (data.toString().includes('locked')) resolve(); });
    holder.on('error', reject);
    holder.on('close', () => reject(new Error('Unable to lock fixture')));
  });
  holder.stdin.write("begin; select id from trips where id='" + trip + "' for update; select 'locked';\n");
  try {
    await ready;
    const results = Promise.allSettled(commands.map((command, i) => psql([],
      "set application_name='" + tag + "'; set role authenticated; select set_config('request.jwt.claim.sub','" +
      accounts[i] + "',false); " + command)));
    let queued = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const waiting = await psql([], "select count(*) from pg_stat_activity where application_name='" + tag + "' and wait_event_type='Lock';");
      if (waiting === '2') { queued = true; break; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    holder.stdin.end('commit;\n');
    released = true;
    const outcomes = await results;
    assert.ok(queued, 'Both writers must reach the lock');
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
    assert.match(outcomes.find(r => r.status === 'rejected').reason.message, expectedError);
  } finally {
    if (!released) holder.stdin.end('rollback;\n');
    await closed;
  }
}

await psql([], "insert into trips(id,name) values('" + trip + "','Concurrency " + trip + "');");
try {
  await psql([], "insert into trip_memberships(trip_id,user_id,role) values " +
    accounts.map(id => "('" + trip + "','" + id + "','owner')").join(',') + ' on conflict do nothing;');
  // Each owner demotes the other. The second caller must lose owner rights.
  await race([...accounts].reverse().map(id => "select update_trip_member_role('" + trip + "','" + id + "','member');"), /Only owner can change roles/);
  assert.equal(await psql([], "select count(*) from trip_memberships where trip_id='" + trip + "' and role='owner';"), '1');
  console.log('Concurrent owner demotions passed.');
} finally {
  await psql([], "delete from trips where id='" + trip + "';");
}
