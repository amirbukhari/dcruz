-- History. Additive only: nothing that is already stored is changed or removed.
-- One row per change to the draft, with the whole draft as it was after that change.
CREATE TABLE edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  saved_at TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  kind TEXT NOT NULL,             -- edit, assistant, restore, discard
  source TEXT,                    -- restore: the version it came from, e.g. p3 or e12
  changes TEXT NOT NULL,          -- JSON list, see src/history.js
  json TEXT NOT NULL
);
-- `content` already holds one full snapshot per publish.
ALTER TABLE content ADD COLUMN note TEXT;
ALTER TABLE content ADD COLUMN source TEXT;
ALTER TABLE content ADD COLUMN changes TEXT;
