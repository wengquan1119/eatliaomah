-- Adds "type of place" (restaurant, cafe, kopitiam, hawker centre, stall...) to reviews.
-- Run once in Supabase > SQL Editor.
alter table public.reviews add column if not exists venue text check (char_length(venue) <= 30);
