-- Read-only. Run before upgrading an existing database and retain the results.
-- Null creators require owner management. Other findings need review against records.
select e.trip_id, e.id as expense_id, e.created_by is null as missing_creator,
       e.amount, count(s.id) as split_count, coalesce(sum(s.share_amount), 0) as split_total,
       payer.trip_id is distinct from e.trip_id as invalid_payer,
       coalesce(bool_or(participant.trip_id is distinct from e.trip_id) filter (where s.id is not null), false) as invalid_participant
from expenses e
left join members payer on payer.id = e.paid_by
left join expense_splits s on s.expense_id = e.id
left join members participant on participant.id = s.member_id
group by e.id, payer.trip_id
having e.created_by is null or count(s.id) = 0 or sum(s.share_amount) <> e.amount
   or payer.trip_id is distinct from e.trip_id
   or bool_or(participant.trip_id is distinct from e.trip_id) filter (where s.id is not null)
order by e.trip_id, e.id;

select t.id, t.name, count(m.id) as memberships,
       count(m.id) filter (where m.role = 'owner') as owners
from trips t left join trip_memberships m on m.trip_id = t.id
group by t.id
having count(m.id) filter (where m.role = 'owner') = 0;

select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated','PUBLIC')
and table_name in ('trips','members','expenses','expense_splits','trip_memberships','trip_invitations','user_profiles')
order by table_name, grantee, privilege_type;
