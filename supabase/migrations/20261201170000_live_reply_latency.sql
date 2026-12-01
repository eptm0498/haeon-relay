create function private.live_reply_retry_seconds(attempt_number integer,requested integer default null)
returns integer language sql immutable set search_path='' as $$
 select greatest(3,least(300,coalesce(requested,greatest(1,attempt_number)*3)));
$$;
revoke all on function private.live_reply_retry_seconds(integer,integer) from public,anon,authenticated;
create function private.live_reply_pending_id(target_job uuid default null)
returns uuid language sql stable set search_path='' as $$
 select jobs.id from private.live_reply_jobs jobs join private.live_chat_history hist on hist.character_id=jobs.character_id and hist.epoch=jobs.epoch
 where (target_job is null or jobs.id=target_job) and jobs.due_at<=clock_timestamp() and jobs.attempts<3
 and (jobs.status='queued' or jobs.status='generating' and jobs.lease_until<clock_timestamp())
 order by jobs.due_at limit 1;
$$;
revoke all on function private.live_reply_pending_id(uuid) from public,anon,authenticated;
-- Ordinary replies are delivered when ready for every character. Departure/return schedules remain intact.
create or replace function private.live_text_reply_delay(character_id uuid,kind text,requested_seconds integer)
returns integer language sql immutable set search_path='' as $$
 select case when kind='reply' then 0 else greatest(5,least(86400,coalesce(requested_seconds,5))) end;
$$;
do $patch$
declare definition text;
 old_fail constant text:='due_at=now()+interval ''30 seconds'',lease=null,lease_until=null,updated_at=now() where id=j.id;return ''{}'';end if;';
 old_delivery constant text:='return jsonb_build_object(''count'',total,''photos'',photos,''characters'',characters);';
begin
 select pg_get_functiondef('public.live_reply_work(text,text,uuid,uuid,jsonb)'::regprocedure) into definition;
 if position(old_fail in definition)=0 or position(old_delivery in definition)=0 then raise exception 'unexpected reply worker definition';end if;
 definition:=replace(definition,'not private.live_immediate_text_character(target_character) and a.until_at>now()','false');
 definition:=replace(definition,old_fail,'due_at=clock_timestamp()+make_interval(secs=>case when kind=''reply'' then private.live_reply_retry_seconds(attempts,(data->>''retrySeconds'')::integer) else 30 end),lease=null,lease_until=null,updated_at=clock_timestamp() where id=j.id;return ''{}'';end if;');
 definition:=replace(definition,old_delivery,$delivery$
 return jsonb_build_object('count',total,'photos',photos,'characters',characters,'pendingId',private.live_reply_pending_id());
 $delivery$);
 execute definition;
 select pg_get_functiondef('private.live_group_transition(text,uuid,jsonb)'::regprocedure) into definition;
 if position('due_at=now()+interval ''20 seconds''' in definition)=0 then raise exception 'unexpected group retry definition';end if;
 definition:=replace(definition,'due_at=now()+interval ''20 seconds''','due_at=clock_timestamp()+make_interval(secs=>private.live_reply_retry_seconds(failures+1,(data->>''retrySeconds'')::integer))');
 execute definition;
end $patch$;
-- Release ready text and ordinary queued replies held by the former artificial delay.
-- Explicit failed-attempt backoffs and planned return contacts are preserved.
update private.live_reply_jobs set due_at=least(due_at,clock_timestamp()) where kind='reply' and (status='ready' or status='queued' and attempts=0);
notify pgrst,'reload schema';
