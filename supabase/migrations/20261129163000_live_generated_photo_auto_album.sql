-- Keep archive work on the delivered image job until its album insert succeeds.
-- The image job UUID is also the album photo UUID, making retries idempotent.
create function private.live_archive_generated_photos(target_job uuid default null)
returns integer language plpgsql set search_path = '' as $$
declare
  j record;
  album jsonb;
  photo_tags text[];
  next_slot smallint;
  archived integer := 0;
begin
  for j in select id, character_id, epoch, payload from private.live_image_jobs
    where status = 'complete' and payload ? 'albumArchive'
      and (target_job is null or id = target_job)
    order by updated_at, id limit 4 for update skip locked
  loop
    begin
      perform 1 from private.live_chat_history h
        where h.character_id = j.character_id and h.epoch = j.epoch for share;
      if not found then
        update private.live_image_jobs set payload = payload - 'albumArchive' where id = j.id;
        continue;
      end if;
      if exists(select 1 from private.live_call_photos p where p.id = j.id and p.character_id = j.character_id) then
        update private.live_image_jobs set payload = payload - 'albumArchive' where id = j.id;
        continue;
      end if;
      album := j.payload->'albumArchive';
      if jsonb_typeof(album->'tags') is distinct from 'array'
        or jsonb_array_length(album->'tags') <> 5
        or char_length(btrim(coalesce(album->>'situation', ''))) not between 1 and 240
        or char_length(coalesce(album->>'image', '')) not between 40 and 600000
        or coalesce(album->>'image', '') !~ '^[A-Za-z0-9+/]+={0,2}$' then
        raise exception 'invalid generated album photo';
      end if;
      if exists(select 1 from jsonb_array_elements(album->'tags') tag
        where jsonb_typeof(tag) <> 'string' or char_length(btrim(tag #>> '{}')) not between 1 and 20) then
        raise exception 'invalid generated album tag';
      end if;
      select array_agg(btrim(tag) order by ordinal) into photo_tags
        from jsonb_array_elements_text(album->'tags') with ordinality items(tag, ordinal);
      if (select count(distinct tag) from unnest(photo_tags) tag) <> 5 then
        raise exception 'duplicate generated album tag';
      end if;
      perform 1 from public.live_characters c where c.id = j.character_id for no key update;
      if not found then continue; end if;
      select n into next_slot from generate_series(1, 250) n
        where not exists(select 1 from private.live_call_photos p where p.character_id = j.character_id and p.slot = n)
        order by n limit 1;
      -- Full albums retain their pending photo for the next worker run after space is available.
      if next_slot is null then continue; end if;
      insert into private.live_call_photos(id, character_id, slot, situation, image_base64, tags, use_for, start_time, end_time, days)
        values(j.id, j.character_id, next_slot, btrim(album->>'situation'), album->>'image', photo_tags, 'both', '', '', 'daily');
      update private.live_image_jobs set payload = payload - 'albumArchive' where id = j.id;
      archived := archived + 1;
    exception when others then
      -- A save error must never undo the delivered chat photo or trigger image generation again.
      raise warning 'LIVE_ALBUM_ARCHIVE_RETRY %', j.id;
    end;
  end loop;
  return archived;
end $$;
revoke all on function private.live_archive_generated_photos(uuid) from public, anon, authenticated;

do $patch$
declare
  definition text;
  create_clause constant text := 'if action=''create'' then';
  complete_clause constant text := 'update private.live_image_jobs set status=''complete'',message_id=msg->>''id'',lease=null,lease_until=null,error='''',updated_at=now() where id=j.id returning * into j;';
begin
  select pg_get_functiondef('public.live_image_work(text,text,uuid,uuid,jsonb)'::regprocedure) into definition;
  if position(create_clause in definition) = 0 or position(complete_clause in definition) = 0 then
    raise exception 'unexpected image worker definition';
  end if;
  definition := replace(definition, create_clause, $archive$
    if action='archive' then
      return jsonb_build_object('archived', private.live_archive_generated_photos(target_job));
    end if;
    if action='create' then
  $archive$);
  definition := replace(definition, complete_clause, complete_clause || $archive$
    if action='complete' and jsonb_typeof(data->'album') = 'object' then
      update private.live_image_jobs set payload = payload || jsonb_build_object('albumArchive', data->'album') where id = j.id;
      perform private.live_archive_generated_photos(j.id);
    end if;
  $archive$);
  execute definition;
end $patch$;
notify pgrst, 'reload schema';
