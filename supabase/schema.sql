-- eatliaomah database setup
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run once on a fresh project.

-- ============ helpers ============
create extension if not exists pgcrypto;

-- Private settings (invite code). No policies = nobody can read it through the API.
create table public.app_config (
  id boolean primary key default true check (id),
  invite_code text not null
);
alter table public.app_config enable row level security;
insert into public.app_config (invite_code) values ('eatliaomah2026');  -- change later from the Admin page

-- ============ profiles ============
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_.]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 30),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

create policy "profiles readable by members" on public.profiles for select to authenticated using (true);
create policy "update own profile or admin" on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());
revoke update on public.profiles from authenticated, anon;
grant update (display_name) on public.profiles to authenticated;

-- New sign-up: check invite code + username, create profile. First user becomes admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_code text := new.raw_user_meta_data->>'invite_code';
  v_user text := lower(trim(coalesce(new.raw_user_meta_data->>'username', '')));
  v_name text := trim(coalesce(new.raw_user_meta_data->>'display_name', ''));
begin
  if v_code is null or v_code <> (select invite_code from public.app_config) then
    raise exception 'INVALID_INVITE_CODE';
  end if;
  if v_user !~ '^[a-z0-9_.]{3,20}$' then raise exception 'INVALID_USERNAME'; end if;
  if v_name = '' then v_name := v_user; end if;
  insert into public.profiles (id, username, display_name, is_admin)
  values (new.id, v_user, left(v_name, 30), not exists (select 1 from public.profiles));
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Friendly checks before sign-up (returns 'ok', 'bad_code', 'bad_username' or 'username_taken').
create or replace function public.signup_precheck(p_username text, p_code text) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if p_code is null or p_code <> (select invite_code from public.app_config) then return 'bad_code'; end if;
  if lower(trim(p_username)) !~ '^[a-z0-9_.]{3,20}$' then return 'bad_username'; end if;
  if exists (select 1 from public.profiles where username = lower(trim(p_username))) then return 'username_taken'; end if;
  return 'ok';
end $$;

-- Log in with username: look up the email for a username.
create or replace function public.email_for_username(p_username text) returns text
language sql stable security definer set search_path = public as $$
  select u.email from auth.users u join public.profiles p on p.id = u.id
  where p.username = lower(trim(p_username));
$$;

-- Admin: read and change invite code.
create or replace function public.get_invite_code() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  return (select invite_code from public.app_config);
end $$;

create or replace function public.set_invite_code(p_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if char_length(trim(p_code)) < 4 then raise exception 'CODE_TOO_SHORT'; end if;
  update public.app_config set invite_code = trim(p_code);
end $$;

-- Admin: make another member admin (or remove).
create or replace function public.set_admin(p_user uuid, p_admin boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if p_user = auth.uid() and not p_admin then raise exception 'CANNOT_REMOVE_SELF'; end if;
  update public.profiles set is_admin = p_admin where id = p_user;
end $$;

revoke execute on function public.get_invite_code(), public.set_invite_code(text), public.set_admin(uuid, boolean) from anon;
grant execute on function public.signup_precheck(text, text), public.email_for_username(text) to anon, authenticated;

-- ============ restaurants ============
create table public.restaurants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  area text check (char_length(area) <= 150),
  map_url text check (map_url is null or map_url ~ '^https://'),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  created_by uuid not null default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index restaurants_name_area on public.restaurants (lower(name), lower(coalesce(area, '')));
alter table public.restaurants enable row level security;
create policy "restaurants readable" on public.restaurants for select to authenticated using (true);
create policy "members add restaurants" on public.restaurants for insert to authenticated with check (created_by = auth.uid());
-- Any member can fix a restaurant's location/link (shared info); only admin deletes.
create policy "members update restaurants" on public.restaurants for update to authenticated using (true) with check (true);
create policy "admin deletes restaurants" on public.restaurants for delete to authenticated using (public.is_admin());

-- ============ reviews ============
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  visited_on date not null,
  rating numeric(2,1) not null check (rating >= 0.5 and rating <= 5 and rating * 2 = floor(rating * 2)),
  dishes text check (char_length(dishes) <= 300),
  notes text check (char_length(notes) <= 5000),
  price_per_person numeric(8,2) check (price_per_person >= 0),
  revisit text check (revisit in ('yes', 'maybe', 'no')),
  reservation text check (reservation in ('required', 'not_needed', 'not_accepted', 'no_weekend')),
  cuisine text check (char_length(cuisine) <= 30),
  venue text check (char_length(venue) <= 30),
  halal text check (halal in ('halal', 'no_pork', 'non_halal')),
  photos text[] not null default '{}' check (cardinality(photos) <= 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index reviews_restaurant on public.reviews (restaurant_id);
create index reviews_visited on public.reviews (visited_on desc);
alter table public.reviews enable row level security;
create policy "reviews readable" on public.reviews for select to authenticated using (true);
create policy "write own review" on public.reviews for insert to authenticated with check (author_id = auth.uid());
create policy "edit own review or admin" on public.reviews for update to authenticated
  using (author_id = auth.uid() or public.is_admin()) with check (author_id = auth.uid() or public.is_admin());
create policy "delete own review or admin" on public.reviews for delete to authenticated
  using (author_id = auth.uid() or public.is_admin());

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger reviews_touch before update on public.reviews for each row execute function public.touch_updated_at();

-- ============ likes ============
create table public.likes (
  review_id uuid not null references public.reviews(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (review_id, user_id)
);
alter table public.likes enable row level security;
create policy "likes readable" on public.likes for select to authenticated using (true);
create policy "like as self" on public.likes for insert to authenticated with check (user_id = auth.uid());
create policy "unlike own" on public.likes for delete to authenticated using (user_id = auth.uid());

-- ============ comments ============
create table public.comments (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index comments_review on public.comments (review_id, created_at);
alter table public.comments enable row level security;
create policy "comments readable" on public.comments for select to authenticated using (true);
create policy "comment as self" on public.comments for insert to authenticated with check (author_id = auth.uid());
create policy "edit own comment" on public.comments for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "delete own comment or admin" on public.comments for delete to authenticated using (author_id = auth.uid() or public.is_admin());

-- ============ want-to-go (starred restaurants) ============
create table public.stars (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  review_id uuid references public.reviews(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, restaurant_id)
);
alter table public.stars enable row level security;
create policy "stars readable" on public.stars for select to authenticated using (true);
create policy "star as self" on public.stars for insert to authenticated with check (user_id = auth.uid());
create policy "unstar own" on public.stars for delete to authenticated using (user_id = auth.uid());

-- ============ photo storage ============
-- Private bucket: only logged-in members can see photos. Each person uploads into a folder named by their user id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

create policy "members view photos" on storage.objects for select to authenticated
  using (bucket_id = 'photos');
create policy "upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "delete own photos or admin" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- ============ API access ============
-- Explicit grants, so this works even when "Grant API access to new tables automatically" is off.
-- Row Level Security policies above still decide which rows each person can see or change.
grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.restaurants, public.reviews, public.likes, public.comments, public.stars to authenticated;
grant update (display_name) on public.profiles to authenticated;
grant insert, update, delete on public.restaurants, public.reviews, public.comments to authenticated;
grant insert, delete on public.likes, public.stars to authenticated;
grant execute on function public.signup_precheck(text, text), public.email_for_username(text) to anon, authenticated;
grant execute on function public.is_admin(), public.get_invite_code(), public.set_invite_code(text), public.set_admin(uuid, boolean) to authenticated;
