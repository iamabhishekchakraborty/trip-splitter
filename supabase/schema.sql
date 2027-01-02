create extension if not exists pgcrypto;

-- ============================================================
-- TABLES
-- ============================================================

create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_by uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  user_id uuid,
  name text not null,
  created_at timestamptz not null default now(),
  unique (trip_id, name)
);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  description text not null,
  amount numeric(12,2) not null check (amount > 0),
  paid_by uuid not null references members(id) on delete restrict,
  split_type text not null check (split_type in ('equal', 'manual')),
  expense_date date not null default current_date,
  is_settlement boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table if not exists expense_splits (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references expenses(id) on delete cascade,
  member_id uuid not null references members(id) on delete restrict,
  share_amount numeric(12,2) not null check (share_amount >= 0),
  created_at timestamptz not null default now(),
  unique (expense_id, member_id)
);

create table if not exists trip_memberships (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  user_id uuid not null,
  role text not null default 'member' check (role in ('owner', 'member')),
  invited_by uuid,
  created_at timestamptz not null default now(),
  unique (trip_id, user_id)
);

create table if not exists user_profiles (
  user_id uuid primary key,
  email text,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists trip_invitations (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  token text not null unique,
  invited_email text,
  role text not null default 'member' check (role = 'member'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz
);

-- ============================================================
-- MIGRATION GUARDS (safe to re-run, idempotent)
-- ============================================================

alter table trips add column if not exists created_by uuid;
-- The original creator is protected only for the duration of their first membership.
-- Never guess a creator for an older group, or reinstate protection after a rejoin.
alter table trips add column if not exists creator_departed boolean not null default false;
update trips t set creator_departed = true
where not creator_departed and created_by is not null and not exists (
  select from trip_memberships m where m.trip_id = t.id and m.user_id = t.created_by and m.role = 'owner'
);

-- Retain membership IDs and financial history. Retire outstanding elevated links.
alter table trip_memberships drop constraint if exists trip_memberships_role_check;
update trip_memberships set role = 'member' where role = 'admin';
alter table trip_memberships add constraint trip_memberships_role_check check (role in ('owner','member'));

alter table trip_invitations add column if not exists requires_approval boolean not null default false;
alter table trip_invitations add column if not exists requested_by uuid;
alter table trip_invitations add column if not exists requested_at timestamptz;
alter table trip_invitations add column if not exists declined_at timestamptz;
update trip_invitations i set revoked_at = now()
where accepted_at is null and revoked_at is null and declined_at is null
  and expires_at > now() and (role = 'admin' or not exists (
    select from trip_memberships m where m.trip_id = i.trip_id and m.user_id = i.created_by
      and (m.role = 'owner' or i.requires_approval)
  ));
-- Historical invitations keep the role originally offered.
alter table trip_invitations drop constraint if exists trip_invitations_role_check;
alter table trip_invitations add constraint trip_invitations_role_check check (role = 'member') not valid;
create index if not exists idx_my_requests on trip_invitations(requested_by, requested_at desc) where requested_by is not null;

alter table trips add column if not exists ledger_version bigint not null default 0;
alter table expenses add column if not exists request_id uuid;
create unique index if not exists idx_expense_request on expenses(trip_id, created_by, request_id) where request_id is not null;
alter table trips add column if not exists archived_at timestamptz;
alter table members add column if not exists user_id uuid;
alter table expenses add column if not exists trip_id uuid references trips(id) on delete cascade;
alter table expenses add column if not exists expense_date date;
alter table expenses add column if not exists created_by uuid;
alter table expenses add column if not exists updated_by uuid;
alter table expenses add column if not exists updated_at timestamptz;
alter table expenses add column if not exists is_settlement boolean not null default false;
alter table user_profiles add column if not exists display_name text;

update members set trip_id = '00000000-0000-0000-0000-000000000001' where trip_id is null;
update expenses set trip_id = '00000000-0000-0000-0000-000000000001' where trip_id is null;
update expenses set expense_date = created_at::date where expense_date is null;
update expenses set updated_at = created_at where updated_at is null;

alter table members alter column trip_id set not null;
alter table expenses alter column trip_id set not null;
alter table expenses alter column expense_date set default current_date;
alter table expenses alter column expense_date set not null;
alter table expenses alter column updated_at set default now();
alter table expenses alter column updated_at set not null;

alter table members drop constraint if exists members_name_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'members_trip_id_name_key'
  ) then
    alter table members add constraint members_trip_id_name_key unique (trip_id, name);
  end if;
end $$;

-- ============================================================
-- INDEXES
-- ============================================================

create index if not exists idx_members_trip_id on members(trip_id);
create index if not exists idx_members_user_id on members(user_id);
create unique index if not exists idx_members_trip_user_unique on members(trip_id, user_id) where user_id is not null;
create index if not exists idx_expenses_trip_id on expenses(trip_id);
create index if not exists idx_expenses_paid_by on expenses(paid_by);
create index if not exists idx_expense_splits_expense_id on expense_splits(expense_id);
create index if not exists idx_expense_splits_member_id on expense_splits(member_id);
create index if not exists idx_trip_memberships_trip_id on trip_memberships(trip_id);
create index if not exists idx_trip_memberships_user_id on trip_memberships(user_id);
create index if not exists idx_user_profiles_email on user_profiles(email);
create index if not exists idx_trip_invitations_trip_id on trip_invitations(trip_id);
create index if not exists idx_trip_invitations_token on trip_invitations(token);

-- ============================================================
-- SEED: backfill user_profiles from auth.users
-- ============================================================

insert into user_profiles (user_id, email, display_name, created_at, updated_at)
select
  id,
  lower(email),
  'Member ' || left(id::text, 6),
  created_at,
  now()
from auth.users
on conflict (user_id)
do update set
  email = excluded.email,
  display_name = coalesce(nullif(user_profiles.display_name, ''), excluded.display_name),
  updated_at = now();

-- ============================================================
-- FUNCTIONS
-- ============================================================

create or replace function sync_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.user_profiles (user_id, email, display_name, created_at, updated_at)
  values (
    new.id,
    lower(new.email),
    'Member ' || left(new.id::text, 6),
    coalesce(new.created_at, now()),
    now()
  )
  on conflict (user_id)
  do update set
    email = excluded.email,
    display_name = coalesce(nullif(public.user_profiles.display_name, ''), excluded.display_name),
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_synced on auth.users;
create trigger on_auth_user_synced
after insert or update of email
on auth.users
for each row
execute function public.sync_user_profile();

create or replace function is_trip_member(target_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from trip_memberships tm
    where tm.trip_id = target_trip_id and tm.user_id = auth.uid()
  );
$$;

create or replace function is_trip_owner(target_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from trip_memberships tm
    where tm.trip_id = target_trip_id
      and tm.user_id = auth.uid()
      and tm.role = 'owner'
  );
$$;

create or replace function preferred_display_name(target_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(
    (select nullif(trim(up.display_name), '') from user_profiles up where up.user_id = target_user_id),
    'Member ' || left(target_user_id::text, 6)
  );
$$;


-- All trip mutations serialize with archive and role changes on the trip row.
-- Called only from trusted functions, including the direct member-write trigger.
create or replace function lock_active_trip(p_trip_id uuid)
returns bigint language plpgsql set search_path = public as $$
declare
  version bigint;
  archived timestamptz;
begin
  select ledger_version, archived_at into version, archived
  from trips where id = p_trip_id for update;
  if not is_trip_member(p_trip_id) then
    raise exception 'You are not part of this trip';
  end if;
  if archived is not null then
    raise exception 'Archived groups are read-only';
  end if;
  return version;
end;
$$;
revoke all on function lock_active_trip(uuid) from public, anon, authenticated;

create or replace function guard_member_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform lock_active_trip(new.trip_id);
  return new;
end;
$$;
revoke all on function guard_member_write() from public, anon, authenticated;
drop trigger if exists guard_member_write on members;
create trigger guard_member_write before insert or update on members
for each row when (current_user = 'authenticated') execute function guard_member_write();

-- Caller holds the trip lock. Keep the same ledger ID through removal and rejoin.
create or replace function sync_participant_name(p_trip_id uuid, p_user_id uuid, p_name text)
returns uuid language plpgsql set search_path = public as $$
declare
  candidate text := left(p_name, 80);
  suffix text;
  ordinal integer := 1;
  participant_id uuid;
begin
  while exists (select from members where trip_id = p_trip_id and name = candidate
                and user_id is distinct from p_user_id) loop
    ordinal := ordinal + 1;
    suffix := ' (' || ordinal || ')';
    candidate := left(p_name, 80 - length(suffix)) || suffix;
  end loop;

  insert into members(trip_id, user_id, name) values (p_trip_id, p_user_id, candidate)
  on conflict (trip_id, user_id) where user_id is not null do update set name = excluded.name
  returning id into participant_id;
  return participant_id;
end;
$$;
revoke all on function sync_participant_name(uuid, uuid, text) from public, anon, authenticated;

create or replace function ensure_trip_member_record(
  p_trip_id uuid,
  p_user_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  effective_user_id uuid;
begin
  effective_user_id := coalesce(p_user_id, auth.uid());

  if effective_user_id is null then
    raise exception 'Authentication required';
  end if;

  -- Security: this function runs as its owner (security definer), so it must not
  -- trust its arguments. A caller may only create a member record for themselves,
  -- and only for a trip they already belong to. create_trip_with_owner,
  -- and accept_trip_invitation both insert the trip_memberships
  -- row before calling this, so they satisfy both checks.
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if effective_user_id <> auth.uid() then
    raise exception 'You can only create your own member record';
  end if;

  perform lock_active_trip(p_trip_id);
  return sync_participant_name(p_trip_id, effective_user_id, preferred_display_name(effective_user_id));
end;
$$;

create or replace function update_my_display_name(p_display_name text)
returns user_profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  clean_name text;
  profile_row user_profiles;
  group_id uuid;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  clean_name := nullif(trim(p_display_name), '');
  if clean_name is null then
    raise exception 'Display name is required';
  end if;

  if length(clean_name) > 80 then
    raise exception 'Display name is too long';
  end if;

  insert into user_profiles (user_id, email, display_name, created_at, updated_at)
  values (
    current_user_id,
    (select lower(email) from auth.users where id = current_user_id),
    clean_name,
    now(),
    now()
  )
  on conflict (user_id)
  do update set
    display_name = clean_name,
    updated_at = now()
  returning * into profile_row;

  -- Serialize multi-trip saves in a consistent order and recheck access after waiting.
  for group_id in
    select t.id from trips t join trip_memberships tm on tm.trip_id = t.id
    where tm.user_id = current_user_id and t.archived_at is null
    order by t.id for update of t
  loop
    if is_trip_member(group_id) then
      perform sync_participant_name(group_id, current_user_id, clean_name);
    end if;
  end loop;
  return profile_row;
end;
$$;

create or replace function create_trip_with_owner(trip_name text)
returns trips
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  new_trip trips;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  insert into trips (name, created_by)
  values (trim(trip_name), current_user_id)
  returning * into new_trip;

  insert into trip_memberships (trip_id, user_id, role, invited_by)
  values (new_trip.id, current_user_id, 'owner', current_user_id)
  on conflict (trip_id, user_id) do nothing;

  perform ensure_trip_member_record(new_trip.id, current_user_id);

  return new_trip;
end;
$$;

drop function if exists claim_unowned_trip(uuid);

create or replace function set_trip_archived(
  p_trip_id uuid,
  p_archived boolean
)
returns trips
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  updated_trip trips;
  participant record;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform 1 from trips where id = p_trip_id for update;
  if not is_trip_owner(p_trip_id) then
    raise exception 'Only owners can archive or restore this group';
  end if;

  update trips
  set archived_at = case when p_archived then now() else null end
  where id = p_trip_id
  returning * into updated_trip;

  if updated_trip is null then
    raise exception 'Trip not found';
  end if;

  if not p_archived then
    for participant in
      select tm.user_id, trim(up.display_name) as name from trip_memberships tm
      join user_profiles up on up.user_id = tm.user_id
      where tm.trip_id = p_trip_id and nullif(trim(up.display_name), '') is not null
      order by tm.id
    loop
      perform sync_participant_name(p_trip_id, participant.user_id, participant.name);
    end loop;
  end if;
  return updated_trip;
end;
$$;

create or replace function create_trip_invitation(
  p_trip_id uuid,
  p_invited_email text default null,
  p_role text default 'member',
  p_expiry_hours integer default 168
)
returns trip_invitations
language plpgsql
security definer
SET search_path = public, extensions
as $$
declare
  current_user_id uuid;
  invite_row trip_invitations;
  approval boolean;
begin
  current_user_id := auth.uid();
  perform lock_active_trip(p_trip_id);
  if p_role is distinct from 'member' then raise exception 'Invitations are for members only'; end if;
  approval := not is_trip_owner(p_trip_id);
  insert into trip_invitations (trip_id, token, invited_email, role, requires_approval, created_by, expires_at)
  values (
    p_trip_id,
    encode(gen_random_bytes(12), 'hex'),
    nullif(lower(trim(p_invited_email)), ''),
    'member',
    approval,
    current_user_id,
    now() + make_interval(hours => greatest(p_expiry_hours, 1))
  )
  returning * into invite_row;

  return invite_row;
end;
$$;

-- All callers hold the trip row lock. Resolve identity from the session or a
-- locked request. No client may invoke this helper with an arbitrary account.
create or replace function complete_trip_join(i trip_invitations, person uuid)
returns void language plpgsql set search_path = public as $$
begin
  insert into trip_memberships(trip_id, user_id, role, invited_by)
  values (i.trip_id, person, 'member', i.created_by);
  perform sync_participant_name(i.trip_id, person, preferred_display_name(person));
  update trip_invitations set accepted_at = now(), accepted_by = person where id = i.id;
  update trip_invitations set revoked_at = now()
    where trip_id = i.trip_id and requested_by = person and accepted_at is null
      and revoked_at is null and declined_at is null and expires_at > now();
end;
$$;
revoke all on function complete_trip_join(trip_invitations, uuid) from public, anon, authenticated;

-- A null result means the link is reserved for an owner decision. Never
-- reveal a trip ID to someone who has not been admitted.
create or replace function accept_trip_invitation(p_token text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  person uuid := auth.uid();
  target uuid;
  i trip_invitations;
  email_address text;
begin
  if person is null then raise exception 'Authentication required'; end if;
  select trip_id into target from trip_invitations where token = trim(p_token);
  if not found then raise exception 'Invitation not found'; end if;
  -- Same lock order as decisions, removal, departure and archive.
  perform 1 from trips where id = target for update;
  if not exists (select from trip_memberships where trip_id = target and role = 'owner')
    then raise exception 'Trip unavailable'; end if;
  if exists (select from trips where id = target and archived_at is not null)
    then raise exception 'Archived groups are read-only'; end if;
  select * into i from trip_invitations where trip_id = target and token = trim(p_token) for update;
  if not found then raise exception 'Invitation not found'; end if;
  if i.revoked_at is not null then raise exception 'Invitation revoked'; end if;
  if i.accepted_at is not null then raise exception 'Invitation already used'; end if;
  if i.declined_at is not null then raise exception 'Invitation declined'; end if;
  if i.expires_at <= clock_timestamp() then raise exception 'Invitation expired'; end if;
  if i.invited_email is not null then
    select lower(email) into email_address from auth.users where id = person;
    if email_address is null then raise exception 'Invitation requires an email-authenticated account'; end if;
    if lower(i.invited_email) <> email_address then raise exception 'Invitation is tied to a different email'; end if;
  end if;
  if is_trip_member(target) then raise exception 'You are already a member of this group'; end if;
  if i.role <> 'member'
     or not exists (select from trip_memberships where trip_id = target and user_id = i.created_by
                      and (role = 'owner' or i.requires_approval))
  then raise exception 'Trip unavailable'; end if;

  if i.requires_approval then
    if i.requested_by = person then return null; end if;
    if i.requested_by is not null then raise exception 'Invitation already used'; end if;
    if exists (select from trip_invitations where trip_id = target and requested_by = person
      and accepted_at is null and revoked_at is null and declined_at is null and expires_at > now())
    then raise exception 'You already have a pending request for this group'; end if;
    update trip_invitations set requested_by = person, requested_at = now() where id = i.id;
    return null;
  end if;
  perform complete_trip_join(i, person);
  return target;
end;
$$;

create or replace function decide_trip_invitation(p_trip_id uuid, p_invitation_id uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare
  i trip_invitations;
begin
  perform lock_active_trip(p_trip_id);
  select * into i from trip_invitations where trip_id = p_trip_id and id = p_invitation_id for update;
  if not found or not (is_trip_owner(p_trip_id) or (p_action = 'revoke' and i.created_by = auth.uid()))
     or p_action is null or p_action not in ('approve','decline','revoke')
  then raise exception 'You cannot manage this invitation'; end if;
  if i.revoked_at is not null or i.accepted_at is not null or i.declined_at is not null
     or i.expires_at <= clock_timestamp() then raise exception 'Invitation no longer active'; end if;
  if p_action = 'revoke' then
    update trip_invitations set revoked_at = now() where id = i.id;
    return;
  end if;
  if not i.requires_approval or i.requested_by is null or i.requested_by = auth.uid()
    then raise exception 'No pending request'; end if;
  if p_action = 'decline' then
    update trip_invitations set declined_at = now() where id = i.id;
    return;
  end if;
  if not exists (select from trip_memberships where trip_id = p_trip_id and user_id = i.created_by)
    or not exists (select from auth.users where id = i.requested_by
      and (i.invited_email is null or lower(email) = lower(i.invited_email)))
    or exists (select from trip_memberships where trip_id = p_trip_id and user_id = i.requested_by)
  then raise exception 'Request no longer valid'; end if;
  perform complete_trip_join(i, i.requested_by);
end;
$$;

-- Keep financial participants, even when membership ends.
create or replace function end_trip_membership(p_trip_id uuid, person uuid)
returns void language plpgsql set search_path = public as $$
begin
  update trip_invitations set revoked_at = now()
    where trip_id = p_trip_id and created_by = person and expires_at > now()
      and accepted_at is null and revoked_at is null and declined_at is null;
  delete from trip_memberships where trip_id = p_trip_id and user_id = person;
end;
$$;
revoke all on function end_trip_membership(uuid,uuid) from public, anon, authenticated;

create or replace function leave_trip(p_trip_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform lock_active_trip(p_trip_id);
  if not exists (select from trip_memberships where trip_id = p_trip_id and role = 'owner' and user_id <> auth.uid())
    then raise exception 'Promote another owner before leaving this group'; end if;
  update trips set creator_departed = true where id = p_trip_id and created_by = auth.uid();
  perform end_trip_membership(p_trip_id, auth.uid());
end;
$$;

create or replace function remove_trip_member(
  p_trip_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  target_role text;
  owner_count integer;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform lock_active_trip(p_trip_id);
  if not is_trip_owner(p_trip_id) then
    raise exception 'Only owners can remove users';
  end if;

  select role into target_role
  from trip_memberships
  where trip_id = p_trip_id and user_id = p_user_id;

  if target_role is null then
    raise exception 'User is not part of this group';
  end if;

  if p_user_id = current_user_id then
    raise exception 'You cannot remove yourself';
  end if;
  if exists (select from trips where id = p_trip_id and created_by = p_user_id and not creator_departed)
    then raise exception 'The original creator must leave voluntarily'; end if;

  if target_role = 'owner' then
    select count(*) into owner_count
    from trip_memberships
    where trip_id = p_trip_id and role = 'owner';

    if owner_count <= 1 then
      raise exception 'Cannot remove last owner from group';
    end if;
  end if;

  perform end_trip_membership(p_trip_id, p_user_id);
end;
$$;

create or replace function update_trip_member_role(
  p_trip_id uuid,
  p_user_id uuid,
  p_role text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  new_role text;
  target_role text;
  owner_count integer;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform lock_active_trip(p_trip_id);
  if not is_trip_owner(p_trip_id) then
    raise exception 'Only owners can change roles';
  end if;

  if p_role is null or p_role not in ('member','owner') then raise exception 'Invalid trip role'; end if;
  new_role := p_role;

  select role into target_role
  from trip_memberships
  where trip_id = p_trip_id and user_id = p_user_id;

  if target_role is null then
    raise exception 'User is not part of this group';
  end if;

  if target_role = 'owner' and new_role <> 'owner' then
    select count(*) into owner_count
    from trip_memberships
    where trip_id = p_trip_id and role = 'owner';

    if owner_count <= 1 then
      raise exception 'Cannot demote last owner';
    end if;
  end if;

  if p_user_id = current_user_id then
    raise exception 'You cannot change your own role';
  end if;

  if new_role = 'member' and target_role = 'owner' then
    if exists (select from trips where id = p_trip_id and created_by = p_user_id and not creator_departed)
      then raise exception 'The original creator must leave voluntarily'; end if;
    -- A demoted owner's unclaimed links must not bypass approval.
    update trip_invitations set revoked_at = now()
    where trip_id = p_trip_id and created_by = p_user_id and not requires_approval
      and accepted_at is null and revoked_at is null and expires_at > now();
  end if;
  update trip_memberships
  set role = new_role
  where trip_id = p_trip_id and user_id = p_user_id;
end;
$$;

-- Legacy cleanup: earlier versions had no p_is_settlement parameter. Because adding a
-- parameter creates an overload (not a replacement), drop the old signature first.
drop function if exists public.save_expense_with_splits(uuid, text, numeric, uuid, text, date, jsonb, uuid);

drop function if exists public.save_expense_with_splits(uuid, text, numeric, uuid, text, date, jsonb, uuid, boolean);

create or replace function save_expense_with_splits(
  p_trip_id uuid,
  p_description text,
  p_amount numeric,
  p_paid_by uuid,
  p_split_type text,
  p_expense_date date,
  p_splits jsonb,
  p_expense_id uuid default null,
  p_is_settlement boolean default false,
  p_request_id uuid default null,
  p_expected_version bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $func$
declare
  current_user_id uuid;
  v_expense_id uuid;
  original expenses;
  current_version bigint;
  split_sum numeric(12,2);
  split_row jsonb;
  split_member_id uuid;
  split_share numeric(12,2);
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  current_version := lock_active_trip(p_trip_id);

  if p_expense_id is null and p_request_id is not null then
    select id into v_expense_id from expenses
    where trip_id = p_trip_id and created_by = current_user_id and request_id = p_request_id;
    if found then return v_expense_id; end if;
  end if;

  if p_expense_id is null and p_is_settlement and current_version is distinct from p_expected_version then
    raise exception 'Balances changed. Reopen the group before recording a settlement.';
  end if;

  if coalesce(trim(p_description), '') = '' then
    raise exception 'Description is required';
  end if;

  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount::text = 'NaN' then
    raise exception 'Amount must be positive';
  end if;

  if p_split_type not in ('equal', 'manual') then
    raise exception 'Invalid split type';
  end if;

  if p_splits is null or jsonb_typeof(p_splits) <> 'array' or jsonb_array_length(p_splits) = 0 then
    raise exception 'At least one split is required';
  end if;

  if p_expense_id is not null then
    select * into original
    from expenses
    where id = p_expense_id and trip_id = p_trip_id;

    if not found then
      raise exception 'Expense not found';
    end if;

    if original.created_by is distinct from current_user_id and not is_trip_owner(p_trip_id) then
      raise exception 'Only creator or owner can edit this expense';
    end if;

    if original.is_settlement is distinct from coalesce(p_is_settlement, false)
       or (original.is_settlement and original.paid_by <> p_paid_by) then
      raise exception 'Entry type and settlement parties are fixed';
    end if;
  end if;

  if not exists (
    select 1 from members m
    where m.id = p_paid_by and m.trip_id = p_trip_id
      and (p_is_settlement or original.paid_by = m.id or (m.user_id is null or exists (select from trip_memberships tm
        where tm.trip_id = m.trip_id and tm.user_id = m.user_id)))
  ) then
    raise exception 'Payer must be a member in this trip';
  end if;

  split_sum := 0;
  for split_row in select value from jsonb_array_elements(p_splits) loop
    split_member_id := (split_row->>'member_id')::uuid;
    if (split_row->>'share_amount') is null or (split_row->>'share_amount')::numeric <> round((split_row->>'share_amount')::numeric, 2) then
      raise exception 'Each share must be an amount in whole paise';
    end if;
    split_share := (split_row->>'share_amount')::numeric;

    if split_share < 0 then
      raise exception 'Split amount cannot be negative';
    end if;

    if not exists (
      select 1 from members m
      where m.id = split_member_id and m.trip_id = p_trip_id
        and (case when p_is_settlement then p_expense_id is null else (m.user_id is null or exists (select from trip_memberships tm
        where tm.trip_id = m.trip_id and tm.user_id = m.user_id)) end
          or exists (select from expense_splits es where es.expense_id = original.id and es.member_id = m.id))
    ) then
      raise exception 'Split member is not part of this trip';
    end if;

    split_sum := split_sum + split_share;
  end loop;

  if split_sum <> p_amount then
    raise exception 'Split total must match expense amount';
  end if;

  if p_is_settlement then
    if p_split_type <> 'manual' or jsonb_array_length(p_splits) <> 1 or split_member_id = p_paid_by then
      raise exception 'A settlement requires one distinct recipient';
    end if;
    if (p_expense_id is null or p_amount > original.amount) and exists (
      select 1 from (values (p_paid_by), (split_member_id)) as parties(member_id)
      cross join lateral (
        select coalesce((select sum(e.amount) from expenses e
                         where e.trip_id = p_trip_id and e.paid_by = parties.member_id), 0)
             - coalesce((select sum(s.share_amount) from expense_splits s
                         join expenses e on e.id = s.expense_id
                         where e.trip_id = p_trip_id and s.member_id = parties.member_id), 0) as net
      ) balance
      where (parties.member_id = p_paid_by and balance.net > coalesce(original.amount, 0) - p_amount)
         or (parties.member_id = split_member_id and balance.net < p_amount - coalesce(original.amount, 0))
    ) then
      raise exception 'Payment exceeds the current outstanding balance';
    end if;
  end if;

  if p_expense_id is null then
    insert into expenses (
      trip_id, description, amount, paid_by, split_type,
      expense_date, is_settlement, created_by, updated_by, updated_at, request_id
    )
    values (
      p_trip_id, trim(p_description), round(p_amount, 2),
      p_paid_by, p_split_type, p_expense_date,
      coalesce(p_is_settlement, false), current_user_id, current_user_id, now(), p_request_id
    )
    returning id into v_expense_id;
  else
    update expenses
    set description = trim(p_description),
        amount = round(p_amount, 2),
        paid_by = p_paid_by,
        split_type = p_split_type,
        expense_date = p_expense_date,
        is_settlement = coalesce(p_is_settlement, is_settlement),
        updated_by = current_user_id,
        updated_at = now()
    where id = p_expense_id;

    v_expense_id := p_expense_id;

    delete from expense_splits
    where expense_id = v_expense_id;
  end if;

  insert into expense_splits (expense_id, member_id, share_amount)
  select
    v_expense_id,
    (value->>'member_id')::uuid,
    round(coalesce((value->>'share_amount')::numeric, 0), 2)
  from jsonb_array_elements(p_splits);

  update trips set ledger_version = ledger_version + 1 where id = p_trip_id;
  return v_expense_id;
end;
$func$;

create or replace function delete_expense_with_permission(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid;
  expense_trip_id uuid;
  expense_creator uuid;
begin
  current_user_id := auth.uid();

  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  select trip_id, created_by
  into expense_trip_id, expense_creator
  from expenses
  where id = p_expense_id;

  if expense_trip_id is null then
    raise exception 'Expense not found';
  end if;

  perform lock_active_trip(expense_trip_id);

  if expense_creator is distinct from current_user_id and not is_trip_owner(expense_trip_id) then
    raise exception 'Only creator or owner can delete this expense';
  end if;

  delete from expenses where id = p_expense_id;
  update trips set ledger_version = ledger_version + 1 where id = expense_trip_id;
end;
$$;

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

alter table trips enable row level security;
alter table members enable row level security;
alter table expenses enable row level security;
alter table expense_splits enable row level security;
alter table trip_memberships enable row level security;
alter table trip_invitations enable row level security;
alter table user_profiles enable row level security;

-- Drop old policies
drop policy if exists "public read trips" on trips;
drop policy if exists "public insert trips" on trips;
drop policy if exists "public read members" on members;
drop policy if exists "public insert members" on members;
drop policy if exists "public read expenses" on expenses;
drop policy if exists "public insert expenses" on expenses;
drop policy if exists "public read splits" on expense_splits;
drop policy if exists "public insert splits" on expense_splits;
drop policy if exists "trip members can read trips" on trips;
drop policy if exists "authenticated cannot direct insert trips" on trips;
drop policy if exists "trip members can read members" on members;
drop policy if exists "trip members can add members" on members;
drop policy if exists "trip admin can delete members" on members;
drop policy if exists "members can update own name" on members;
drop policy if exists "trip members can read expenses" on expenses;
drop policy if exists "trip members can add expenses" on expenses;
drop policy if exists "creator or admin can edit expenses" on expenses;
drop policy if exists "creator or admin can delete expenses" on expenses;
drop policy if exists "trip members can read splits" on expense_splits;
drop policy if exists "trip members can add splits" on expense_splits;
drop policy if exists "creator or admin can edit splits" on expense_splits;
drop policy if exists "creator or admin can delete splits" on expense_splits;
drop policy if exists "trip members can read memberships" on trip_memberships;
drop policy if exists "trip admin can insert memberships" on trip_memberships;
drop policy if exists "trip owner can update memberships" on trip_memberships;
drop policy if exists "trip admin can delete memberships" on trip_memberships;
drop policy if exists "trip members can read invitations" on trip_invitations;
drop policy if exists "trip admin can read invitations" on trip_invitations;
drop policy if exists "trip admin can create invitations" on trip_invitations;
drop policy if exists "trip admin can update invitations" on trip_invitations;
drop policy if exists "users can read own profile" on user_profiles;
drop policy if exists "users can read own and group profiles" on user_profiles;
drop policy if exists "users can insert own profile" on user_profiles;
drop policy if exists "users can update own profile" on user_profiles;

-- trips
create policy "trip members can read trips" on trips
  for select to authenticated
  using (is_trip_member(id));

create policy "authenticated cannot direct insert trips" on trips
  for insert to authenticated
  with check (false);

-- members
create policy "trip members can read members" on members
  for select to authenticated
  using (is_trip_member(trip_id));

create policy "trip members can add members" on members
  for insert to authenticated
  with check (is_trip_owner(trip_id) and user_id is null);



-- expenses
create policy "trip members can read expenses" on expenses
  for select to authenticated
  using (is_trip_member(trip_id));

-- expense_splits
create policy "trip members can read splits" on expense_splits
  for select to authenticated
  using (
    exists (
      select 1 from expenses e
      where e.id = expense_splits.expense_id
        and is_trip_member(e.trip_id)
    )
  );

-- trip_memberships
create policy "trip members can read memberships" on trip_memberships
  for select to authenticated
  using (is_trip_member(trip_id));

-- trip_invitations
-- Owners see all open links. Members see only their own. A claimed
-- link disappears immediately and the request list exposes no token.
drop policy if exists "read available invitations" on trip_invitations;
create policy "read available invitations" on trip_invitations
  for select to authenticated
  using (is_trip_member(trip_id) and (is_trip_owner(trip_id) or created_by = auth.uid())
    and requested_by is null and revoked_at is null and accepted_at is null
    and declined_at is null and expires_at > now() and role = 'member'
    and exists (select from trips t where t.id = trip_id and t.archived_at is null));

drop function if exists trip_invitation_history(uuid);
create function trip_invitation_history(p_trip_id uuid)
returns table(id uuid, role text, expires_at timestamptz, accepted_at timestamptz,
              revoked_at timestamptz, declined_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, i.role, i.expires_at, i.accepted_at, i.revoked_at, i.declined_at
  from trip_invitations i
  where i.trip_id = p_trip_id and is_trip_member(p_trip_id)
    and (is_trip_owner(p_trip_id) or i.created_by = auth.uid())
    and (i.revoked_at is not null or i.declined_at is not null or i.accepted_at is not null or i.expires_at <= now())
  order by coalesce(i.revoked_at, i.declined_at, i.accepted_at, i.expires_at) desc, i.id
  limit 5;
$$;

create or replace function pending_trip_requests(p_trip_id uuid)
returns table(id uuid, requester text, inviter text, requested_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, preferred_display_name(i.requested_by), m.name, i.requested_at, i.expires_at
  from trip_invitations i join trips t on t.id = i.trip_id
  left join members m on m.trip_id = i.trip_id and m.user_id = i.created_by
  where i.trip_id = p_trip_id and t.archived_at is null and is_trip_member(p_trip_id)
    and (is_trip_owner(p_trip_id) or i.created_by = auth.uid())
    and i.requested_by is not null and i.accepted_at is null and i.declined_at is null
    and i.revoked_at is null and i.expires_at > now()
  order by i.requested_at;
$$;

-- Requesters can check progress without access to any trip data.
create or replace function my_join_requests()
returns table(requested_at timestamptz, expires_at timestamptz, status text)
language sql stable security definer set search_path = public as $$
  select i.requested_at, i.expires_at,
    case when i.declined_at is not null then 'Declined' when i.revoked_at is not null then 'Revoked'
         when i.expires_at <= now() then 'Expired' else 'Waiting for owner approval' end
  from trip_invitations i
  where i.requested_by = auth.uid() and i.accepted_at is null and not is_trip_member(i.trip_id)
    and i.expires_at > now() - interval '7 days'
  order by i.requested_at desc;
$$;

-- user_profiles
drop function if exists is_trip_unowned(uuid);
drop function if exists can_view_user_profile(uuid);
create policy "users can read own profile" on user_profiles
  for select to authenticated
  using (user_id = auth.uid());

create policy "users can insert own profile" on user_profiles
  for insert to authenticated
  with check (user_id = auth.uid());

create policy "users can update own profile" on user_profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create or replace function trip_home_summaries() returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(summary) order by created_at, id), '[]')
  from (
    select t.*, tm.role as "accessRole",
      case when tm.role = 'owner' and t.archived_at is null
        then (select count(*) from pending_trip_requests(t.id)) else 0 end as "pendingCount",
      (select count(*) from members m where m.trip_id = t.id and (m.user_id is null or exists (select from trip_memberships tm
        where tm.trip_id = m.trip_id and tm.user_id = m.user_id))) as "memberCount",
      totals.n as "expenseCount", totals.amount as "totalSpent"
    from trips t left join trip_memberships tm on tm.trip_id = t.id and tm.user_id = auth.uid()
    cross join lateral (select count(*) as n, coalesce(sum(e.amount), 0) as amount
      from expenses e where e.trip_id = t.id and not e.is_settlement) totals
  ) summary;
$$;

-- One MVCC snapshot for amounts, shares, members and the settlement version.
create or replace function trip_ledger(p_trip_id uuid) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object('trip', to_jsonb(t),
    'members', (select coalesce(jsonb_agg(to_jsonb(m) || jsonb_build_object('active', (m.user_id is null or exists (select from trip_memberships tm
        where tm.trip_id = m.trip_id and tm.user_id = m.user_id))) order by m.created_at, m.id), '[]') from members m where m.trip_id = t.id),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(tm) || jsonb_build_object('display_name', m.name) order by tm.created_at, tm.id), '[]')
      from trip_memberships tm left join members m on m.trip_id = tm.trip_id and m.user_id = tm.user_id where tm.trip_id = t.id),
    'expenses', (select coalesce(jsonb_agg((to_jsonb(e) - 'request_id') || jsonb_build_object('splits',
      (select coalesce(jsonb_agg(jsonb_build_object('member_id', s.member_id, 'share_amount', s.share_amount) order by s.created_at, s.id), '[]')
       from expense_splits s where s.expense_id = e.id)) order by e.expense_date desc, e.created_at desc, e.id), '[]')
      from expenses e where e.trip_id = t.id)) from trips t where t.id = p_trip_id;
$$;

drop function if exists is_trip_admin(uuid);

-- Explicit API grants work on projects with either legacy or restricted default privileges.
revoke all on trips, members, expenses, expense_splits, trip_memberships, trip_invitations, user_profiles from public, anon, authenticated;
grant select on trips, members, expenses, expense_splits, trip_memberships, trip_invitations, user_profiles to authenticated;
revoke update (name) on members from public, anon, authenticated;
grant insert (trip_id, name) on members to authenticated;

do $$
declare
  app_function regprocedure;
begin
  for app_function in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(array[
      'sync_user_profile', 'preferred_display_name', 'trip_home_summaries', 'trip_ledger', 'is_trip_member',
      'leave_trip', 'pending_trip_requests', 'my_join_requests', 'decide_trip_invitation', 'is_trip_owner', 'ensure_trip_member_record',
      'update_my_display_name', 'create_trip_with_owner', 'set_trip_archived',
      'create_trip_invitation', 'trip_invitation_history', 'accept_trip_invitation', 'remove_trip_member', 'update_trip_member_role',
      'save_expense_with_splits', 'delete_expense_with_permission'])
  loop
    execute format('revoke all on function %s from public, anon, authenticated', app_function);
    if app_function::oid not in ('preferred_display_name(uuid)'::regprocedure, 'sync_user_profile()'::regprocedure) then
      execute format('grant execute on function %s to authenticated', app_function);
    end if;
  end loop;
end $$;
notify pgrst, 'reload schema';
