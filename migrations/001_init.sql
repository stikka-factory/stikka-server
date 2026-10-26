-- Initial schema. Replaces the Supabase tables in stikka-mqtt's
-- supabase/schema.sql (fonts, print_stats, printers) and adds node
-- enrollment and the job queue.

create table nodes (
  id               text primary key,
  name             text not null,
  secret_hash      text not null,
  chip_id          text unique,
  firmware         text,
  state            text not null default 'idle',
  error            jsonb,
  printer          jsonb,
  roll             jsonb not null default '{"state":"ok","source":"default"}',
  health           jsonb,
  -- location_source: 'wifi' (from the node's Wi-Fi scan) or 'manual'
  -- (pinned in the web app). A manual location is never overwritten by Wi-Fi.
  lat              double precision,
  lon              double precision,
  accuracy_m       double precision,
  location_source  text,
  location_at      timestamptz,
  online           boolean not null default false,
  last_seen        timestamptz,
  created_at       timestamptz not null default now()
);

create unique index nodes_name_lower on nodes (lower(name));

create table pairing_codes (
  code        text primary key,
  name        text,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  node_id     text references nodes (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table jobs (
  id              text primary key,
  node_id         text not null references nodes (id) on delete cascade,
  payload_type    text not null,
  payload         bytea not null,
  payload_sha256  text not null,
  copies          int not null default 1,
  status          text not null default 'queued',
  message         text,
  offered_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  expires_at      timestamptz not null
);

create index jobs_node_pending on jobs (node_id, created_at) where status = 'queued';

create table fonts (
  name         text primary key,
  file_name    text not null,
  uploaded_at  timestamptz not null default now()
);

create table print_stats (
  id                       int primary key default 1,
  printed_total            int not null default 0,
  printed_cats             int not null default 0,
  printed_dogs             int not null default 0,
  printed_dinos            int not null default 0,
  printed_uploaded_images  int not null default 0,
  printed_webcam_images    int not null default 0,
  printed_without_image    int not null default 0,
  updated_at               timestamptz not null default now(),
  constraint print_stats_singleton check (id = 1)
);

insert into print_stats (id) values (1);
