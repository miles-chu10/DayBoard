# Weekly design sync — Wrong time (timezone conversion)

- **Pattern:** `wrong_time_timezone::weekly design sync`
- **Times corrected:** 3 sessions (2026-11-02 to 2026-11-11)
- **Status:** active

## What went wrong

- 2026-11-02 (`s2026-11-02`): The brief showed the design sync at 5:00 PM local. The calendar stores it as 17:00 UTC, which is 9:00 AM in America/Los_Angeles.
- 2026-11-06 (`s2026-11-06`): The design sync was again shown at 5:00 PM local instead of 9:00 AM PT (17:00 UTC).
- 2026-11-11 (`s2026-11-11`): Third occurrence: design sync shown at 5:00 PM local; 17:00 UTC is 9:00 AM PT.

## Do this instead

Convert event times from their source timezone to America/Los_Angeles before placing them in the brief.

## Learned from

- Session `s2026-11-02` (2026-11-02)
- Session `s2026-11-06` (2026-11-06)
- Session `s2026-11-11` (2026-11-11)
