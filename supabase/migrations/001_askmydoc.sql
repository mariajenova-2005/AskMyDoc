-- AskMyDoc database setup. Run this once in the Supabase SQL Editor
-- (only needed if you use your own Supabase project).

create extension if not exists pg_trgm with schema extensions;

-- Each browser gets a random "library key" (sent as the x-library-key header).
-- Every row stores it, and row level security only shows rows whose key matches.
create or replace function public.amd_key() returns text
language sql stable set search_path = '' as $$
  select coalesce((nullif(current_setting('request.headers', true), '')::json ->> 'x-library-key'), '')
$$;

create table public.amd_documents (
  id uuid primary key default gen_random_uuid(),
  library_key text not null default public.amd_key(),
  name text not null check (length(name) between 1 and 200),
  sections jsonb not null default '[]'::jsonb,
  sentence_count int not null default 0,
  explored int[] not null default '{}',
  created_at timestamptz not null default now()
);

create table public.amd_sentences (
  doc_id uuid not null references public.amd_documents(id) on delete cascade,
  library_key text not null default public.amd_key(),
  n int not null,
  section int not null,
  text text not null,
  tsv tsvector generated always as (to_tsvector('english', text)) stored,
  primary key (doc_id, n)
);
create index amd_sentences_tsv_idx on public.amd_sentences using gin (tsv);
create index amd_sentences_trgm_idx on public.amd_sentences using gin (text extensions.gin_trgm_ops);

create table public.amd_messages (
  id bigint generated always as identity primary key,
  doc_id uuid not null references public.amd_documents(id) on delete cascade,
  library_key text not null default public.amd_key(),
  role text not null check (role in ('user', 'bot')),
  content jsonb not null,
  created_at timestamptz not null default now()
);
create index amd_messages_doc_idx on public.amd_messages (doc_id, id);
create index amd_documents_key_idx on public.amd_documents (library_key, created_at desc);

alter table public.amd_documents enable row level security;
alter table public.amd_sentences enable row level security;
alter table public.amd_messages enable row level security;

create policy "own library" on public.amd_documents for all to anon, authenticated
  using (library_key = (select public.amd_key()) and length(library_key) >= 32)
  with check (library_key = (select public.amd_key()) and length(library_key) >= 32);
create policy "own library" on public.amd_sentences for all to anon, authenticated
  using (library_key = (select public.amd_key()) and length(library_key) >= 32)
  with check (library_key = (select public.amd_key()) and length(library_key) >= 32);
create policy "own library" on public.amd_messages for all to anon, authenticated
  using (library_key = (select public.amd_key()) and length(library_key) >= 32)
  with check (library_key = (select public.amd_key()) and length(library_key) >= 32);

grant select, insert, update, delete on public.amd_documents, public.amd_sentences, public.amd_messages to anon, authenticated;
grant usage on sequence public.amd_messages_id_seq to anon, authenticated;

-- Hybrid search inside Postgres: full-text ranking + trigram similarity,
-- merged with Reciprocal Rank Fusion. Runs with the caller's rights, so RLS applies.
create or replace function public.amd_search(p_doc uuid, p_q text, p_k int default 8)
returns table (n int, section int, text text, score double precision)
language sql stable security invoker set search_path = public, extensions as $$
  with q as (
    select nullif(replace(plainto_tsquery('english', p_q)::text, '&', '|'), '')::tsquery as tq
  ),
  f as (
    select s.n, row_number() over (order by ts_rank_cd(s.tsv, q.tq, 32) desc) as rk
    from public.amd_sentences s, q
    where s.doc_id = p_doc and q.tq is not null and s.tsv @@ q.tq
    limit 50
  ),
  t as (
    select x.n, row_number() over (order by x.w desc) as rk
    from (select s.n, word_similarity(p_q, s.text) as w
          from public.amd_sentences s where s.doc_id = p_doc
          order by w desc limit 50) x
    where x.w > 0.15
  )
  select s.n, s.section, s.text,
         coalesce(1.0 / (60 + f.rk), 0) + coalesce(0.8 / (60 + t.rk), 0) as score
  from public.amd_sentences s
  left join f on f.n = s.n
  left join t on t.n = s.n
  where s.doc_id = p_doc and (f.n is not null or t.n is not null)
  order by score desc
  limit least(greatest(p_k, 1), 20)
$$;
grant execute on function public.amd_search(uuid, text, int) to anon, authenticated;
grant execute on function public.amd_key() to anon, authenticated;
