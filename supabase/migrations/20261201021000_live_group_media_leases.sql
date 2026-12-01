create function private.live_group_media_transition(action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql set search_path='' as $$
declare j private.live_group_media_jobs%rowtype; r private.live_group_rooms%rowtype;
begin
 if action='archive' then return jsonb_build_object('saved',private.live_archive_group_photos());end if;
 if action='claim' then
  for j in select * from private.live_group_media_jobs where status in ('queued','running') and coalesce(lease_until,'-infinity')<clock_timestamp()
    and (target_room is null or room_id=target_room) order by created_at limit 8 for update skip locked loop
   select * into r from private.live_group_rooms where id=j.room_id;
   if j.conversation_id<>r.conversation_id or not j.character_id=any(r.participant_ids) then
    update private.live_group_media_jobs set status='canceled',lease=null,lease_until=null where id=j.id;continue;
   end if;
   if j.attempts>=2 then
    update private.live_group_media_jobs set status='failed',lease=null,lease_until=null where id=j.id;
    update private.live_group_messages set image_status='failed',image_error='사진 생성이 중단됐어. 다시 요청해 줘.' where id=j.message_id;continue;
   end if;
   update private.live_group_media_jobs set status='running',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1 where id=j.id returning * into j;
   update private.live_group_messages set image_status='running' where id=j.message_id;
   return to_jsonb(j);
  end loop;return null;
 end if;
 -- Lock the room before the job, matching reset/send lock order.
 select * into r from private.live_group_rooms where id=target_room for update;
 if not found then return null;end if;
 select * into j from private.live_group_media_jobs where id=(data->>'jobId')::uuid and room_id=target_room for update;
 if not found or j.status<>'running' or j.lease is null or j.lease::text is distinct from data->>'lease'
   or j.conversation_id<>r.conversation_id or not j.character_id=any(r.participant_ids) then return null;end if;
 if action='complete' then
  if not private.live_group_valid_image(data->'image') then raise exception 'invalid generated image';end if;
  update private.live_group_messages set image=data->'image',image_status='complete',image_error=null where id=j.message_id;
  update private.live_group_media_jobs set status='complete',lease=null,lease_until=null,updated_at=clock_timestamp(),
   payload=case when jsonb_typeof(data->'album')='object' then payload||jsonb_build_object('albumArchive',data->'album') else payload end where id=j.id;
  perform private.live_archive_group_photos(j.id);
 elsif action='fail' then
  update private.live_group_media_jobs set status='failed',lease=null,lease_until=null,updated_at=clock_timestamp() where id=j.id;
  update private.live_group_messages set image_status='failed',image_error=left(coalesce(data->>'error','사진을 만들지 못했어. 다시 요청해 줘.'),240) where id=j.message_id;
 else raise exception 'invalid media action';end if;
 return jsonb_build_object('saved',true);
end $$;
revoke all on function private.live_group_media_transition(text,uuid,jsonb) from public,anon,authenticated;
create or replace function public.live_group_media_work(server_token text,action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(private.live_server_ok(server_token),false) then raise exception 'invalid server capability' using errcode='28000';end if;
 return private.live_group_media_transition(action,target_room,data);
end $$;
create or replace function private.live_group_media_image(target_room uuid,target_message uuid) returns jsonb
language sql stable set search_path='' as $$
 select coalesce(m.image,case when p.image_base64 is not null then jsonb_build_object('mimeType','image/jpeg','dataUrl','data:image/jpeg;base64,'||p.image_base64) end)
 from private.live_group_messages m join private.live_group_rooms r on r.id=m.room_id and r.conversation_id=m.conversation_id
 left join private.live_call_photos p on p.id=m.album_photo_id and p.character_id=m.speaker_id
 where m.room_id=target_room and m.id=target_message;
$$;
revoke all on function private.live_group_media_image(uuid,uuid) from public,anon,authenticated;
do $patch$
declare definition text;
begin
 select pg_get_functiondef('private.live_group_transition(text,uuid,jsonb)'::regprocedure) into definition;
 definition:=replace(definition,'return (select image from private.live_group_messages where room_id=r.id and conversation_id=r.conversation_id and id=(data->>''messageId'')::uuid);',
 'return private.live_group_media_image(r.id,(data->>''messageId'')::uuid);');
 execute definition;
end $patch$;
notify pgrst,'reload schema';
