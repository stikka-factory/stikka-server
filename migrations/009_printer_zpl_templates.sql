-- One ZPL template per printer, set from Admin > Printers. The ZPL tab
-- starts from it; NULL means "use the site's default (app_settings.zpl_example)".
-- It replaces the Cable label tab's single site-wide template.
alter table nodes
  add column zpl_template text;
alter table app_settings
  drop column cable_label_zpl_template;
