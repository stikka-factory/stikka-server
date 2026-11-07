-- Site-wide UI settings an admin can change from the web app's Settings tab.
-- Stored as "hidden" lists so tabs/themes added later show up by default.
create table app_settings (
  id             int primary key default 1,
  hidden_tabs    text[] not null default '{}',
  hidden_themes  text[] not null default '{}',
  default_theme  text,
  updated_at     timestamptz not null default now(),
  constraint app_settings_singleton check (id = 1)
);

insert into app_settings (id) values (1);
