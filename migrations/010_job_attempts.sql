-- A job whose download failed is sent again as a new job (the node ignores
-- a job id it has already handled). attempt counts 1, 2, 3 along the chain.
alter table jobs
  add column attempt int not null default 1;
