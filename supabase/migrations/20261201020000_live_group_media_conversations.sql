-- Add media without exposing base64 images in the polling response. Keep old conversations on reset.
alter table private.live_group_rooms add column conversation_id uuid not null default gen_random_uuid(), add column conversation_mode text not null default 'text' check(conversation_mode in ('text','voice'));
alter table private.live_group_messages add column conversation_id uuid, add column image jsonb,
  add column album_photo_id uuid, add column image_status text check(image_status in ('queued','running','complete','failed','canceled')),
  add column image_error text;
update private.live_group_messages m set conversation_id=r.conversation_id from private.live_group_rooms r where r.id=m.room_id;
alter table private.live_group_messages alter column conversation_id set not null;
alter table private.live_group_messages drop constraint live_group_messages_content_check;
alter table private.live_group_messages add check(char_length(content)<=2000 and (btrim(content)<>'' or image is not null));
create index live_group_messages_conversation_seq on private.live_group_messages(room_id,conversation_id,seq desc);
create table private.live_group_media_jobs (
 id uuid primary key,room_id uuid not null references private.live_group_rooms(id) on delete cascade,
 conversation_id uuid not null,message_id uuid not null references private.live_group_messages(id) on delete cascade,
 character_id uuid not null references public.live_characters(id) on delete cascade,
 payload jsonb not null,status text not null default 'queued' check(status in ('queued','running','complete','failed','canceled')),
 lease uuid,lease_until timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create index live_group_media_jobs_pending on private.live_group_media_jobs(created_at) where status in ('queued','running');
alter table private.live_group_media_jobs enable row level security;
revoke all on private.live_group_media_jobs from public,anon,authenticated;
create function private.live_group_valid_image(value jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(value)='object' and value->>'mimeType'='image/jpeg'
 and char_length(value->>'dataUrl') between 40 and 1850000
 and value->>'dataUrl' ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$',false);
$$;
revoke all on function private.live_group_valid_image(jsonb) from public,anon,authenticated;
create or replace function private.live_group_room_json(target uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'name',r.name,'participantIds',r.participant_ids,
   'autoEnabled',r.auto_enabled,'totalLimit',r.total_limit,'perCharacterLimit',r.per_character_limit,
   'turnsUsed',r.turns_used,'counts',r.counts,'active',r.active,'version',r.version,'epoch',r.epoch,
   'error',r.error,'pendingSpeakerId',r.pending_speaker,'updatedAt',r.updated_at,
   'conversationId',r.conversation_id,'mode',r.conversation_mode,'lastMessage',m.content,'lastTs',m.ts)
 from private.live_group_rooms r left join lateral (
   select case when content='' then '[사진]' else content end as content,ts from private.live_group_messages where room_id=r.id and conversation_id=r.conversation_id order by seq desc limit 1
 )m on true where r.id=target;
$$;
create or replace function private.live_group_next_speaker(target uuid) returns uuid
language plpgsql stable set search_path='' as $$
declare r private.live_group_rooms%rowtype; speaker uuid; last_speaker uuid; valid_count integer;
begin
 select * into r from private.live_group_rooms where id=target;
 if not found or not r.active or r.turns_used>=r.total_limit then return null;end if;
 select count(*) into valid_count from public.live_characters where id=any(r.participant_ids);
 if valid_count<2 then return null;end if;
 select speaker_id into last_speaker from private.live_group_messages where room_id=target and conversation_id=r.conversation_id order by seq desc limit 1;
 select p.id into speaker from unnest(r.participant_ids) with ordinality p(id,position)
   join public.live_characters c on c.id=p.id
   where coalesce((r.counts->>p.id::text)::integer,0)<case when r.auto_enabled then r.per_character_limit else 1 end
     and p.id is distinct from last_speaker
   order by (p.position-1-r.cursor+cardinality(r.participant_ids))%cardinality(r.participant_ids) limit 1;
 return speaker;
end $$;
create or replace function private.live_group_transition(action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql set search_path='' as $$
declare r private.live_group_rooms%rowtype; ids uuid[]; speaker uuid; text_value text; msg_id uuid;
  enabled boolean; reset_round boolean; page jsonb; before_seq bigint; incoming_version integer; media jsonb; photo_id uuid; new_message uuid;
begin
 if action='list' then
   return (select coalesce(jsonb_agg(private.live_group_room_json(id) order by updated_at desc),'[]') from private.live_group_rooms);
 end if;
 if action='create' or action='save' then
   if jsonb_typeof(data->'participantIds') is distinct from 'array' then raise exception 'invalid participants' using errcode='22023';end if;
   select array_agg(value::uuid order by ordinal) into ids from jsonb_array_elements_text(data->'participantIds') with ordinality x(value,ordinal);
   if coalesce(cardinality(ids),0) not between 2 and 12 or cardinality(ids)<>(select count(distinct id) from unnest(ids)id)
     or cardinality(ids)<>(select count(*) from public.live_characters where id=any(ids))
     or char_length(btrim(coalesce(data->>'name',''))) not between 1 and 80
     or (data->>'totalLimit')::integer not between 1 and 100
     or (data->>'perCharacterLimit')::integer not between 1 and 20
     or jsonb_typeof(data->'autoEnabled') is distinct from 'boolean'
     or data->>'totalLimit' is null or data->>'perCharacterLimit' is null then
       raise exception 'invalid room settings' using errcode='22023';
   end if;
   enabled:=(data->>'autoEnabled')::boolean;
   if action='create' then
     insert into private.live_group_rooms(name,participant_ids,auto_enabled,total_limit,per_character_limit,active)
       values(btrim(data->>'name'),ids,enabled,(data->>'totalLimit')::integer,(data->>'perCharacterLimit')::integer,enabled)
       returning * into r;
   else
     select * into r from private.live_group_rooms where id=target_room for update;
     if not found then return null;end if;
     incoming_version:=(data->>'version')::integer;
     if incoming_version is distinct from r.version then raise exception 'VERSION_CONFLICT';end if;
     if ids is distinct from r.participant_ids then
       update private.live_group_media_jobs set status='canceled',lease=null,lease_until=null where room_id=r.id and status in ('queued','running');
     end if;
     reset_round:=(enabled and not r.auto_enabled) or ids is distinct from r.participant_ids;
     update private.live_group_rooms set name=btrim(data->>'name'),participant_ids=ids,auto_enabled=enabled,
       total_limit=(data->>'totalLimit')::integer,per_character_limit=(data->>'perCharacterLimit')::integer,
       turns_used=case when reset_round then 0 else turns_used end,counts=case when reset_round then '{}'::jsonb else counts end,
       cursor=case when reset_round then 0 else cursor end,
       active=case when not enabled then false when reset_round then true else active end,
       epoch=gen_random_uuid(),lease=null,lease_until=null,pending_speaker=null,error='',failures=0,
       due_at=now(),version=version+1,updated_at=now() where id=r.id returning * into r;
   end if;
   return private.live_group_room_json(r.id);
 end if;
 if action='claim' then
   for r in select * from private.live_group_rooms where active and due_at<=clock_timestamp()
     and coalesce(lease_until,'-infinity')<clock_timestamp() and (target_room is null or id=target_room)
     order by due_at limit 10 for update skip locked loop
     speaker:=private.live_group_next_speaker(r.id);
     if speaker is null then update private.live_group_rooms set active=false,pending_speaker=null,lease=null,lease_until=null where id=r.id;continue;end if;
     update private.live_group_rooms set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',pending_speaker=speaker
       where id=r.id returning * into r;
     return jsonb_build_object('room',private.live_group_room_json(r.id),'lease',r.lease,'speakerId',speaker,'epoch',r.epoch,
       'messages',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'role',m.role,'speakerId',m.speaker_id,'speakerName',m.speaker_name,'content',m.content,'ts',m.ts,'hasImage',m.image is not null,'albumPhotoId',m.album_photo_id,'imageStatus',m.image_status,'imageError',m.image_error) order by seq),'[]')
         from (select * from private.live_group_messages where room_id=r.id and conversation_id=r.conversation_id order by seq desc limit 40)m));
   end loop;
   return null;
 end if;
 select * into r from private.live_group_rooms where id=target_room for update;
 if not found then return null;end if;
 if action='read' then
   before_seq:=nullif(data->>'before','')::bigint;
   select jsonb_agg(jsonb_build_object('id',m.id,'seq',m.seq,'role',m.role,'speakerId',m.speaker_id,'speakerName',m.speaker_name,'content',m.content,'ts',m.ts,'hasImage',m.image is not null,'albumPhotoId',m.album_photo_id,'imageStatus',m.image_status,'imageError',m.image_error) order by m.seq) into page
     from (select * from private.live_group_messages where room_id=r.id and conversation_id=r.conversation_id and (before_seq is null or seq<before_seq) order by seq desc limit 100)m;
   return jsonb_build_object('room',private.live_group_room_json(r.id),'messages',coalesce(page,'[]'),
     'before',(select min((entry->>'seq')::bigint) from jsonb_array_elements(coalesce(page,'[]'))entry));
 end if;
 if action='mode' then
   if data->>'mode' not in ('text','voice') or data->>'mode' is null then raise exception 'invalid conversation mode';end if;
   update private.live_group_rooms set conversation_mode=data->>'mode',epoch=gen_random_uuid(),lease=null,lease_until=null,pending_speaker=null where id=r.id;
   return private.live_group_room_json(r.id);
 end if;
 if action='reset' then
   update private.live_group_media_jobs set status='canceled',lease=null,lease_until=null where room_id=r.id and status in ('queued','running');
   update private.live_group_rooms set conversation_id=gen_random_uuid(),epoch=gen_random_uuid(),active=true,
     turns_used=0,counts='{}',cursor=0,lease=null,lease_until=null,pending_speaker=null,error='',failures=0,updated_at=clock_timestamp() where id=r.id;
   return private.live_group_room_json(r.id);
 end if;
 if action='media' then
   return (select image from private.live_group_messages where room_id=r.id and conversation_id=r.conversation_id and id=(data->>'messageId')::uuid);
 end if;
 if action='send' then
   text_value:=btrim(coalesce(data->>'text',''));msg_id:=(data->>'messageId')::uuid;
   media:=data->'image';
   if media is not null and not private.live_group_valid_image(media) then raise exception 'invalid image';end if;
   if char_length(text_value)>2000 or (text_value='' and media is null) or msg_id is null then raise exception 'invalid message' using errcode='22023';end if;
   if exists(select 1 from private.live_group_messages where id=msg_id and room_id=r.id and role='user') then return private.live_group_room_json(r.id);end if;
   insert into private.live_group_messages(id,room_id,conversation_id,role,speaker_name,content,image) values(msg_id,r.id,r.conversation_id,'user','도혁',text_value,media);
   update private.live_group_rooms set epoch=gen_random_uuid(),turns_used=0,counts='{}',cursor=0,active=true,
     lease=null,lease_until=null,pending_speaker=null,due_at=now(),error='',failures=0,updated_at=now() where id=r.id;
   return private.live_group_room_json(r.id);
 end if;
 if action in ('pause','start') then
   update private.live_group_rooms set epoch=gen_random_uuid(),active=(action='start'),
     turns_used=case when action='start' then 0 else turns_used end,counts=case when action='start' then '{}'::jsonb else counts end,
     cursor=case when action='start' then 0 else cursor end,lease=null,lease_until=null,pending_speaker=null,due_at=now(),failures=0,error='',updated_at=now()
     where id=r.id;
   return private.live_group_room_json(r.id);
 end if;
 if action in ('commit','fail') then
   if not r.active or r.epoch::text is distinct from data->>'epoch' or r.lease::text is distinct from data->>'lease'
     or r.lease is null then return null;end if;
   if action='fail' then
     update private.live_group_rooms set failures=failures+1,active=failures<2,lease=null,lease_until=null,pending_speaker=null,
       due_at=now()+interval '20 seconds',error=case when failures>=2 then '답장을 만들지 못해 잠시 멈췄어. 다시 시작해 줘.' else '' end where id=r.id;
     return private.live_group_room_json(r.id);
   end if;
   speaker:=(data->>'speakerId')::uuid;text_value:=btrim(coalesce(data->>'text',''));
   if speaker is distinct from r.pending_speaker or speaker is distinct from private.live_group_next_speaker(r.id)
     or char_length(text_value) not between 1 and 1500 then return null;end if;
   photo_id:=nullif(data->>'albumPhotoId','')::uuid;
   if photo_id is not null and not exists(select 1 from private.live_call_photos where id=photo_id and character_id=speaker and use_for in ('chat','both')) then raise exception 'invalid album photo';end if;
   new_message:=gen_random_uuid();
   insert into private.live_group_messages(id,room_id,conversation_id,role,speaker_id,speaker_name,content,album_photo_id,image_status)
     select new_message,r.id,r.conversation_id,'assistant',id,name,text_value,photo_id,case when data ? 'photo' then 'queued' else null end from public.live_characters where id=speaker;
   if not found then return null;end if;
   if data ? 'photo' then
     if jsonb_typeof(data->'photo') is distinct from 'object' or char_length(coalesce(data->'photo'->>'scene',''))>1800 then raise exception 'invalid photo job';end if;
     insert into private.live_group_media_jobs(id,room_id,conversation_id,message_id,character_id,payload)
       values(new_message,r.id,r.conversation_id,new_message,speaker,data->'photo');
   end if;
   update private.live_group_rooms set turns_used=turns_used+1,
     counts=jsonb_set(counts,array[speaker::text],to_jsonb(coalesce((counts->>speaker::text)::integer,0)+1)),
     cursor=array_position(participant_ids,speaker)%cardinality(participant_ids),lease=null,lease_until=null,pending_speaker=null,
     failures=0,error='',due_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   if private.live_group_next_speaker(r.id) is null then update private.live_group_rooms set active=false where id=r.id;end if;
   return private.live_group_room_json(r.id);
 end if;
 raise exception 'invalid group action' using errcode='22023';
end $$;

-- Store failed album saves on the completed group job; retries never regenerate the delivered image.
create function private.live_archive_group_photos(target_job uuid default null)
returns integer language plpgsql set search_path='' as $$
declare j record; album jsonb; tags_value text[]; next_slot smallint; saved integer:=0;
begin
 for j in select * from private.live_group_media_jobs where status='complete' and payload ? 'albumArchive'
   and (target_job is null or id=target_job) order by updated_at limit 4 for update skip locked loop
  begin
   if exists(select 1 from private.live_call_photos where id=j.id and character_id=j.character_id) then
    update private.live_group_media_jobs set payload=payload-'albumArchive' where id=j.id;continue;
   end if;
   album:=j.payload->'albumArchive';
   if jsonb_typeof(album->'tags') is distinct from 'array' or jsonb_array_length(album->'tags')<>5
    or char_length(btrim(coalesce(album->>'situation',''))) not between 1 and 240
    or char_length(coalesce(album->>'image','')) not between 40 and 600000
    or album->>'image' !~ '^[A-Za-z0-9+/]+={0,2}$'
    or exists(select 1 from jsonb_array_elements(album->'tags') tag where jsonb_typeof(tag)<>'string' or char_length(btrim(tag #>> '{}')) not between 1 and 20)
    then raise exception 'invalid album';end if;
   select array_agg(btrim(tag) order by ordinal) into tags_value from jsonb_array_elements_text(album->'tags') with ordinality x(tag,ordinal);
   if (select count(distinct tag) from unnest(tags_value)tag)<>5 then raise exception 'duplicate tag';end if;
   perform 1 from public.live_characters where id=j.character_id for no key update;
   if not found then continue;end if;
   select n into next_slot from generate_series(1,250)n where not exists(select 1 from private.live_call_photos where character_id=j.character_id and slot=n) order by n limit 1;
   if next_slot is null then continue;end if;
   insert into private.live_call_photos(id,character_id,slot,situation,image_base64,tags,use_for,start_time,end_time,days)
    values(j.id,j.character_id,next_slot,btrim(album->>'situation'),album->>'image',tags_value,'both','','','daily');
   update private.live_group_media_jobs set payload=payload-'albumArchive' where id=j.id;saved:=saved+1;
  exception when others then raise warning 'LIVE_GROUP_ALBUM_RETRY %',j.id;
  end;
 end loop;return saved;
end $$;
revoke all on function private.live_archive_group_photos(uuid) from public,anon,authenticated;
alter table private.live_group_media_jobs add column attempts integer not null default 0;
create function public.live_group_media_work(server_token text,action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.live_group_media_jobs%rowtype; r private.live_group_rooms%rowtype;
begin
 if not coalesce(private.live_server_ok(server_token),false) then raise exception 'invalid server capability' using errcode='28000';end if;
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
revoke all on function public.live_group_media_work(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.live_group_media_work(text,text,uuid,jsonb) to anon;
notify pgrst,'reload schema';
