-- Bin Floor Census tables for Supabase.
-- Run this once in Supabase SQL Editor before enabling the Supabase backend.

create table if not exists public.bin_census_scans (
  session_id text not null,
  seq integer not null,
  captured_at timestamptz not null,
  store_code text not null,
  captured_by text,
  employee_id text,
  designation text,
  contact_number text,
  bin_id text not null,
  normalised_bin_id text not null,
  method text not null check (method in ('Scanned', 'Typed')),
  format text not null check (format in ('Standard', 'Non-standard')),
  in_shipsy_master boolean not null,
  flag text,
  inserted_at timestamptz not null default now(),
  primary key (session_id, seq)
);

create index if not exists bin_census_scans_store_captured_at_idx
  on public.bin_census_scans (store_code, captured_at desc);

create index if not exists bin_census_scans_missing_idx
  on public.bin_census_scans (store_code, normalised_bin_id)
  where in_shipsy_master = false;

create table if not exists public.bin_census_sessions (
  session_id text primary key,
  finished_at timestamptz not null,
  store_code text not null,
  captured_by text,
  employee_id text,
  designation text,
  contact_number text,
  total_captured integer not null default 0,
  scanned integer not null default 0,
  typed integer not null default 0,
  in_master integer not null default 0,
  not_in_master integer not null default 0,
  non_standard_format integer not null default 0,
  shipsy_master_size integer not null default 0,
  status text not null default 'Complete',
  inserted_at timestamptz not null default now()
);

create index if not exists bin_census_sessions_store_finished_at_idx
  on public.bin_census_sessions (store_code, finished_at desc);
