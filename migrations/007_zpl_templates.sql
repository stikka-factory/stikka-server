-- Templates for the Raw ZPL and Cable label tabs, set from the Settings tab.
-- NULL means "use APP_ZPL_EXAMPLE / APP_CABLE_LABEL_ZPL_TEMPLATE, or the built-in one".
alter table app_settings
  add column zpl_example              text,
  add column cable_label_zpl_template text;
