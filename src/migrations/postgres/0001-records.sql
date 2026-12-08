-- Records move out of the single JSON value per store (sylon_private.state, capped at 8 MB) into one row
-- per record. Each store keeps one small settings row in store_meta; its version guards against writes
-- from a second server. The old state rows are left untouched as the pre-conversion backup.
CREATE TABLE IF NOT EXISTS sylon_private.store_meta (
  namespace text NOT NULL,
  name text NOT NULL,
  value jsonb NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  converted_at timestamptz,
  PRIMARY KEY (namespace, name)
);
CREATE TABLE IF NOT EXISTS sylon_private.records (
  namespace text NOT NULL,
  name text NOT NULL,
  collection text NOT NULL,
  id text NOT NULL,
  position double precision NOT NULL,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, name, collection, id)
);
CREATE INDEX IF NOT EXISTS records_in_order ON sylon_private.records (namespace, name, collection, position);
ALTER TABLE sylon_private.store_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE sylon_private.records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sylon_private.store_meta, sylon_private.records FROM PUBLIC;
