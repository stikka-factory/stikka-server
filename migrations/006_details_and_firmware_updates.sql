-- details: free text the node reports (AT+details / web UI), shown next to the
-- printer's name. firmware_env: the PlatformIO environment the node was built
-- from, which selects the image for remote updates. update_*: the state of the
-- last remote firmware update. location_source gains 'node' (coordinates set
-- on the node itself); a manual pin still wins over it, and over Wi-Fi.
alter table nodes
  add column details         text,
  add column firmware_env    text,
  add column update_target   text,
  add column update_status   text,
  add column update_message  text,
  add column update_at       timestamptz;
