begin;
do $test$
declare h private.live_chat_history%rowtype; job_id uuid:=gen_random_uuid();
begin
 if private.live_text_reply_delay(gen_random_uuid(),'reply',3600)<>0 then raise exception 'ordinary reply artificially delayed';end if;
 if private.live_text_reply_delay(gen_random_uuid(),'return',120)<>120 then raise exception 'planned return time changed';end if;
 if private.live_reply_retry_seconds(1)<>3 or private.live_reply_retry_seconds(2)<>6 then raise exception 'quick retries missing';end if;
 if private.live_reply_retry_seconds(1,60)<>60 or private.live_reply_retry_seconds(1,9999)<>300 then raise exception 'provider backoff not preserved or unbounded';end if;
 select * into h from private.live_chat_history limit 1;
 if not found then raise exception 'existing history required';end if;
 insert into private.live_reply_jobs(id,character_id,epoch,status,due_at) values(job_id,h.character_id,h.epoch,'queued',clock_timestamp()-interval '1 second');
 if private.live_reply_pending_id(job_id) is distinct from job_id then raise exception 'due retry not discoverable';end if;
 update private.live_reply_jobs set due_at=clock_timestamp()+interval '1 minute' where id=job_id;
 if private.live_reply_pending_id(job_id) is not null then raise exception 'backoff bypassed';end if;
 update private.live_reply_jobs set due_at=clock_timestamp()-interval '1 second',status='generating',attempts=1,lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '1 minute' where id=job_id;
 if private.live_reply_pending_id(job_id) is not null then raise exception 'active generation duplicated';end if;
 update private.live_reply_jobs set lease_until=clock_timestamp()-interval '1 second' where id=job_id;
 if private.live_reply_pending_id(job_id) is distinct from job_id then raise exception 'abandoned generation not recoverable';end if;
 update private.live_reply_jobs set attempts=3 where id=job_id;
 if private.live_reply_pending_id(job_id) is not null then raise exception 'retry cap exceeded';end if;
 update private.live_reply_jobs set attempts=1,epoch=gen_random_uuid() where id=job_id;
 if private.live_reply_pending_id(job_id) is not null then raise exception 'old conversation recovered';end if;
 if has_function_privilege('anon','private.live_reply_pending_id(uuid)','execute') then raise exception 'private pending work exposed';end if;
end $test$;
rollback;
select 'passed: immediate ordinary replies, planned return times, bounded quick retries and provider backoff, active leases, stale epochs and retry caps; fixtures rolled back' verification;
