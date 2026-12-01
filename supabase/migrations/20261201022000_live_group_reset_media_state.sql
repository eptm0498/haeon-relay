-- A fresh conversation also ends the old voice mode and cancels its visible media placeholders.
do $patch$
declare definition text;
begin
 select pg_get_functiondef('private.live_group_transition(text,uuid,jsonb)'::regprocedure) into definition;
 definition:=replace(definition,'conversation_id=gen_random_uuid(),epoch=gen_random_uuid(),active=true,',
 'conversation_id=gen_random_uuid(),conversation_mode=''text'',epoch=gen_random_uuid(),active=true,');
 definition:=replace(definition,'update private.live_group_media_jobs set status=''canceled'',lease=null,lease_until=null where room_id=r.id and status in (''queued'',''running'');',
 'update private.live_group_messages set image_status=''canceled'' where id in (select message_id from private.live_group_media_jobs where room_id=r.id and status in (''queued'',''running''));
 update private.live_group_media_jobs set status=''canceled'',lease=null,lease_until=null where room_id=r.id and status in (''queued'',''running'');');
 execute definition;
end $patch$;
notify pgrst,'reload schema';
