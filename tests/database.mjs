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
await psql(['-f', 'supabase/manual-tests/role_migration.sql']);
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
  // Race a direct invitation against its withdrawal before adding a co-owner.
  const direct = randomUUID();
  await psql([], `insert into trip_memberships(trip_id,user_id,role) values ('${trip}','${accounts[0]}','owner');
    insert into trip_invitations(id,trip_id,token,created_by) values ('${direct}','${trip}','${direct}','${accounts[0]}');`);
  await race([
    `select decide_trip_invitation('${trip}','${direct}','revoke');`,
    `select accept_trip_invitation('${direct}');`
  ], /Invitation (revoked|no longer active)/);
  assert.equal(await psql([], `select (accepted_at is null) <> (revoked_at is null)
    and (accepted_at is not null) = exists (select from trip_memberships where trip_id='${trip}' and user_id='${accounts[1]}')
    from trip_invitations where id='${direct}';`), 't');
  console.log('Concurrent acceptance and revocation passed.');
  const addOwners = () => psql([], "insert into trip_memberships(trip_id,user_id,role) values " +
    accounts.map(id => "('" + trip + "','" + id + "','owner')").join(',') +
    " on conflict (trip_id,user_id) do update set role='owner';");
  await addOwners();
  const invitation = randomUUID();
  await psql([], `insert into trip_invitations(id,trip_id,token,created_by,requires_approval,requested_by,requested_at)
    values ('${invitation}','${trip}','${invitation}','${accounts[0]}',true,'${randomUUID()}',now());`);
  await race(['decline', 'revoke'].map(action =>
    `select decide_trip_invitation('${trip}','${invitation}','${action}');`), /Invitation no longer active/);
  await race(accounts.map(() => `select leave_trip('${trip}');`), /Promote another owner before leaving/);
  assert.equal(await psql([], `select count(*) from trip_memberships where trip_id='${trip}' and role='owner';`), '1');
  console.log('Concurrent invitation decisions and owner departures passed.');
  await addOwners();
  // Each owner demotes the other. The second caller must lose owner rights.
  await race([...accounts].reverse().map(id => "select update_trip_member_role('" + trip + "','" + id + "','member');"), /Only owners can change roles/);
  assert.equal(await psql([], "select count(*) from trip_memberships where trip_id='" + trip + "' and role='owner';"), '1');
  console.log('Concurrent owner demotions passed.');
} finally {
  await psql([], "delete from trips where id='" + trip + "';");
}
