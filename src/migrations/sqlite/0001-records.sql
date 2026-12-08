-- Desktop record storage: the same layout as the hosted Postgres tables (one settings row per store plus
-- one row per record), in one SQLite file per data folder. Values are JSON text.
CREATE TABLE IF NOT EXISTS store_meta (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  converted_at TEXT
);
CREATE TABLE IF NOT EXISTS records (
  name TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  position REAL NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (name, collection, id)
);
CREATE INDEX IF NOT EXISTS records_in_order ON records (name, collection, position);
