-- Per-theme colour choices an admin makes in the Settings tab:
-- { "<theme>": { "<slot>": "<palette colour>" } }. Slots and palette colours
-- are defined by the frontend; a missing entry means the theme's default.
alter table app_settings
  add column theme_colors jsonb not null default '{}';
