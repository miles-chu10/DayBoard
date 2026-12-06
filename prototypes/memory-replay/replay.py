#!/usr/bin/env python3
"""DayBoard memory-replay prototype: the offline consolidation pass.

Reads DayBoard session logs (JSONL, one session per line), replays them in
date order, and looks for mistakes the user had to correct more than once.
A mistake only becomes memory when the same pattern (same correction kind,
same entity) shows up in at least THRESHOLD different sessions; one-off
corrections are reported but not stored, so a single bad day does not turn
into a permanent rule.

Each repeated mistake is written out as one small wiki-style Markdown entry
in the output folder, plus an INDEX.md. That folder is the memory store a
future version of DayBoard could read at briefing-build time.

Usage:
    python3 replay.py [--logs samples/sessions.jsonl] [--out memory]
                      [--threshold 2]

Python 3 standard library only. No build step, no network, no writes
anywhere except the --out folder.
"""

import argparse
import json
import re
import sys
from collections import Counter, OrderedDict
from pathlib import Path

KIND_LABELS = {
    "wrong_time_timezone": "Wrong time (timezone conversion)",
    "task_misranked": "Task ranked too low",
    "name_misspelled": "Name misspelled",
    "prep_step_skipped": "Prep step skipped",
    "room_double_booked": "Room double-booked",
}


def slugify(text):
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug or "entry"


def pattern_key(correction):
    """A mistake pattern is the correction kind plus the thing it was about.

    The entity is normalized (case, punctuation, extra whitespace) so that
    'Weekly Design Sync' and 'weekly design sync' count as the same pattern.
    """
    entity = re.sub(r"\s+", " ", correction.get("entity", "").strip().lower())
    entity = entity.strip(".'\"")
    return f"{correction.get('kind', 'unknown')}::{entity}"


def load_sessions(path):
    sessions = []
    with open(path, encoding="utf-8") as fh:
        for line_no, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            try:
                sessions.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise SystemExit(f"{path}:{line_no}: invalid JSON: {exc}")
    sessions.sort(key=lambda s: (s.get("date", ""), s.get("session_id", "")))
    return sessions


def consolidate(sessions, threshold):
    """Replay sessions in order and group their corrections by pattern."""
    patterns = OrderedDict()
    total_corrections = 0
    for session in sessions:
        for correction in session.get("corrections", []):
            total_corrections += 1
            key = pattern_key(correction)
            entry = patterns.setdefault(
                key,
                {
                    "key": key,
                    "kind": correction.get("kind", "unknown"),
                    "entity": correction.get("entity", "").strip(),
                    "occurrences": [],
                    "corrections": Counter(),
                },
            )
            entry["occurrences"].append(
                {
                    "session_id": session.get("session_id", "?"),
                    "date": session.get("date", "?"),
                    "detail": correction.get("detail", ""),
                }
            )
            if correction.get("correction"):
                entry["corrections"][correction["correction"]] += 1

    repeated, one_offs = [], []
    for entry in patterns.values():
        session_ids = {o["session_id"] for o in entry["occurrences"]}
        entry["session_count"] = len(session_ids)
        # The canonical correction is the one stated most often; ties go to
        # the most recent wording (Counter preserves first-seen order, and
        # max() keeps the first maximum, so iterate in reverse for recency).
        if entry["corrections"]:
            top = max(entry["corrections"].values())
            candidates = [c for c, n in entry["corrections"].items() if n == top]
            entry["canonical_correction"] = candidates[-1]
        else:
            entry["canonical_correction"] = ""
        (repeated if entry["session_count"] >= threshold else one_offs).append(entry)
    repeated.sort(key=lambda e: (-e["session_count"], e["key"]))
    return patterns, repeated, one_offs, total_corrections


def render_entry(entry):
    kind_label = KIND_LABELS.get(entry["kind"], entry["kind"])
    title = f"{entry['entity']} — {kind_label}"
    first = entry["occurrences"][0]
    last = entry["occurrences"][-1]
    lines = [
        f"# {title}",
        "",
        f"- **Pattern:** `{entry['key']}`",
        f"- **Times corrected:** {entry['session_count']} sessions "
        f"({first['date']} to {last['date']})",
        "- **Status:** active",
        "",
        "## What went wrong",
        "",
    ]
    for occ in entry["occurrences"]:
        lines.append(f"- {occ['date']} (`{occ['session_id']}`): {occ['detail']}")
    lines += [
        "",
        "## Do this instead",
        "",
        entry["canonical_correction"] or "(no correction text recorded)",
        "",
        "## Learned from",
        "",
    ]
    for occ in entry["occurrences"]:
        lines.append(f"- Session `{occ['session_id']}` ({occ['date']})")
    lines.append("")
    return title, "\n".join(lines)


def write_memory(repeated, out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    # Clear entries from a previous run so the store reflects only this pass.
    for old in out.glob("*.md"):
        old.unlink()
    index_rows = []
    written = []
    for entry in repeated:
        title, body = render_entry(entry)
        filename = f"{slugify(entry['key'])}.md"
        (out / filename).write_text(body, encoding="utf-8")
        written.append((filename, title))
        index_rows.append(
            f"| [{title}]({filename}) | {entry['session_count']} | "
            f"{entry['occurrences'][0]['date']} | {entry['occurrences'][-1]['date']} |"
        )
    index = [
        "# DayBoard memory index",
        "",
        "Wiki-style memory consolidated by the offline replay pass. Each entry",
        "is one repeated mistake, what it was, and the correction to apply next",
        "time. Entries are soft guidance with provenance; they never override",
        "live calendar, task, or mail data.",
        "",
        "| Entry | Sessions corrected | First seen | Last seen |",
        "| --- | --- | --- | --- |",
        *index_rows,
        "",
    ]
    (out / "INDEX.md").write_text("\n".join(index), encoding="utf-8")
    return written


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    here = Path(__file__).resolve().parent
    parser.add_argument("--logs", default=str(here / "samples" / "sessions.jsonl"))
    parser.add_argument("--out", default=str(here / "memory"))
    parser.add_argument("--threshold", type=int, default=2,
                        help="sessions a pattern must appear in to become memory")
    args = parser.parse_args(argv)

    sessions = load_sessions(args.logs)
    patterns, repeated, one_offs, total = consolidate(sessions, args.threshold)
    written = write_memory(repeated, args.out)

    print(f"Replayed {len(sessions)} sessions "
          f"({sessions[0]['date']} to {sessions[-1]['date']})" if sessions else
          "Replayed 0 sessions")
    print(f"Corrections seen: {total} across {len(patterns)} distinct patterns")
    print(f"Repeated mistakes (in {args.threshold}+ sessions): {len(repeated)}")
    for entry in repeated:
        print(f"  - {entry['key']} — {entry['session_count']} sessions")
    print(f"One-off corrections (not stored): {len(one_offs)}")
    for entry in one_offs:
        print(f"  - {entry['key']} — {entry['session_count']} session")
    print(f"Memory entries written to {args.out}: {len(written)} (+ INDEX.md)")
    for filename, title in written:
        print(f"  - {filename}: {title}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
