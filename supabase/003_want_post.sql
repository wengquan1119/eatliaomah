-- Lets "想去" remember which friend's post you saved it from.
-- Run once in Supabase > SQL Editor.
alter table public.stars add column if not exists review_id uuid references public.reviews(id) on delete set null;
