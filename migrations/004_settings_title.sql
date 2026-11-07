-- Title and subtitle shown in the web app's header, set from the Settings tab.
-- NULL means "use APP_NAME / APP_SUBTITLE from the environment".
alter table app_settings
  add column title    text,
  add column subtitle text;
