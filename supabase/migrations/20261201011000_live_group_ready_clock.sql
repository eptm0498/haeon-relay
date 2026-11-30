-- Use the current clock when several turns are exercised in one transaction.
do $patch$
declare definition text;
begin
 select pg_get_functiondef('private.live_group_transition(text,uuid,jsonb)'::regprocedure) into definition;
 execute replace(replace(definition,'due_at<=now()','due_at<=clock_timestamp()'),
   'coalesce(lease_until,''-infinity'')<now()','coalesce(lease_until,''-infinity'')<clock_timestamp()');
end $patch$;
notify pgrst,'reload schema';
