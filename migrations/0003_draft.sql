-- Unpublished edits. One row: json is NULL when there is no draft; version rises with every change.
CREATE TABLE draft (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  json TEXT,
  saved_at TEXT,
  saved_by TEXT
);
INSERT INTO draft (id, version) VALUES (1, 0);
-- Uploaded photos are only public once a published version uses them.
ALTER TABLE photos ADD COLUMN published INTEGER NOT NULL DEFAULT 0;
