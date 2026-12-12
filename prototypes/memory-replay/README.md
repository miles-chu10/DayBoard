# Memory replay prototype

An offline pass that turns DayBoard's own session logs into memory it can
reuse. It replays past sessions, finds the mistakes the user had to correct
more than once, and writes each one down as a small wiki-style note. A future
version of DayBoard could read those notes when it builds the next brief, so
the same correction does not have to be made a third, fourth, and fifth time.

This is the "dreaming" pattern: do the reflection offline, over history, and
store the result as plain, inspectable text — not as hidden model state.

**Research motivation, not a promise:** Anthropic's November 6, 2026 research
reported that a replay pass like this lifted accuracy on its internal
file-based eval from 13% to 48%. That is why this prototype exists. Nothing
here claims DayBoard would see the same gain; DayBoard has no equivalent eval
yet, and measuring one is a separate step.

## Boundary

- **Offline prototype.** Nothing in this folder is imported by, or changes,
  the DayBoard app. It reads log files and writes Markdown files.
- **Sample data only.** `samples/sessions.jsonl` is invented data in the
  shape of DayBoard sessions. No real people, no real calendar or task data.
- Wiring the memory store into the live app is a separate change that needs
  explicit approval first.

## Session log format

One JSON object per line (JSONL). A "session" is one DayBoard briefing
build: the inputs it read, the actions it took, and the corrections the user
made afterwards. Modeled on what DayBoard actually does — it brings Google
Calendar, Google Tasks, Apple Reminders, Gmail, and meeting notes together
into a daily brief.

| Field | Meaning |
| --- | --- |
| `session_id`, `date` | Identity and day of the session. Replay runs in date order. |
| `kind` | Session type, e.g. `daily_briefing`. |
| `user_timezone` | The timezone the brief should have used. |
| `inputs` | What the session read: `calendar_events`, `tasks`, `meeting_notes`. |
| `actions` | What DayBoard did: placed events, ranked tasks, built prep cards, rendered names. |
| `corrections` | What the user fixed afterwards. Each has a `kind` (the mistake category), an `entity` (the meeting, task, or person it was about), a `detail` (what happened), and a `correction` (the rule to apply next time). |

## How to run

```sh
python3 replay.py                      # uses samples/sessions.jsonl, writes memory/
python3 replay.py --logs other.jsonl --out some/folder --threshold 3
```

Python 3 standard library only; no install, no build step. The generated
`memory/` output from the sample run is committed next to the script so the
results can be inspected without running anything.

## How correction detection works

1. **Replay in order.** Sessions are sorted by date and read start to
   finish, the way a person would re-read a diary.
2. **Group by pattern.** Every correction is keyed by `kind + entity`
   (entity lowercased and whitespace-normalized), so the same mistake about
   the same meeting, task, or person lands in one bucket no matter how the
   detail text was phrased.
3. **Threshold.** A pattern becomes memory only if it was corrected in at
   least 2 different sessions (configurable with `--threshold`). One-off
   corrections are printed in the run summary but never stored — a single
   bad day should not become a permanent rule.
4. **Consolidate.** For each repeated pattern, the entry keeps every
   occurrence as evidence and takes the most frequently stated correction
   text as the rule (most recent wording wins ties).
5. **Write the wiki.** One Markdown file per pattern in `memory/`, named by
   the pattern slug, with what went wrong, the correction, and the sessions
   it was learned from — plus an `INDEX.md` listing all entries. Re-running
   the pass rewrites the store from the logs, so the logs stay the source
   of truth.

## What the sample run found

6 sessions, 13 corrections, 5 distinct patterns. Four patterns repeated and
became memory entries:

- The Weekly design sync placed at the wrong local time (UTC not converted)
  — corrected in 3 sessions.
- "Prepare board update draft" ranked below less urgent work on its due
  date — corrected in 3 sessions.
- Attendee "Katarzyna Nowak" spelled "Katarina Nowak" — corrected in
  3 sessions.
- Vendor check-in prep built without the previous meeting's notes —
  corrected in 3 sessions.

One correction (a double-booked room suggestion) happened once and was
deliberately not stored.

## Language choice

Plain Python 3 (standard library only) rather than TypeScript: the pass is
a standalone offline script, and Python keeps it runnable with zero build
tooling. If this graduates into the app, the same format and rules port
directly — the memory store is just Markdown files.
