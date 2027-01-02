-- Run through npm run test:db on the disposable local stack.
begin;

do $$
declare
  trip_id uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  writer uuid := gen_random_uuid();
  co_owner_id uuid := gen_random_uuid();
  guests uuid[];
  legacy uuid;
  expense uuid;
  retry uuid := gen_random_uuid();
  version bigint;
  snapshot jsonb;
  actor record;
  target_id uuid;
  allowed boolean;
  historical boolean;
begin
  insert into trips(id,name) values(trip_id,'Ledger regression ' || trip_id);
  insert into trip_memberships(trip_id,user_id,role) values
    (trip_id,owner_id,'owner'), (trip_id,writer,'member'), (trip_id,co_owner_id,'owner');
  with inserted as (
    insert into members(trip_id,name) select trip_id,'Guest ' || n from generate_series(1,5) n returning id
  ) select array_agg(id) into guests from inserted;

  -- Each case gets a separate expense so successful deletes cannot mask later failures.
  for actor in select * from (values
    (owner_id, 'owner'), (co_owner_id, 'owner'), (writer, 'creator'),
    (gen_random_uuid(), 'member'), (gen_random_uuid(), 'outsider')
  ) as cases(user_id, kind) loop
    if actor.kind = 'member' then
      insert into trip_memberships(trip_id,user_id,role) values(trip_id,actor.user_id,'member');
    end if;
    foreach historical in array array[false,true] loop
      insert into expenses(trip_id,paid_by,description,amount,split_type,created_by)
        values(trip_id,guests[1],'Permission case',5,'manual',case when historical then null else writer end)
        returning id into target_id;
      insert into expense_splits(expense_id,member_id,share_amount) values(target_id,guests[1],5);
      allowed := actor.kind = 'owner' or (actor.kind = 'creator' and not historical);
      set local role authenticated;
      perform set_config('request.jwt.claim.sub',actor.user_id::text,true);
      begin
        perform save_expense_with_splits(trip_id,'Edited',5,guests[1],'manual',current_date,
          jsonb_build_array(jsonb_build_object('member_id',guests[1],'share_amount',5)),target_id);
        if not allowed then raise exception 'Unexpected edit by %',actor.kind; end if;
      exception when raise_exception then
        if allowed or sqlerrm <> (case when actor.kind='outsider' then 'You are not part of this trip'
          else 'Only creator or owner can edit this expense' end) then raise; end if;
      end;
      begin
        perform delete_expense_with_permission(target_id);
        if not allowed then raise exception 'Unexpected deletion by %',actor.kind; end if;
      exception when raise_exception then
        if allowed or sqlerrm <> (case when actor.kind='outsider' then 'You are not part of this trip'
          else 'Only creator or owner can delete this expense' end) then raise; end if;
      end;
      reset role;
      if exists(select 1 from expenses where id=target_id) = allowed then
        raise exception 'Unexpected remaining expense for %',actor.kind;
      end if;
      delete from expenses where id=target_id;
    end loop;
  end loop;

  -- Exercise the same privileges and RLS context as an authenticated API request.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',writer::text,true);
  if has_table_privilege('authenticated','expenses','INSERT') or
     has_table_privilege('authenticated','expense_splits','UPDATE') or
     has_table_privilege('authenticated','trip_memberships','DELETE') then
    raise exception 'Unexpected direct write grant';
  end if;
  expense := save_expense_with_splits(trip_id,'Meal',5,guests[1],'equal',current_date,
    (select jsonb_agg(jsonb_build_object('member_id',g,'share_amount',1)) from unnest(guests) g),
    null,false,retry);
  if expense <> save_expense_with_splits(trip_id,'Meal',5,guests[1],'equal',current_date,
    (select jsonb_agg(jsonb_build_object('member_id',g,'share_amount',1)) from unnest(guests) g),
    null,false,retry) then raise exception 'Retry created a second expense'; end if;

  begin
    perform save_expense_with_splits(trip_id,'One paisa short',1,guests[1],'manual',current_date,
      jsonb_build_array(jsonb_build_object('member_id',guests[2],'share_amount',0.99)));
    raise exception 'Expected exact split check';
  exception when raise_exception then
    if sqlerrm <> 'Split total must match expense amount' then raise; end if;
  end;
  version := (trip_ledger(trip_id)->'trip'->>'ledger_version')::bigint;
  perform save_expense_with_splits(trip_id,'Payment',1,guests[2],'manual',current_date,
    jsonb_build_array(jsonb_build_object('member_id',guests[1],'share_amount',1)),null,true,gen_random_uuid(),version);
  begin
    perform save_expense_with_splits(trip_id,'Stale payment',1,guests[2],'manual',current_date,
      jsonb_build_array(jsonb_build_object('member_id',guests[1],'share_amount',1)),null,true,gen_random_uuid(),version);
    raise exception 'Expected stale payment rejection';
  exception when raise_exception then
    if sqlerrm not like 'Balances changed%' then raise; end if;
  end;

  reset role;
  insert into expenses(trip_id,paid_by,description,amount,split_type)
    values(trip_id,guests[1],'Historical expense',5,'equal') returning id into legacy;
  set local role authenticated;
  begin
    perform save_expense_with_splits(trip_id,'Changed',5,guests[1],'manual',current_date,
      jsonb_build_array(jsonb_build_object('member_id',guests[1],'share_amount',5)),legacy);
    raise exception 'Expected legacy edit guard';
  exception when raise_exception then
    if sqlerrm <> 'Only creator or owner can edit this expense' then raise; end if;
  end;
  begin
    perform delete_expense_with_permission(legacy);
    raise exception 'Expected legacy creator guard';
  exception when raise_exception then
    if sqlerrm <> 'Only creator or owner can delete this expense' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  begin
    perform delete_expense_with_permission(legacy);
    raise exception 'Expected outsider membership check';
  exception when raise_exception then
    if sqlerrm <> 'You are not part of this trip' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',co_owner_id::text,true);
  perform save_expense_with_splits(trip_id,'Historical expense',5,guests[1],'equal',current_date,
    (select jsonb_agg(jsonb_build_object('member_id',g,'share_amount',1)) from unnest(guests) g),legacy);
  perform delete_expense_with_permission(legacy);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform remove_trip_member(trip_id,writer);
  perform set_config('request.jwt.claim.sub',writer::text,true);
  begin
    perform delete_expense_with_permission(expense);
    raise exception 'Expected current membership check';
  exception when raise_exception then
    if sqlerrm <> 'You are not part of this trip' then raise; end if;
  end;
  begin
    perform save_expense_with_splits(trip_id,'Removed writer',5,guests[1],'equal',current_date,
      (select jsonb_agg(jsonb_build_object('member_id',g,'share_amount',1)) from unnest(guests) g),expense);
    raise exception 'Expected current membership for edit';
  exception when raise_exception then
    if sqlerrm <> 'You are not part of this trip' then raise; end if;
  end;
  if trip_ledger(trip_id) is not null then raise exception 'Removed user can see ledger'; end if;

  reset role;
  with inserted as (
    insert into expenses(trip_id,description,amount,paid_by,split_type,created_by)
    select trip_id,'Bulk '||n,5,guests[1],'equal',owner_id from generate_series(1,201) n returning id
  ) insert into expense_splits(expense_id,member_id,share_amount)
    select i.id,g,1 from inserted i cross join unnest(guests) g;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  snapshot := trip_ledger(trip_id);
  if jsonb_array_length(snapshot->'expenses') <> 203 or
     (select sum(jsonb_array_length(e->'splits')) from jsonb_array_elements(snapshot->'expenses') e) <> 1011 then
    raise exception 'Incomplete ledger snapshot';
  end if;
  if not exists(select 1 from jsonb_array_elements(trip_home_summaries()) t
    where t->>'id'=trip_id::text and (t->>'totalSpent')::numeric=1010) then
    raise exception 'Incorrect home spending total';
  end if;
end $$;
rollback;
