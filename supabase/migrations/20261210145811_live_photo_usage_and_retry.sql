-- Count retained chat records at the same Seoul midnight as the personal generation quota.
create function private.live_photo_usage_today() returns jsonb
language sql stable set search_path = '' as $$
 with day as (
   select date_trunc('day',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' as starts
 ), bounds as (
   select starts, (extract(epoch from starts)*1000)::bigint as ms from day
 )
 select jsonb_build_object(
   'image_used_today',(select count(*) from private.live_image_jobs where created_at >= b.starts),
   'group_image_used_today',(select count(*) from private.live_group_media_jobs where created_at >= b.starts),
   'album_sent_today',(select count(*) from private.live_message_events
      where message->>'role'='assistant' and nullif(message->>'albumPhotoId','') is not null
        and case when message->>'ts' ~ '^[0-9]{1,16}$' then (message->>'ts')::bigint end >= b.ms)
     + (select count(*) from private.live_group_messages
        where role='assistant' and album_photo_id is not null and ts >= b.ms)
 ) from bounds b;
$$;
revoke all on function private.live_photo_usage_today() from public,anon,authenticated;

do $patch$
declare
 definition text := pg_get_functiondef('public.live_data_work(text,text,uuid,jsonb)'::regprocedure);
 old_usage constant text := $old$jsonb_build_object('image_used_today',(select count(*) from private.live_image_jobs where created_at>=date_trunc('day',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul'))$old$;
begin
 if strpos(definition,old_usage)=0 then raise exception 'unexpected settings aggregate'; end if;
 execute replace(definition,old_usage,'private.live_photo_usage_today()');
end $patch$;

-- A fallback chat reply can be delivered successfully while the image job remains retryable.
-- A successful retry appends its own image after that reply. Repeated failures reuse the existing reply.
do $patch$
declare
 definition text := pg_get_functiondef('public.live_image_work(text,text,uuid,uuid,jsonb)'::regprocedure);
 original text;
 change_to text;
begin
 for original,change_to in select * from (values
   ($old$then 'reply:'||j.id else j.id::text end$old$,
    $new$then case when action='complete' and j.message_id is not null then 'photo:'||j.id else 'reply:'||j.id end else j.id::text end$new$),
   ($old$perform public.live_sync_history(server_token,'append',j.character_id,j.epoch,jsonb_build_array(msg));$old$,
    $new$if action='complete' or j.message_id is null then
       perform public.live_sync_history(server_token,'append',j.character_id,j.epoch,jsonb_build_array(msg));
     end if;$new$),
   ($old$set status='complete',message_id=msg->>'id',lease=null,lease_until=null,error=''$old$,
    $new$set status=case when action='fail' then 'failed' else 'complete' end,
       message_id=msg->>'id',lease=null,lease_until=null,
       error=case when action='fail' then left(coalesce(data->>'error','사진을 만들지 못했어.'),300) else '' end$new$),
   ($old$where id=target_job and status='failed' and attempts<3 returning$old$,
    $new$where id=target_job and status='failed' and attempts<3 and exists (
       select 1 from private.live_chat_history hist where hist.character_id=live_image_jobs.character_id and hist.epoch=live_image_jobs.epoch
     ) returning$new$),
   ($old$where character_id=target_character and (status<>'complete'$old$,
    $new$where character_id=target_character and epoch=(select hist.epoch from private.live_chat_history hist where hist.character_id=target_character)
       and (status<>'complete'$new$)
 ) as changes(original,change_to)
 loop
   if strpos(definition,original)=0 then raise exception 'unexpected image job function'; end if;
   definition := replace(definition,original,change_to);
 end loop;
 execute definition;
end $patch$;

-- Recover only confirmed, text-only fallbacks from the current conversation.
update private.live_image_jobs j
set status='failed',error='사진을 만들지 못했어.'
from private.live_chat_history h, private.live_message_events e
where j.status='complete' and j.message_id='reply:'||j.id and j.payload->>'fallbackText'<>''
 and h.character_id=j.character_id and h.epoch=j.epoch
 and e.character_id=j.character_id and e.epoch=j.epoch and e.message_id=j.message_id
 and e.message->>'role'='assistant' and e.message->>'content'=left(j.payload->>'fallbackText',1500)
 and not exists(select 1 from private.live_media m where m.character_id=j.character_id and m.message_id=j.message_id);
