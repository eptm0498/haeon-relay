create function private.live_immediate_text_character(character_id uuid)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(character_id in (
    '8bda7b48-b3bc-4c8e-900b-7b92b04fe21c'::uuid,
    '55af4088-3e3c-4da8-a45a-1f6bbb69c57f'::uuid
  ), false);
$$;
revoke all on function private.live_immediate_text_character(uuid) from public, anon, authenticated;

create function private.live_text_reply_delay(character_id uuid, kind text, requested_seconds integer)
returns integer language sql immutable set search_path = '' as $$
  select case when private.live_immediate_text_character(character_id) and kind = 'reply' then 0
    else greatest(5, least(86400, coalesce(requested_seconds, 5))) end;
$$;
revoke all on function private.live_text_reply_delay(uuid,text,integer) from public, anon, authenticated;

-- Reuse the established append/enqueue transaction, including attachments, epochs and server capability checks.
do $patch$
declare
  definition text;
  character_guard constant text := 'target_character is distinct from ''8bda7b48-b3bc-4c8e-900b-7b92b04fe21c''::uuid';
  activity_wait constant text := 'target_character<>''8bda7b48-b3bc-4c8e-900b-7b92b04fe21c''::uuid and a.until_at>now()';
  artificial_delay constant text := 'delay=greatest(case when j.character_id=''8bda7b48-b3bc-4c8e-900b-7b92b04fe21c''::uuid and j.kind=''reply'' then 0 else 5 end,least(86400,(data->>''delaySeconds'')::int));';
begin
  select pg_get_functiondef('public.live_append_jiwoo_text(text,uuid,uuid,jsonb,uuid,boolean)'::regprocedure) into definition;
  if position(character_guard in definition) = 0 then raise exception 'unexpected atomic text append definition'; end if;
  definition := replace(definition, 'public.live_append_jiwoo_text(', 'public.live_append_immediate_text(');
  definition := replace(definition, character_guard, 'not private.live_immediate_text_character(target_character)');
  definition := replace(definition, 'invalid Jiwoo text reply', 'invalid immediate text reply');
  execute definition;

  select pg_get_functiondef('public.live_reply_work(text,text,uuid,uuid,jsonb)'::regprocedure) into definition;
  if position(activity_wait in definition) = 0 or position(artificial_delay in definition) = 0 then
    raise exception 'unexpected reply timing definition';
  end if;
  definition := replace(definition, activity_wait, 'not private.live_immediate_text_character(target_character) and a.until_at>now()');
  definition := replace(definition, artificial_delay, 'delay=private.live_text_reply_delay(j.character_id,j.kind,(data->>''delaySeconds'')::int);');
  execute definition;
end $patch$;
revoke all on function public.live_append_immediate_text(text,uuid,uuid,jsonb,uuid,boolean) from public, anon, authenticated;
grant execute on function public.live_append_immediate_text(text,uuid,uuid,jsonb,uuid,boolean) to anon;

-- Release only ordinary replies already held by the removed artificial wait.
update private.live_reply_jobs set due_at = least(due_at, clock_timestamp())
  where private.live_immediate_text_character(character_id) and kind = 'reply' and status in ('queued','ready');
notify pgrst, 'reload schema';
