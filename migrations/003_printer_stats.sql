-- Print statistics per printer, and nametags instead of dinos.
--
-- The existing global row (print_stats) stays as the bucket for prints made
-- before per-printer tracking, and for any client that records a print
-- without saying which printer. Dino counts are dropped; those prints remain
-- in printed_total.
alter table print_stats add column printed_nametags int not null default 0;
alter table print_stats drop column printed_dinos;

-- Deleting a printer deletes its counters with it.
create table printer_stats (
  node_id                  text primary key references nodes(id) on delete cascade,
  printed_total            int not null default 0,
  printed_cats             int not null default 0,
  printed_dogs             int not null default 0,
  printed_nametags         int not null default 0,
  printed_uploaded_images  int not null default 0,
  printed_webcam_images    int not null default 0,
  printed_without_image    int not null default 0,
  updated_at               timestamptz not null default now()
);
