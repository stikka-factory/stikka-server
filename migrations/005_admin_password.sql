-- Admin password set from the Settings tab (scrypt hash). While NULL, the
-- ADMIN_TOKEN environment variable is the password. To get back in after
-- forgetting it: update app_settings set admin_password_hash = null;
alter table app_settings add column admin_password_hash text;
