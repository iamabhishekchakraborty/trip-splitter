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
  invitation text;
  admin_link text;
  old_link text;
  target uuid;
  save_sql text;
begin
  insert into trips(id,name) values(g,'Access ' || g);
  insert into trip_memberships(trip_id,user_id,role) values
    (g,o,'owner'),(g,co,'owner'),(g,a,'admin'),(g,peer,'admin'),(g,m,'member');
  insert into members(trip_id,user_id,name) values(g,o,'Original');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',o::text,true);
  select token into admin_link from create_trip_invitation(g,null,'admin');
  if not exists(select from trip_invitations where token=admin_link) then raise exception 'Owner cannot read admin link'; end if;
  perform set_config('request.jwt.claim.sub',co::text,true);
  select token into old_link from create_trip_invitation(g,null,'admin');
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,o),'You cannot remove yourself');
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,o),'You cannot change your own role');
  perform set_config('request.jwt.claim.sub',a::text,true);
  foreach target in array array[o,co,peer] loop
    perform pg_temp.expect_denied(format('select remove_trip_member(%L,%L)',g,target),'Admins can only remove ordinary members');
  end loop;
  perform pg_temp.expect_denied(format('select create_trip_invitation(%L,null,''admin'')',g),'Only owners can invite admins');
  if exists(select from trip_invitations where token=admin_link) then raise exception 'Admin can copy owner-only link'; end if;
  perform pg_temp.expect_denied(format('select set_trip_archived(%L,true)',g),'Only owners can archive or restore this group');
  select token into invitation from create_trip_invitation(g);
  perform remove_trip_member(g,m);
  insert into members(trip_id,name) values(g,'Guest') returning id into guest;
  save_sql := format('select save_expense_with_splits(%L,''Lunch'',10,%L,''equal'',current_date,%L::jsonb',
    g,guest,jsonb_build_array(jsonb_build_object('member_id',guest,'share_amount',10)));
  execute save_sql || ')' into payment;
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform remove_trip_member(g,co);
  perform remove_trip_member(g,peer);
  if exists(select from trip_invitations where token=old_link) then raise exception 'Stale admin link visible'; end if;
  perform set_config('request.jwt.claim.sub',m::text,true);
  perform pg_temp.expect_denied(format('select accept_trip_invitation(%L)',old_link),'Ask an owner for a new admin invitation');
  perform set_config('request.jwt.claim.sub',o::text,true);
  perform pg_temp.expect_denied(format('select update_trip_member_role(%L,%L,''member'')',g,o),'Cannot demote last owner');
  perform set_trip_archived(g,true);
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
