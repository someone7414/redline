-- Redline: database, storage and security rules.
-- Run this whole file once in Supabase -> SQL Editor -> New query -> Run.
-- It is safe to run again: it drops and recreates functions and policies,
-- and only creates tables that do not exist yet.

set client_min_messages = warning;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables

create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  school       text check (char_length(school) <= 60),
  is_admin     boolean not null default false,
  created_at   timestamptz not null default now()
);

create table if not exists public.designs (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title         text not null check (char_length(title) between 3 and 120),
  description   text not null default '' check (char_length(description) <= 4000),
  ask           text not null default '' check (char_length(ask) <= 600),
  course        text not null default '' check (char_length(course) <= 80),
  process       text not null default 'other'
                check (process in ('fdm','sla','cnc','sheet','casting','molding','other')),
  material      text not null default '' check (char_length(material) <= 60),
  file_path     text not null check (char_length(file_path) <= 300),
  file_name     text not null check (char_length(file_name) <= 200),
  file_type     text not null check (file_type in ('stl','step','pdf')),
  file_size     integer not null check (file_size > 0 and file_size <= 20971520),
  visibility    text not null default 'public' check (visibility in ('public','unlisted')),
  review_count  integer not null default 0,
  comment_count integer not null default 0,
  report_count  integer not null default 0,
  hidden        boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists designs_queue_idx on public.designs (review_count, created_at) where visibility = 'public' and not hidden;
create index if not exists designs_owner_idx on public.designs (owner);

create table if not exists public.comments (
  id           uuid primary key default gen_random_uuid(),
  design_id    uuid not null references public.designs(id) on delete cascade,
  author       uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  parent_id    uuid references public.comments(id) on delete cascade,
  body         text not null check (char_length(body) between 1 and 4000),
  -- 3D pin: {"k":"3d","p":[x,y,z],"n":[x,y,z]}   PDF pin: {"k":"pdf","page":1,"x":0.42,"y":0.17}
  pin          jsonb check (pin is null or (jsonb_typeof(pin) = 'object' and pg_column_size(pin) < 400)),
  report_count integer not null default 0,
  hidden       boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists comments_design_idx on public.comments (design_id, created_at);

create table if not exists public.reviews (
  id           uuid primary key default gen_random_uuid(),
  design_id    uuid not null references public.designs(id) on delete cascade,
  reviewer     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  s_mfg        smallint not null check (s_mfg between 1 and 5),   -- manufacturability
  s_tol        smallint check (s_tol between 1 and 5),            -- tolerances and fits (null = not applicable)
  s_drw        smallint check (s_drw between 1 and 5),            -- drawing standards (null = not applicable)
  s_int        smallint not null check (s_int between 1 and 5),   -- design intent
  strengths    text not null default '' check (char_length(strengths) <= 2000),
  improve      text not null check (char_length(improve) between 30 and 4000),
  thanked      boolean not null default false,
  report_count integer not null default 0,
  hidden       boolean not null default false,
  created_at   timestamptz not null default now(),
  unique (design_id, reviewer)
);
create index if not exists reviews_reviewer_idx on public.reviews (reviewer);

create table if not exists public.reports (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('design','comment','review')),
  target     uuid not null,
  reporter   uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  reason     text not null check (reason in ('spam','plagiarism','offensive','other')),
  note       text not null default '' check (char_length(note) <= 500),
  resolved   boolean not null default false,
  created_at timestamptz not null default now(),
  unique (kind, target, reporter)
);

-- ---------------------------------------------------------------- helpers

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false);
$$;

-- A design can be read and commented on by anyone who knows its id (that is
-- what "link-only" means), unless it has been hidden by reports.
create or replace function public.design_open(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from designs where id = p_id and not hidden);
$$;

create or replace function public.design_owner(p_id uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select owner from designs where id = p_id;
$$;

-- Give one, get one: each design you post needs one review you wrote first.
-- If there is nothing left for you to review, you may post anyway.
create or replace function public.can_post() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    (select count(*) from reviews where reviewer = auth.uid() and not hidden)
      > (select count(*) from designs where owner = auth.uid())
    or not exists (
      select 1 from designs d
      where d.owner <> auth.uid() and d.visibility = 'public' and not d.hidden
        and not exists (select 1 from reviews r where r.design_id = d.id and r.reviewer = auth.uid())
    )
  );
$$;

-- ---------------------------------------------------------------- triggers

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'name'), ''),
    'Engineer ' || upper(left(replace(new.id::text, '-', ''), 4))), 40))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.bump_counts() returns trigger
language plpgsql security definer set search_path = public as $$
declare d uuid := coalesce(new.design_id, old.design_id);
begin
  if tg_table_name = 'reviews' then
    update designs set review_count = (select count(*) from reviews where design_id = d and not hidden) where id = d;
  else
    update designs set comment_count = (select count(*) from comments where design_id = d and not hidden) where id = d;
  end if;
  return null;
end $$;
drop trigger if exists reviews_count on public.reviews;
create trigger reviews_count after insert or delete or update of hidden on public.reviews
  for each row execute function public.bump_counts();
drop trigger if exists comments_count on public.comments;
create trigger comments_count after insert or delete or update of hidden on public.comments
  for each row execute function public.bump_counts();

-- Three reports from different people hide the item until the admin looks.
create or replace function public.on_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  select count(*) into n from reports where kind = new.kind and target = new.target and not resolved;
  if new.kind = 'design' then
    update designs  set report_count = n, hidden = hidden or n >= 3 where id = new.target;
  elsif new.kind = 'comment' then
    update comments set report_count = n, hidden = hidden or n >= 3 where id = new.target;
  else
    update reviews  set report_count = n, hidden = hidden or n >= 3 where id = new.target;
  end if;
  return null;
end $$;
drop trigger if exists reports_after on public.reports;
create trigger reports_after after insert on public.reports
  for each row execute function public.on_report();

-- ---------------------------------------------------------------- row level security

alter table public.profiles enable row level security;
alter table public.designs  enable row level security;
alter table public.comments enable row level security;
alter table public.reviews  enable row level security;
alter table public.reports  enable row level security;

-- Only these columns can be written by signed-in users. Counters, hidden and
-- is_admin are changed by triggers and admin functions only.
revoke insert, update on public.profiles, public.designs, public.comments, public.reviews, public.reports from anon, authenticated;
grant update (display_name, school) on public.profiles to authenticated;
grant insert (id, title, description, ask, course, process, material, file_path, file_name, file_type, file_size, visibility)
  on public.designs to authenticated;
grant update (title, description, ask, course, process, material, visibility) on public.designs to authenticated;
grant insert (design_id, parent_id, body, pin) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
grant insert (design_id, s_mfg, s_tol, s_drw, s_int, strengths, improve) on public.reviews to authenticated;
grant insert (kind, target, reason, note) on public.reports to authenticated;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select using (true);
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists designs_read on public.designs;
create policy designs_read on public.designs for select
  using ((visibility = 'public' and not hidden) or owner = auth.uid() or public.is_admin());
drop policy if exists designs_insert on public.designs;
create policy designs_insert on public.designs for insert to authenticated
  with check (owner = auth.uid() and public.can_post()
              and file_path like auth.uid()::text || '/' || id::text || '/%');
drop policy if exists designs_update on public.designs;
create policy designs_update on public.designs for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists designs_delete on public.designs;
create policy designs_delete on public.designs for delete to authenticated
  using (owner = auth.uid() or public.is_admin());

-- Comments and reviews are read through design_bundle() below, so that
-- link-only designs are not listable. Direct reads: your own, or admin.
drop policy if exists comments_read on public.comments;
create policy comments_read on public.comments for select to authenticated
  using (author = auth.uid() or public.is_admin());
drop policy if exists comments_insert on public.comments;
create policy comments_insert on public.comments for insert to authenticated
  with check (author = auth.uid() and public.design_open(design_id));
drop policy if exists comments_update on public.comments;
create policy comments_update on public.comments for update to authenticated
  using (author = auth.uid()) with check (author = auth.uid());
drop policy if exists comments_delete on public.comments;
create policy comments_delete on public.comments for delete to authenticated
  using (author = auth.uid() or public.is_admin());

drop policy if exists reviews_read on public.reviews;
create policy reviews_read on public.reviews for select to authenticated
  using (reviewer = auth.uid() or public.is_admin());
drop policy if exists reviews_insert on public.reviews;
create policy reviews_insert on public.reviews for insert to authenticated
  with check (reviewer = auth.uid() and public.design_open(design_id)
              and public.design_owner(design_id) <> auth.uid());
drop policy if exists reviews_delete on public.reviews;
create policy reviews_delete on public.reviews for delete to authenticated
  using (reviewer = auth.uid() or public.is_admin());

drop policy if exists reports_read on public.reports;
create policy reports_read on public.reports for select to authenticated
  using (reporter = auth.uid() or public.is_admin());
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (reporter = auth.uid());

-- ---------------------------------------------------------------- read functions

-- Everything the design page needs, in one call. Returns null if the design
-- does not exist, or is hidden and you are not its owner or the admin.
create or replace function public.design_bundle(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d designs; me uuid := auth.uid(); adm boolean := public.is_admin();
begin
  select * into d from designs where id = p_id;
  if not found or (d.hidden and d.owner is distinct from me and not adm) then
    return null;
  end if;
  return jsonb_build_object(
    'design', to_jsonb(d) || jsonb_build_object('author_name', (select display_name from profiles where id = d.owner)),
    'comments', coalesce((
      select jsonb_agg(to_jsonb(c) || jsonb_build_object('author_name', p.display_name) order by c.created_at)
      from comments c join profiles p on p.id = c.author
      where c.design_id = p_id and (not c.hidden or c.author = me or adm)), '[]'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(to_jsonb(r) || jsonb_build_object('reviewer_name', p.display_name) order by r.created_at desc)
      from reviews r join profiles p on p.id = r.reviewer
      where r.design_id = p_id and (not r.hidden or r.reviewer = me or adm)), '[]'::jsonb)
  );
end $$;

-- The designs you could review next, fewest reviews first.
create or replace function public.review_queue(p_limit integer default 12) returns setof jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(d) || jsonb_build_object('author_name', p.display_name)
  from designs d join profiles p on p.id = d.owner
  where d.visibility = 'public' and not d.hidden
    and d.owner is distinct from auth.uid()
    and not exists (select 1 from reviews r where r.design_id = d.id and r.reviewer = auth.uid())
  order by d.review_count asc, d.created_at asc
  limit least(greatest(p_limit, 1), 50);
$$;

create or replace function public.my_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'reviews', (select count(*) from reviews where reviewer = auth.uid() and not hidden),
    'designs', (select count(*) from designs where owner = auth.uid()),
    'thanks',  (select count(*) from reviews where reviewer = auth.uid() and thanked),
    'can_post', public.can_post(),
    'is_admin', public.is_admin());
$$;

create or replace function public.site_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'designs', (select count(*) from designs where visibility = 'public' and not hidden),
    'reviews', (select count(*) from reviews where not hidden),
    'people',  (select count(*) from profiles));
$$;

-- ---------------------------------------------------------------- write functions

-- The designer thanks a reviewer for a useful review.
create or replace function public.thank_review(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update reviews r set thanked = true
  where r.id = p_id and public.design_owner(r.design_id) = auth.uid();
end $$;

-- ---------------------------------------------------------------- admin functions

create or replace function public.admin_reports() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  return coalesce((
    select jsonb_agg(x order by x->>'last' desc) from (
      select jsonb_build_object(
        'kind', r.kind, 'target', r.target, 'count', count(*), 'last', max(r.created_at),
        'reasons', jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'by', p.display_name)),
        'design_id', case r.kind when 'design' then r.target
                       when 'comment' then (select design_id from comments where id = r.target)
                       else (select design_id from reviews where id = r.target) end,
        'preview', case r.kind when 'design' then (select title from designs where id = r.target)
                     when 'comment' then (select left(body, 280) from comments where id = r.target)
                     else (select left(improve, 280) from reviews where id = r.target) end,
        'hidden', case r.kind when 'design' then (select hidden from designs where id = r.target)
                    when 'comment' then (select hidden from comments where id = r.target)
                    else (select hidden from reviews where id = r.target) end) as x
      from reports r join profiles p on p.id = r.reporter
      where not r.resolved
      group by r.kind, r.target) s), '[]'::jsonb);
end $$;

-- Keep or remove a reported item. p_action: 'restore' (unhide, clear reports),
-- 'hide' (hide, clear reports), 'delete' (delete the item).
create or replace function public.admin_act(p_kind text, p_target uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_action = 'delete' then
    if p_kind = 'design' then delete from designs where id = p_target;
    elsif p_kind = 'comment' then delete from comments where id = p_target;
    else delete from reviews where id = p_target; end if;
  else
    if p_kind = 'design' then update designs set hidden = (p_action = 'hide'), report_count = 0 where id = p_target;
    elsif p_kind = 'comment' then update comments set hidden = (p_action = 'hide'), report_count = 0 where id = p_target;
    else update reviews set hidden = (p_action = 'hide'), report_count = 0 where id = p_target; end if;
  end if;
  update reports set resolved = true where kind = p_kind and target = p_target;
end $$;

revoke execute on function public.admin_reports() from anon;
revoke execute on function public.admin_act(text, uuid, text) from anon;
revoke execute on function public.thank_review(uuid) from anon;

-- ---------------------------------------------------------------- storage

-- Public bucket: a file can be downloaded by anyone who knows its full path,
-- which contains the design's random id. Nobody can list the bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('designs', 'designs', true, 20971520, array['application/octet-stream', 'application/pdf'])
on conflict (id) do update set public = true, file_size_limit = 20971520,
  allowed_mime_types = array['application/octet-stream', 'application/pdf'];

drop policy if exists "redline upload own folder" on storage.objects;
create policy "redline upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'designs' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "redline read own folder" on storage.objects;
create policy "redline read own folder" on storage.objects for select to authenticated
  using (bucket_id = 'designs' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "redline delete own files" on storage.objects;
create policy "redline delete own files" on storage.objects for delete to authenticated
  using (bucket_id = 'designs' and (storage.foldername(name))[1] = auth.uid()::text);
