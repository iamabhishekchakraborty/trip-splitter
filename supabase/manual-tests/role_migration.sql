-- Simulate pre-upgrade data inside the local test transaction only.
begin;
alter table trip_memberships drop constraint trip_memberships_role_check;
alter table trip_invitations drop constraint trip_invitations_role_check;
create temp table legacy as select gen_random_uuid() as trip, gen_random_uuid() as creator,
  gen_random_uuid() as former_admin, gen_random_uuid() as membership;
insert into trips(id,name,created_by) select trip,'Migration ' || trip,creator from legacy;
insert into trip_memberships(trip_id,user_id,role) select trip,creator,'owner' from legacy;
insert into trip_memberships(id,trip_id,user_id,role) select membership,trip,former_admin,'admin' from legacy;
insert into trip_invitations(trip_id,token,created_by,role,accepted_at)
  select trip,gen_random_uuid()::text,creator,'admin',null::timestamptz from legacy union all
  select trip,gen_random_uuid()::text,former_admin,'member',null from legacy union all
  select trip,gen_random_uuid()::text,creator,'member',null from legacy union all
  select trip,gen_random_uuid()::text,creator,'admin',now() from legacy;
\ir ../schema.sql
\ir ../schema.sql
do $$
declare f legacy%rowtype;
begin
  select * into f from legacy;
  assert exists(select from trip_memberships where id=f.membership and role='member' and user_id=f.former_admin);
  assert exists(select from trips where id=f.trip and created_by=f.creator and not creator_departed);
  assert (select count(*) from trip_invitations where trip_id=f.trip and revoked_at is not null) = 2;
  assert exists(select from trip_invitations where trip_id=f.trip and role='member' and created_by=f.creator and revoked_at is null);
  assert exists(select from trip_invitations where trip_id=f.trip and role='admin' and accepted_at is not null and revoked_at is null);
end;
$$;
rollback;
