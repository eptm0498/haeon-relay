-- Album-capable clients use 250 slots; legacy clients retain their eight-photo limit.
alter table private.live_call_photos drop constraint live_call_photos_slot_check,
  add constraint live_call_photos_slot_check check (slot between 1 and 250);

create function public.live_character_photo_album_edit(
  edit_token text, target_character uuid, action text, target_photo uuid default null, new_situation text default null,
  new_image text default null, details jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  next_slot smallint;
  new_tags text[];
begin
  if not coalesce(private.live_editor_ok(edit_token), false) then
    raise exception 'invalid editor capability' using errcode = '28000';
  end if;
  case action
    when 'list' then return private.live_photo_album_list(target_character);
    when 'image' then
      return (select to_jsonb(p.image_base64) from private.live_call_photos p where p.character_id = target_character and p.id = target_photo);
    when 'replace' then
      update private.live_call_photos p set image_base64 = new_image where p.character_id = target_character and p.id = target_photo;
      if not found then return null; end if;
      return private.live_photo_album_list(target_character);
    when 'delete' then
      delete from private.live_call_photos p where p.character_id = target_character and p.id = target_photo;
      if not found then return null; end if;
      return private.live_photo_album_list(target_character);
    else null;
  end case;
  if action not in ('add','edit') or jsonb_typeof(details->'tags') is distinct from 'array'
     or jsonb_array_length(details->'tags') not between 1 and 8
     or details->>'useFor' is null or details->>'days' is null then
    raise exception 'invalid photo details' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(details->'tags') tag
             where jsonb_typeof(tag) <> 'string' or char_length(btrim(tag #>> '{}')) not between 1 and 20) then
    raise exception 'invalid photo tag' using errcode = '22023';
  end if;
  select array_agg(btrim(tag) order by position) into new_tags
  from jsonb_array_elements_text(details->'tags') with ordinality items(tag, position);
  if action = 'add' then
    perform 1 from public.live_characters c where c.id = target_character for no key update;
    if not found then return null; end if;
    if exists (select 1 from private.live_call_photos p where p.character_id = target_character and p.id = target_photo) then
      return private.live_photo_album_list(target_character);
    end if;
    select n into next_slot from generate_series(1, 250) n
      where not exists (select 1 from private.live_call_photos p where p.character_id = target_character and p.slot = n)
      order by n limit 1;
    if next_slot is null then return null; end if;
    insert into private.live_call_photos(id,character_id,slot,situation,image_base64,tags,use_for,start_time,end_time,days)
      values(coalesce(target_photo,gen_random_uuid()),target_character,next_slot,btrim(new_situation),new_image,new_tags,details->>'useFor',
        coalesce(details->>'startTime',''),coalesce(details->>'endTime',''),details->>'days');
  else
    update private.live_call_photos p set situation = btrim(new_situation), tags = new_tags, use_for = details->>'useFor',
      start_time = coalesce(details->>'startTime',''), end_time = coalesce(details->>'endTime',''), days = details->>'days'
    where p.character_id = target_character and p.id = target_photo;
    if not found then return null; end if;
  end if;
  return private.live_photo_album_list(target_character);
end $$;
revoke all on function public.live_character_photo_album_edit(text,uuid,text,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.live_character_photo_album_edit(text,uuid,text,uuid,text,text,jsonb) to anon;

create or replace function private.live_jiwoo_album_message(target_character uuid, photo text, msg jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare image text;
begin
  if photo is null then return msg; end if;
  if photo ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select p.image_base64 into image from private.live_call_photos p
    where p.character_id = target_character and p.id = photo::uuid and p.use_for in ('chat','both');
  end if;
  if image is null then return msg; end if;
  return msg || jsonb_build_object('albumPhotoId', photo, 'image',
    jsonb_build_object('mimeType','image/jpeg','dataUrl','data:image/jpeg;base64,' || image));
end $$;
revoke all on function private.live_jiwoo_album_message(uuid,text,jsonb) from public, anon, authenticated;

notify pgrst, 'reload schema';
