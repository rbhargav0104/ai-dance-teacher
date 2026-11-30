-- Run once in the Supabase SQL editor. Creates the PRIVATE media bucket the API uses over the S3 API.
-- No storage.objects policies are added on purpose: browsers never talk to Storage directly; the API
-- streams media to the owner through short-lived signed links of its own (docs/MASTER_PROMPT.md, privacy).
insert into storage.buckets (id, name, public, file_size_limit)
values ('dance-media', 'dance-media', false, 262144000)
on conflict (id) do update set public = false;

-- Check: must return exactly one row with public = false.
select id, public from storage.buckets where id = 'dance-media';
