begin;
do $test$
declare ids uuid[]; settings jsonb; room jsonb; room_id uuid; other_id uuid; claim jsonb; job jsonb; page jsonb; result jsonb; image jsonb; msg_id uuid; photo_id uuid; archived integer; current_conversation uuid; n integer;
begin
 select array_agg(id) into ids from (select id from public.live_characters order by id limit 2)c;
 settings:=jsonb_build_object('name','사진·통화 회귀 검증','participantIds',to_jsonb(ids),'autoEnabled',true,'totalLimit',2,'perCharacterLimit',1);
 room:=private.live_group_transition('create',null,settings);room_id:=(room->>'id')::uuid;current_conversation:=(room->>'conversationId')::uuid;
 image:=jsonb_build_object('mimeType','image/jpeg','dataUrl','data:image/jpeg;base64,'||repeat('a',80));msg_id:=gen_random_uuid();
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',msg_id,'text','','image',image));
 page:=private.live_group_transition('read',room_id);
 if not (page->'messages'->0->>'hasImage')::boolean or page->'messages'->0 ? 'image' then raise exception 'image polling leak or empty-caption rejection';end if;
 if private.live_group_transition('media',room_id,jsonb_build_object('messageId',msg_id)) is distinct from image then raise exception 'uploaded media not available';end if;
 result:=private.live_group_transition('create',null,settings);other_id:=(result->>'id')::uuid;
 if private.live_group_transition('media',other_id,jsonb_build_object('messageId',msg_id)) is not null then raise exception 'cross-room media leak';end if;
 begin
  perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',gen_random_uuid(),'text','','image',jsonb_build_object('mimeType','image/svg+xml','dataUrl','javascript:bad')));
  raise exception 'malformed image accepted';
 exception when raise_exception then if sqlerrm='malformed image accepted' then raise;end if;end;
 claim:=private.live_group_transition('claim',room_id);
 result:=private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','이 사진은 어때?','photo',jsonb_build_object('text','새 셀카','scene','농구 후 체육복 셀카','context','방 공개 문맥')));
 job:=private.live_group_media_transition('claim',room_id);
 if job is null or private.live_group_media_transition('claim',room_id) is not null then raise exception 'photo lease not exclusive';end if;
 photo_id:=(job->>'message_id')::uuid;
 result:=private.live_group_media_transition('complete',room_id,jsonb_build_object('jobId',job->>'id','lease',job->>'lease','image',image,'album',jsonb_build_object('situation','농구 후 체육복 셀카','image',repeat('a',80),'tags',jsonb_build_array('농구','운동 끝','체육복','셀카','휴식'))));
 if not (result->>'saved')::boolean then raise exception 'photo completion failed';end if;
 if private.live_group_transition('media',room_id,jsonb_build_object('messageId',photo_id)) is distinct from image then raise exception 'generated media missing';end if;
 if private.live_group_media_transition('complete',room_id,jsonb_build_object('jobId',job->>'id','lease',job->>'lease','image',image)) is not null then raise exception 'duplicate image committed';end if;
 if not exists(select 1 from private.live_call_photos where id=photo_id and cardinality(tags)=5 and use_for='both') then raise exception 'auto album with five tags failed';end if;
 if (private.live_group_room_json(room_id)->>'turnsUsed')::integer<>1 then raise exception 'photo counted as extra chat turn';end if;
 -- Album images can also be read as the source of a later edit.
 claim:=private.live_group_transition('claim',room_id);
 -- The saved photo belongs to the first speaker, so directly attach it only to its own speaker's message.
 insert into private.live_group_messages(id,room_id,conversation_id,role,speaker_id,speaker_name,content,album_photo_id)
  select gen_random_uuid(),room_id,current_conversation,'assistant',character_id,'검증','예전 사진',id from private.live_call_photos where id=photo_id returning id into msg_id;
 if private.live_group_transition('media',room_id,jsonb_build_object('messageId',msg_id)) is null then raise exception 'album edit source missing';end if;
 -- A user interruption still rejects a stale text lease.
 perform private.live_group_transition('mode',room_id,'{"mode":"voice"}');
 if private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','이전 문자 초안')) is not null then raise exception 'mode switch retained stale lease';end if;
 if private.live_group_room_json(room_id)->>'mode'<>'voice' then raise exception 'voice mode not stored';end if;
 -- Reset archives history and prevents an in-flight photo from arriving in the fresh conversation.
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',gen_random_uuid(),'text','새 사진'));
 claim:=private.live_group_transition('claim',room_id);
 perform private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','잠깐만.','photo',jsonb_build_object('text','새 사진','scene','일상 셀카','context','공개 문맥')));
 job:=private.live_group_media_transition('claim',room_id);
 room:=private.live_group_transition('reset',room_id);
 if room->>'mode'<>'text' or room->>'conversationId'=current_conversation::text or (room->>'turnsUsed')::integer<>0 then raise exception 'conversation not reset';end if;
 page:=private.live_group_transition('read',room_id);
 if jsonb_array_length(page->'messages')<>0 then raise exception 'old conversation still in current history';end if;
 if not exists(select 1 from private.live_group_messages where conversation_id=current_conversation) then raise exception 'old history removed';end if;
 if private.live_group_media_transition('complete',room_id,jsonb_build_object('jobId',job->>'id','lease',job->>'lease','image',image)) is not null then raise exception 'old photo entered new conversation';end if;
 if private.live_group_transition('media',room_id,jsonb_build_object('messageId',photo_id)) is not null then raise exception 'old media leaked into new conversation';end if;
 begin perform public.live_group_media_work('invalid','claim');raise exception 'media auth bypass';exception when sqlstate '28000' then null;end;
 if has_function_privilege('anon','private.live_group_media_transition(text,uuid,jsonb)','execute') then raise exception 'private media worker exposed';end if;
end $test$;
rollback;
select 'passed: image-only uploads, private media, exclusive generation leases, idempotency, automatic five-tag album, quota preservation, voice mode, archived reset and stale-image rejection; fixtures rolled back' verification;
