-- Disposable local fixtures. Test reads with the same role as the app.
begin;
do $$
declare
  target uuid := gen_random_uuid();
  payer uuid := gen_random_uuid();
  payment uuid := gen_random_uuid();
  people uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  person uuid;
  token_value text := gen_random_uuid()::text;
  snapshot jsonb;
  archived boolean;
begin
  if to_regprocedure('public.claim_unowned_trip(uuid)') is not null then
    raise exception 'Legacy ownership claim still installed';
  end if;
  insert into trips(id,name) values(target,'Private ' || target);
  insert into members(id,trip_id,name) values(payer,target,'Guest');
  insert into expenses(id,trip_id,description,paid_by,amount,split_type)
    values(payment,target,'Lunch',payer,10,'equal');
  insert into expense_splits(expense_id,member_id,share_amount) values(payment,payer,10);
  insert into trip_invitations(trip_id,token,created_by) values(target,token_value,people[1]);
  foreach archived in array array[false,true] loop
    update trips set archived_at = case when archived then now() end where id = target;
    set local role authenticated;
    perform set_config('request.jwt.claim.sub',people[2]::text,true);
    if exists(select from trips where id = target)
       or exists(select from members where id = payer)
       or exists(select from expenses where id = payment)
       or exists(select from expense_splits where expense_id = payment)
       or trip_ledger(target) is not null
       or trip_home_summaries() @> jsonb_build_array(jsonb_build_object('id',target)) then
      raise exception 'Trip visible without membership';
    end if;
    begin
      perform accept_trip_invitation(token_value);
      raise exception 'Stale invitation granted access';
    exception when raise_exception then
      if sqlerrm <> 'Trip unavailable' then raise; end if;
    end;
    reset role;
  end loop;

  update trips set archived_at = null where id = target;
  -- A verified operator can recover the group without rewriting its ledger.
  insert into trip_memberships(trip_id,user_id,role) values
    (target,people[1],'owner'),(target,people[2],'owner'),(target,people[3],'member');
  insert into user_profiles(user_id,email,display_name)
    select id,id || '@example.test','Private profile' from unnest(people) id;
  insert into members(trip_id,user_id,name)
    select target,id,'Trip name ' || id from unnest(people) id;
  insert into trip_invitations(trip_id, token, created_by, invited_email, accepted_at)
    values(target,gen_random_uuid()::text,people[1],'past@example.test',now());
  set local role authenticated;
  foreach person in array people loop
    perform set_config('request.jwt.claim.sub',person::text,true);
    if exists(select from trip_invitations where trip_id = target and accepted_at is not null)
       or exists(select from trip_invitation_history(target) h where to_jsonb(h) ?| array['token','invited_email'])
       or (select count(*) from trip_invitation_history(target)) <> (person <> people[3])::int
       or (select count(*) from trip_invitations where trip_id = target) <> (person <> people[3])::int then
      raise exception 'Unexpected invitation access';
    end if;
    snapshot := trip_ledger(target);
    if (select count(*) from user_profiles where user_id = any(people)) <> 1
       or not exists(select from user_profiles where user_id = person)
       or jsonb_array_length(snapshot->'expenses') is distinct from 1
       or jsonb_array_length(snapshot->'memberships') is distinct from 3
       or exists(select from jsonb_array_elements(snapshot->'memberships') m
                 where m ? 'email' or m->>'display_name' is distinct from 'Trip name ' || (m->>'user_id')) then
      raise exception 'Unexpected shared data or missing ledger for %', person;
    end if;
  end loop;
  reset role;
end;
$$;
rollback;
