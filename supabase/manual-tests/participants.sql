-- Lifecycle and stale-client regression checks. Use disposable local fixtures only.
begin;
do $$
declare
  g uuid := gen_random_uuid();
  o uuid := gen_random_uuid();
  u uuid := gen_random_uuid();
  former uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  historic uuid;
  current_entry uuid;
  payment uuid;
  version bigint;
  guest_share jsonb := jsonb_build_array(jsonb_build_object('member_id',guest,'share_amount',10));
  former_share jsonb := jsonb_build_array(jsonb_build_object('member_id',former,'share_amount',10));
  target uuid;
begin
  insert into trips(id,name) values(g,'Lifecycle ' || g);
  insert into trip_memberships(trip_id,user_id,role) values(g,o,'owner'),(g,u,'member');
  insert into members(id,trip_id,user_id,name) values(guest,g,null,'Sam'),(former,g,u,'Before');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',o::text,true);
  assert not has_function_privilege('authenticated','sync_participant_name(uuid,uuid,text)','EXECUTE');
  perform update_my_display_name('Sam');
  assert (select name from members where trip_id=g and user_id=o) = 'Sam (2)';
  perform set_trip_archived(g,true);
  perform update_my_display_name('New name');
  assert (select name from members where trip_id=g and user_id=o) = 'Sam (2)';
  perform set_trip_archived(g,false);
  assert (select name from members where trip_id=g and user_id=o) = 'New name';
  assert (select name from members where id=guest) = 'Sam';

  historic := save_expense_with_splits(g,'Lunch',10,former,'manual',current_date,guest_share);
  perform remove_trip_member(g,u);
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform update_my_display_name('After');
  perform set_config('request.jwt.claim.sub',o::text,true);
  assert (select name from members where id=former) = 'Before';
  assert (trip_home_summaries()->0->>'memberCount')::int = 2;
  assert (trip_ledger(g)->'members') @> jsonb_build_array(jsonb_build_object('id',former,'active',false));
  perform save_expense_with_splits(g,'Lunch corrected',10,former,'manual',current_date,guest_share,historic);
  current_entry := save_expense_with_splits(g,'Guest',10,guest,'manual',current_date,guest_share);

  foreach target in array array[null::uuid,current_entry] loop
    begin
      perform save_expense_with_splits(g,'Invalid',10,former,'manual',current_date,guest_share,target);
      raise exception 'Accepted former payer';
    exception when raise_exception then
      if sqlerrm <> 'Payer must be a member in this trip' then raise; end if;
    end;
    begin
      perform save_expense_with_splits(g,'Invalid',10,guest,'manual',current_date,former_share,target);
      raise exception 'Accepted former split';
    exception when raise_exception then
      if sqlerrm <> 'Split member is not part of this trip' then raise; end if;
    end;
  end loop;

  select ledger_version into version from trips where id=g;
  payment := save_expense_with_splits(g,'Transfer',10,guest,'manual',current_date,former_share,null,true,null,version);
  perform save_expense_with_splits(g,'Correct date',10,guest,'manual',current_date-1,former_share,payment,true);
  begin
    perform save_expense_with_splits(g,'Invalid',10,guest,'manual',current_date,former_share,payment,false);
    raise exception 'Converted settlement to expense';
  exception when raise_exception then
    if sqlerrm <> 'Entry type and settlement parties are fixed' then raise; end if;
  end;
  begin
    perform save_expense_with_splits(g,'Invalid',11,guest,'manual',current_date,
      jsonb_build_array(jsonb_build_object('member_id',former,'share_amount',11)),payment,true);
    raise exception 'Increased a settled payment';
  exception when raise_exception then
    if sqlerrm <> 'Payment exceeds the current outstanding balance' then raise; end if;
  end;
  assert (select count(*) from expenses where trip_id=g) = 3;
end;
$$;
rollback;
