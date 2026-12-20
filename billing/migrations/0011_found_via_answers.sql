-- Answers to the app's one-time "How did you find DayBoard?" question. Additive only: one table,
-- one index and one read-only view. No existing table or row changes.
--
-- One row per answer a person chose to send. Nothing ties a row to an install, a license, an order
-- or an address: there is no install ID, license key, email or IP address, and only the UTC day is
-- kept, not the time. detail is the optional text the person typed, at most 200 characters. Each
-- new answer deletes rows older than 400 days, like the daily check-ins.
CREATE TABLE found_via_answers (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day = date(day)),
  choice TEXT NOT NULL CHECK (
    choice IN ('search', 'youtube', 'reddit', 'producthunt', 'friend', 'other')
  ),
  detail TEXT CHECK (detail IS NULL OR length(detail) BETWEEN 1 AND 200),
  app_version TEXT NOT NULL CHECK (length(app_version) BETWEEN 5 AND 32),
  license_state TEXT NOT NULL CHECK (
    license_state IN ('trial', 'expired', 'licensed', 'invalid', 'network-error', 'unreadable')
  )
);
CREATE INDEX found_via_answers_day ON found_via_answers (day);

-- Answers per choice, most common first, with how many came from Pro installs.
CREATE VIEW found_via_summary AS
SELECT choice,
  COUNT(*) AS answers,
  SUM(license_state = 'licensed') AS pro,
  SUM(detail IS NOT NULL) AS with_detail
FROM found_via_answers
GROUP BY choice
ORDER BY answers DESC, choice;
