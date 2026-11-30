create table private.live_group_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check(char_length(btrim(name)) between 1 and 80),
  participant_ids uuid[] not null check(cardinality(participant_ids) between 2 and 12),
  auto_enabled boolean not null default false,
  total_limit integer not null default 6 check(total_limit between 1 and 100),
  per_character_limit integer not null default 3 check(per_character_limit between 1 and 20),
  turns_used integer not null default 0,
  counts jsonb not null default '{}',
  cursor integer not null default 0,
  active boolean not null default false,
  epoch uuid not null default gen_random_uuid(),
  lease uuid, lease_until timestamptz, pending_speaker uuid,
  due_at timestamptz not null default now(),
  failures integer not null default 0,
  error text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table private.live_group_messages (
  id uuid primary key,
  room_id uuid not null references private.live_group_rooms(id) on delete cascade,
  seq bigint generated always as identity,
  role text not null check(role in ('user','assistant')),
  speaker_id uuid references public.live_characters(id) on delete set null,
  speaker_name text not null,
  content text not null check(char_length(btrim(content)) between 1 and 2000),
  ts bigint not null default floor(extract(epoch from clock_timestamp())*1000)
);
create index live_group_messages_room_seq on private.live_group_messages(room_id,seq desc);
create index live_group_rooms_due on private.live_group_rooms(due_at) where active;
alter table private.live_group_rooms enable row level security;
alter table private.live_group_messages enable row level security;
revoke all on private.live_group_rooms, private.live_group_messages from public,anon,authenticated;

create function private.live_group_room_json(target uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'name',r.name,'participantIds',r.participant_ids,
   'autoEnabled',r.auto_enabled,'totalLimit',r.total_limit,'perCharacterLimit',r.per_character_limit,
   'turnsUsed',r.turns_used,'counts',r.counts,'active',r.active,'version',r.version,'epoch',r.epoch,
   'error',r.error,'pendingSpeakerId',r.pending_speaker,'updatedAt',r.updated_at,
   'lastMessage',m.content,'lastTs',m.ts)
 from private.live_group_rooms r left join lateral (
   select content,ts from private.live_group_messages where room_id=r.id order by seq desc limit 1
 )m on true where r.id=target;
$$;
revoke all on function private.live_group_room_json(uuid) from public,anon,authenticated;

create function private.live_group_next_speaker(target uuid) returns uuid
language plpgsql stable set search_path='' as $$
declare r private.live_group_rooms%rowtype; speaker uuid; last_speaker uuid; valid_count integer;
begin
 select * into r from private.live_group_rooms where id=target;
 if not found or not r.active or r.turns_used>=r.total_limit then return null;end if;
 select count(*) into valid_count from public.live_characters where id=any(r.participant_ids);
 if valid_count<2 then return null;end if;
 select speaker_id into last_speaker from private.live_group_messages where room_id=target order by seq desc limit 1;
 select p.id into speaker from unnest(r.participant_ids) with ordinality p(id,position)
   join public.live_characters c on c.id=p.id
   where coalesce((r.counts->>p.id::text)::integer,0)<case when r.auto_enabled then r.per_character_limit else 1 end
     and p.id is distinct from last_speaker
   order by (p.position-1-r.cursor+cardinality(r.participant_ids))%cardinality(r.participant_ids) limit 1;
 return speaker;
end $$;
revoke all on function private.live_group_next_speaker(uuid) from public,anon,authenticated;

create function private.live_group_transition(action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql set search_path='' as $$
declare r private.live_group_rooms%rowtype; ids uuid[]; speaker uuid; text_value text; msg_id uuid;
  enabled boolean; reset_round boolean; page jsonb; before_seq bigint; incoming_version integer;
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
   for r in select * from private.live_group_rooms where active and due_at<=now()
     and coalesce(lease_until,'-infinity')<now() and (target_room is null or id=target_room)
     order by due_at limit 10 for update skip locked loop
     speaker:=private.live_group_next_speaker(r.id);
     if speaker is null then update private.live_group_rooms set active=false,pending_speaker=null,lease=null,lease_until=null where id=r.id;continue;end if;
     update private.live_group_rooms set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',pending_speaker=speaker
       where id=r.id returning * into r;
     return jsonb_build_object('room',private.live_group_room_json(r.id),'lease',r.lease,'speakerId',speaker,'epoch',r.epoch,
       'messages',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'role',m.role,'speakerId',m.speaker_id,'speakerName',m.speaker_name,'content',m.content,'ts',m.ts) order by seq),'[]')
         from (select * from private.live_group_messages where room_id=r.id order by seq desc limit 40)m));
   end loop;
   return null;
 end if;
 select * into r from private.live_group_rooms where id=target_room for update;
 if not found then return null;end if;
 if action='read' then
   before_seq:=nullif(data->>'before','')::bigint;
   select jsonb_agg(jsonb_build_object('id',m.id,'seq',m.seq,'role',m.role,'speakerId',m.speaker_id,'speakerName',m.speaker_name,'content',m.content,'ts',m.ts) order by m.seq) into page
     from (select * from private.live_group_messages where room_id=r.id and (before_seq is null or seq<before_seq) order by seq desc limit 100)m;
   return jsonb_build_object('room',private.live_group_room_json(r.id),'messages',coalesce(page,'[]'),
     'before',(select min((entry->>'seq')::bigint) from jsonb_array_elements(coalesce(page,'[]'))entry));
 end if;
 if action='send' then
   text_value:=btrim(coalesce(data->>'text',''));msg_id:=(data->>'messageId')::uuid;
   if char_length(text_value) not between 1 and 2000 or msg_id is null then raise exception 'invalid message' using errcode='22023';end if;
   if exists(select 1 from private.live_group_messages where id=msg_id and room_id=r.id and role='user') then return private.live_group_room_json(r.id);end if;
   insert into private.live_group_messages(id,room_id,role,speaker_name,content) values(msg_id,r.id,'user','도혁',text_value);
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
   insert into private.live_group_messages(id,room_id,role,speaker_id,speaker_name,content)
     select gen_random_uuid(),r.id,'assistant',id,name,text_value from public.live_characters where id=speaker;
   if not found then return null;end if;
   update private.live_group_rooms set turns_used=turns_used+1,
     counts=jsonb_set(counts,array[speaker::text],to_jsonb(coalesce((counts->>speaker::text)::integer,0)+1)),
     cursor=array_position(participant_ids,speaker)%cardinality(participant_ids),lease=null,lease_until=null,pending_speaker=null,
     failures=0,error='',due_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   if private.live_group_next_speaker(r.id) is null then update private.live_group_rooms set active=false where id=r.id;end if;
   return private.live_group_room_json(r.id);
 end if;
 raise exception 'invalid group action' using errcode='22023';
end $$;
revoke all on function private.live_group_transition(text,uuid,jsonb) from public,anon,authenticated;
create function public.live_group_work(server_token text,action text,target_room uuid default null,data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(private.live_server_ok(server_token),false) then raise exception 'invalid server capability' using errcode='28000';end if;
 return private.live_group_transition(action,target_room,data);
end $$;
revoke all on function public.live_group_work(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.live_group_work(text,text,uuid,jsonb) to anon;
notify pgrst,'reload schema';
