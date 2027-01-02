-- The harness uses local fixtures only. All mutations roll back together.
begin;
create function pg_temp.expect_denied(command text, expected text default 'Archived groups are read-only')
returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when raise_exception then
    if sqlerrm = expected then return; end if;
    raise;
  end;
  raise exception 'Unexpected permission for %', command;
end;
$$;

do $$
declare
  g uuid := gen_random_uuid();
  o uuid := gen_random_uuid();
  co uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  peer uuid := gen_random_uuid();
  m uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  payment uuid;
  expired_request uuid;
  invitation text;
  owner_link text;
  old_link text;
  target uuid;
  save_sql text;
begin
  insert into trips(id,name,created_by) values(g,'Access ' || g,o);
  insert into trip_memberships(trip_id,user_id,role) values
    (g,o,'owner'),(g,co,'owner'),(g,a,'member'),(g,peer,'member'),(g,m,'member');
  insert into members(trip_id,user_id,name) values(g,o,'Original');
  insert into trip_invitations(trip_id,token,created_by,requires_approval,requested_by,requested_at,expires_at)
    values(g,gen_random_uuid()::text,a,true,gen_random_uuid(),now()-interval '2 days',now()-interval '1 day')
    returning id into expired_request;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',o::text,true);
  assert not exists(select from pending_trip_requests(g)), 'Expired request visible';
  perform pg_temp.expect_denied(format('select decide_trip_invitation(%L,%L,''approve'')',g,expired_request),'Invitation no longer active');
  perform pg_temp.expect_denied(format('select create_trip_invitation(%L,null,''admin'')',g),'Invitations are for members only');
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''admin'')',g,a),'Invalid trip role');
  select token into owner_link from create_trip_invitation(g);
  perform set_config('request.jwt.claim.sub',co::text,true);
  perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,o),'The original creator must leave voluntarily');
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,o),'The original creator must leave voluntarily');
  select token into old_link from create_trip_invitation(g,null,'member');
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,o),'You cannot remove yourself');
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,o),'You cannot change your own role');
  perform set_config('request.jwt.claim.sub',a::text,true);
  foreach target in array array[o,co,peer] loop
    perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,target),'Only owners can remove users');
  end loop;
  if exists(select from trip_invitations where token=owner_link) then raise exception 'Private link visible'; end if;
  perform pg_temp.expect_denied(format('select set_trip_archived(%L,true)',g),'Only owners can archive or restore this group');
  perform set_config('request.jwt.claim.sub',o::text,true);
  select token into invitation from create_trip_invitation(g);
  perform remove_trip_member(g,m);
  insert into members(trip_id,name) values(g,'Guest') returning id into guest;
  save_sql := format('select save_expense_with_splits(%L,''Lunch'',10,%L,''equal'',current_date,%L::jsonb',
    g,guest,jsonb_build_array(jsonb_build_object('member_id',guest,'share_amount',10)));
  execute save_sql || ')' into payment;
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform remove_trip_member(g,co);
  perform remove_trip_member(g,peer);
  if exists(select from trip_invitations where token=old_link) then raise exception 'Stale owner link visible'; end if;
  perform set_config('request.jwt.claim.sub',m::text,true);
  perform pg_temp.expect_denied(format('select accept_trip_invitation(%L)',old_link),'Invitation revoked');
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,o),'Cannot demote last owner');
  perform pg_temp.expect_denied(format('select leave_trip(%L)',g),'Promote another owner before leaving this group');
  perform set_trip_archived(g,true);
  perform pg_temp.expect_denied(format('select decide_trip_invitation(%L,%L,''revoke'')',g,expired_request));
  perform pg_temp.expect_denied(format('select leave_trip(%L)',g));
  if trip_ledger(g) is null or exists(select from trip_invitations where trip_id=g) then
    raise exception 'Archived ledger or invite visibility incorrect';
  end if;
  perform pg_temp.expect_denied(save_sql || ')');
  perform pg_temp.expect_denied(save_sql || format(',%L)',payment));
  perform pg_temp.expect_denied(save_sql || ',null,true)');
  perform pg_temp.expect_denied(format('select delete_expense_with_permission(%L)',payment));
  perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,a));
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,a));
  perform pg_temp.expect_denied(format('select create_trip_invitation(%L)',g));
  perform pg_temp.expect_denied(format('select ensure_trip_member_record(%L)',g));
  perform pg_temp.expect_denied(format('insert into members(trip_id,name) values(%L,''Added'')',g));
  assert not has_column_privilege('authenticated','members','name','UPDATE'), 'Direct participant rename permitted';
  perform set_config('request.jwt.claim.sub',a::text,true);
  perform pg_temp.expect_denied(format('select set_trip_archived(%L,false)',g),'Only owners can archive or restore this group');
  perform set_config('request.jwt.claim.sub',m::text,true);
  perform pg_temp.expect_denied(format('select accept_trip_invitation(%L)',invitation));
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform set_trip_archived(g,false);
  perform set_config('request.jwt.claim.sub',m::text,true);
  perform accept_trip_invitation(invitation);
  if not is_trip_member(g) then raise exception 'Restore failed'; end if;
end;
$$;
rollback;
