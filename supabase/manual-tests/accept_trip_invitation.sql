\set ON_ERROR_STOP on

-- Manual psql harness; keep outside supabase/tests, which Supabase CLI runs as pgTAP.
do $$
begin
  if current_database() <> 'postgres'
     or exists (
       select 1
       from pg_stat_ssl
       where pid = pg_backend_pid()
         and ssl
     ) then
    raise exception 'Invitation tests require the local, non-TLS Supabase database named postgres';
  end if;
end;
$$;

begin;

\echo 'Testing accept_trip_invitation from schema.sql'
\ir ../schema.sql

create function pg_temp.expect_invitation_error(
  p_token text,
  p_user_id uuid,
  p_expected_message text
)
returns void
language plpgsql
as $$
declare
  actual_message text;
begin
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);

  begin
    perform public.accept_trip_invitation(p_token);
  exception
    when others then
      get stacked diagnostics actual_message = message_text;
      if actual_message <> p_expected_message then
        raise exception 'Expected error "%", got "%"', p_expected_message, actual_message;
      end if;
      return;
  end;

  raise exception 'Expected error "%", but invitation was accepted', p_expected_message;
end;
$$;

create function pg_temp.assert_invitation_unused(
  p_token text,
  p_trip_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
as $$
begin
  if exists (
    select 1
    from public.trip_invitations
    where token = p_token
      and (accepted_at is not null or accepted_by is not null)
  ) then
    raise exception 'Rejected invitation "%" was marked as used', p_token;
  end if;

  if exists (
    select 1
    from public.trip_memberships
    where trip_id = p_trip_id
      and user_id = p_user_id
  ) then
    raise exception 'Rejected invitation "%" created a membership', p_token;
  end if;

  if exists (
    select 1
    from public.members
    where trip_id = p_trip_id
      and user_id = p_user_id
  ) then
    raise exception 'Rejected invitation "%" created a member record', p_token;
  end if;
end;
$$;

create function pg_temp.run_accept_invitation_tests(p_implementation text)
returns void
language plpgsql
as $$
declare
  inviter uuid := gen_random_uuid();
  success_user uuid := gen_random_uuid();
  wrong_email_user uuid := gen_random_uuid();
  existing_member_user uuid := gen_random_uuid();
  expired_user uuid := gen_random_uuid();
  revoked_user uuid := gen_random_uuid();
  success_trip uuid;
  wrong_email_trip uuid;
  existing_member_trip uuid;
  expired_trip uuid;
  revoked_trip uuid;
  success_token text := p_implementation || '-success-' || gen_random_uuid()::text;
  wrong_email_token text := p_implementation || '-wrong-email-' || gen_random_uuid()::text;
  existing_member_token text := p_implementation || '-existing-member-' || gen_random_uuid()::text;
  expired_token text := p_implementation || '-expired-' || gen_random_uuid()::text;
  revoked_token text := p_implementation || '-revoked-' || gen_random_uuid()::text;
  returned_trip uuid;
  v_accepted_at timestamptz;
  membership_count integer;
begin
  insert into auth.users (
    id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data
  )
  values
    (success_user, 'authenticated', 'authenticated',
      success_user::text || '@example.test', '', now(), '{}'::jsonb, '{"name":"Success"}'::jsonb),
    (wrong_email_user, 'authenticated', 'authenticated',
      wrong_email_user::text || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb),
    (existing_member_user, 'authenticated', 'authenticated',
      existing_member_user::text || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb),
    (expired_user, 'authenticated', 'authenticated',
      expired_user::text || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb),
    (revoked_user, 'authenticated', 'authenticated',
      revoked_user::text || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb);

  insert into public.trips (name)
  values ('invitation-test-' || p_implementation || '-' || gen_random_uuid()::text)
  returning id into success_trip;
  insert into public.trips (name)
  values ('invitation-test-' || p_implementation || '-' || gen_random_uuid()::text)
  returning id into wrong_email_trip;
  insert into public.trips (name)
  values ('invitation-test-' || p_implementation || '-' || gen_random_uuid()::text)
  returning id into existing_member_trip;
  insert into public.trips (name)
  values ('invitation-test-' || p_implementation || '-' || gen_random_uuid()::text)
  returning id into expired_trip;
  insert into public.trips (name)
  values ('invitation-test-' || p_implementation || '-' || gen_random_uuid()::text)
  returning id into revoked_trip;

  insert into public.trip_invitations (trip_id, token, invited_email, role, created_by)
  values (success_trip, success_token, success_user::text || '@example.test', 'admin', inviter);
  insert into public.trip_invitations (trip_id, token, invited_email, role, created_by)
  values (wrong_email_trip, wrong_email_token, 'someone-else@example.test', 'member', success_user);
  insert into public.trip_invitations (trip_id, token, invited_email, role, created_by)
  values (existing_member_trip, existing_member_token, existing_member_user::text || '@example.test', 'admin', inviter);
  insert into public.trip_invitations (trip_id, token, invited_email, role, created_by, expires_at)
  values (expired_trip, expired_token, expired_user::text || '@example.test', 'member', success_user, now() - interval '1 minute');
  insert into public.trip_invitations (trip_id, token, invited_email, role, created_by, revoked_at)
  values (revoked_trip, revoked_token, revoked_user::text || '@example.test', 'member', success_user, now());

  insert into public.trip_memberships (trip_id, user_id, role)
  values (existing_member_trip, existing_member_user, 'member');

  insert into public.trip_memberships (trip_id, user_id, role)
  select id, inviter, 'owner' from unnest(array[
    success_trip, wrong_email_trip, existing_member_trip, expired_trip, revoked_trip
  ]) as fixture(id);

  perform set_config('request.jwt.claim.sub', success_user::text, true);
  returned_trip := public.accept_trip_invitation(success_token);
  if returned_trip is distinct from success_trip then
    raise exception 'Successful acceptance returned trip %, expected %', returned_trip, success_trip;
  end if;

  select accepted_at into v_accepted_at
  from public.trip_invitations
  where token = success_token;
  if v_accepted_at is null
     or not exists (
       select 1
       from public.trip_invitations
       where token = success_token
         and accepted_by = success_user
     ) then
    raise exception 'Successful acceptance did not record the accepted invitation';
  end if;
  if not exists (
    select 1
    from public.trip_memberships
    where trip_id = success_trip
      and user_id = success_user
      and role = 'admin'
  ) or not exists (
    select 1
    from public.members
    where trip_id = success_trip
      and user_id = success_user
  ) then
    raise exception 'Successful acceptance did not create the expected membership and member record';
  end if;

  perform pg_temp.expect_invitation_error(success_token, success_user, 'Invitation already used');
  if not exists (
    select 1
    from public.trip_invitations
    where token = success_token
      and accepted_at = v_accepted_at
      and accepted_by = success_user
  ) then
    raise exception 'Reusing an accepted invitation changed its accepted state';
  end if;
  select count(*) into membership_count
  from public.trip_memberships
  where trip_id = success_trip and user_id = success_user;
  if membership_count <> 1 then
    raise exception 'Reusing an accepted invitation changed the membership count';
  end if;

  perform pg_temp.expect_invitation_error(wrong_email_token, wrong_email_user, 'Invitation is tied to a different email');
  perform pg_temp.assert_invitation_unused(wrong_email_token, wrong_email_trip, wrong_email_user);

  perform pg_temp.expect_invitation_error(existing_member_token, existing_member_user, 'You are already a member of this group');
  if not exists (
    select 1
    from public.trip_memberships
    where trip_id = existing_member_trip
      and user_id = existing_member_user
      and role = 'member'
  ) then
    raise exception 'Rejecting an existing member changed their role';
  end if;
  select count(*) into membership_count
  from public.trip_memberships
  where trip_id = existing_member_trip and user_id = existing_member_user;
  if membership_count <> 1 then
    raise exception 'Rejecting an existing member changed the membership count';
  end if;
  if exists (
    select 1
    from public.trip_invitations
    where token = existing_member_token
      and (accepted_at is not null or accepted_by is not null)
  ) then
    raise exception 'Rejecting an existing member marked the invitation as used';
  end if;

  perform pg_temp.expect_invitation_error(expired_token, expired_user, 'Invitation expired');
  perform pg_temp.assert_invitation_unused(expired_token, expired_trip, expired_user);

  perform pg_temp.expect_invitation_error(revoked_token, revoked_user, 'Invitation revoked');
  perform pg_temp.assert_invitation_unused(revoked_token, revoked_trip, revoked_user);

  raise notice 'All accept_trip_invitation tests passed for %', p_implementation;
end;
$$;

do $$
begin
  perform pg_temp.run_accept_invitation_tests('schema');
end;
$$;

\echo 'Testing accept_trip_invitation from live_db_patch_invitations.sql'
\ir ../live_db_patch_invitations.sql

do $$
begin
  perform pg_temp.run_accept_invitation_tests('patch');
end;
$$;

rollback;
