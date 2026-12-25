-- Messages from the contact form. Additive only. Each one is stored here before it is emailed.
CREATE TABLE enquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  mail TEXT NOT NULL,              -- waiting, sent, failed, spam (the hidden field was filled in; not emailed)
  mail_at TEXT,                    -- the last try
  mail_info TEXT,                  -- sent: the message id; failed: the reason
  seen INTEGER NOT NULL DEFAULT 0  -- opened in /admin
);
