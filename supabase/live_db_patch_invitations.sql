-- Retired. The previous partial patch could bypass owner approval.
-- Apply the complete schema.sql in one transaction instead.
do $$
begin
  raise exception 'This invitation patch is obsolete. Use the full schema.sql transaction.';
end;
$$;
