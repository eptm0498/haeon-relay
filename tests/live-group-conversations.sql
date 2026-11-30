begin;
do $test$
declare ids uuid[]; settings jsonb; room jsonb; room_id uuid; claim jsonb; stale jsonb; message_id uuid; result jsonb; n integer;
begin
 select array_agg(id) into ids from (select id from public.live_characters order by id limit 2)c;
 if cardinality(ids)<>2 then raise exception 'two existing characters required';end if;
 settings:=jsonb_build_object('name','그룹 회귀 검증','participantIds',to_jsonb(ids),'autoEnabled',false,'totalLimit',20,'perCharacterLimit',20);
 room:=private.live_group_transition('create',null,settings);room_id:=(room->>'id')::uuid;
 if (room->>'active')::boolean then raise exception 'automatic conversation enabled by default';end if;
 message_id:=gen_random_uuid();
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',message_id,'text','둘 다 안녕'));
 claim:=private.live_group_transition('claim',room_id);
 if claim is null or private.live_group_transition('claim',room_id) is not null then raise exception 'exclusive lease failed';end if;
 result:=private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','안녕.'));
 if (result->>'turnsUsed')::integer<>1 then raise exception 'first speaker not counted';end if;
 if private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','중복')) is not null then raise exception 'duplicate reply accepted';end if;
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',message_id,'text','둘 다 안녕'));
 if (private.live_group_room_json(room_id)->>'turnsUsed')::integer<>1 then raise exception 'duplicate user request reset budget';end if;
 claim:=private.live_group_transition('claim',room_id);
 perform private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','나도 안녕.'));
 if private.live_group_transition('claim',room_id) is not null then raise exception 'auto-off exceeded one reply per character';end if;
 if (private.live_group_room_json(room_id)->>'turnsUsed')::integer<>2 then raise exception 'auto-off missed a participant';end if;

 settings:=settings||'{"autoEnabled":true,"totalLimit":3,"perCharacterLimit":20}'::jsonb;
 room:=private.live_group_transition('create',null,settings);room_id:=(room->>'id')::uuid;n:=0;
 loop
   claim:=private.live_group_transition('claim',room_id);exit when claim is null;
   result:=private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','대화를 이어가.'));n:=n+1;
   if n>3 then raise exception 'total limit exceeded';end if;
 end loop;
 if n<>3 or (private.live_group_room_json(room_id)->>'active')::boolean then raise exception 'total limit did not stop room';end if;

 settings:=settings||'{"totalLimit":20,"perCharacterLimit":2}'::jsonb;
 room:=private.live_group_transition('create',null,settings);room_id:=(room->>'id')::uuid;n:=0;
 loop
   claim:=private.live_group_transition('claim',room_id);exit when claim is null;
   result:=private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','내 생각은 이래.'));n:=n+1;
   if n>4 then raise exception 'individual limit exceeded';end if;
 end loop;
 if n<>4 or exists(select 1 from jsonb_each_text(result->'counts') where value::integer<>2) then raise exception 'individual quotas not enforced';end if;
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',gen_random_uuid(),'text','새 이야기 하자'));
 stale:=private.live_group_transition('claim',room_id);
 perform private.live_group_transition('send',room_id,jsonb_build_object('messageId',gen_random_uuid(),'text','잠깐, 내가 먼저 말할게'));
 if private.live_group_transition('commit',room_id,stale||jsonb_build_object('text','오래된 답')) is not null then raise exception 'stale reply after user interruption';end if;
 claim:=private.live_group_transition('claim',room_id);
 perform private.live_group_transition('pause',room_id);
 if private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','멈춘 뒤 답')) is not null then raise exception 'paused room committed';end if;
 if private.live_group_transition('claim',room_id) is not null then raise exception 'paused room generated';end if;
 room:=private.live_group_transition('start',room_id);
 claim:=private.live_group_transition('claim',room_id);
 result:=private.live_group_transition('commit',room_id,claim||jsonb_build_object('text','다시 시작해.'));
 stale:=private.live_group_transition('claim',room_id);
 result:=private.live_group_transition('save',room_id,settings||jsonb_build_object('totalLimit',1,'version',(room->>'version')::integer));
 if private.live_group_transition('commit',room_id,stale||jsonb_build_object('text','수정 전 답')) is not null then raise exception 'settings change did not invalidate draft';end if;
 if private.live_group_transition('claim',room_id) is not null then raise exception 'lowered quota ignored';end if;
 begin
   perform private.live_group_transition('save',room_id,settings||jsonb_build_object('version',0));
   raise exception 'version conflict not rejected';
 exception when raise_exception then if sqlerrm<>'VERSION_CONFLICT' then raise;end if;end;
 begin
   perform private.live_group_transition('create',null,settings||jsonb_build_object('participantIds',jsonb_build_array(ids[1],ids[1])));
   raise exception 'duplicate members accepted';
 exception when sqlstate '22023' then null;end;
 begin
   perform public.live_group_work('invalid','list');raise exception 'missing authorization';
 exception when sqlstate '28000' then null;end;
 if has_function_privilege('anon','private.live_group_transition(text,uuid,jsonb)','execute') then raise exception 'private transition exposed';end if;
end $test$;
rollback;
select 'passed: membership, automatic-off, total and individual caps, exclusive leases, retries, interruptions, pause, settings conflicts and authentication; fixtures rolled back' verification;
