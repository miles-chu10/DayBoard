-- Why people leave the update newsletter. After unsubscribing, the confirmation page asks one
-- optional question. An answer never changes a subscription. Additive only: one new table, and no
-- change to an existing table or row.
--
-- One row per address: a second answer replaces the first. reason is one of the page's choices,
-- and comment is the optional free text, at most 500 characters.
CREATE TABLE update_unsubscribe_feedback (
  email TEXT PRIMARY KEY REFERENCES update_subscribers(email),
  reason TEXT NOT NULL CHECK (reason IN ('too_many', 'not_relevant', 'stopped_using', 'never_signed_up', 'other')),
  comment TEXT CHECK (comment IS NULL OR length(comment) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL CHECK (created_at > 0)
);
