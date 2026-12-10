export interface SnoozeOption {
  label: string;
  until: Date;
}

function at(base: Date, dayOffset: number, hour: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, 0, 0, 0);
}

/**
 * HeroSpace's snooze choices for `now`: later today (3 hours on, on the hour, before 9 PM),
 * tomorrow at 8 AM, this (or next) weekend at 9 AM, and next Monday at 8 AM.
 */
export function snoozeOptions(now: Date): SnoozeOption[] {
  const options: SnoozeOption[] = [];
  const later = new Date(now.getTime() + 3 * 3_600_000);
  later.setMinutes(later.getMinutes() > 0 ? 60 : 0, 0, 0);
  if (later.getDate() === now.getDate() && later.getHours() < 21)
    options.push({ label: "Later today", until: later });
  options.push({ label: "Tomorrow", until: at(now, 1, 8) });
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  const toSaturday = (6 - day + 7) % 7 || 7;
  options.push({
    label: day === 0 || day === 6 ? "Next weekend" : "This weekend",
    until: at(now, day === 0 ? 6 : toSaturday, 9),
  });
  const toMonday = (1 - day + 7) % 7 || 7;
  options.push({ label: "Next week", until: at(now, toMonday, 8) });
  // Keep each choice once (on a Sunday, next Monday is also tomorrow).
  return options.filter(
    (option, index) =>
      option.until > now &&
      options.findIndex((other) => other.until.getTime() === option.until.getTime()) === index,
  );
}

export function formatSnoozeTime(until: Date, now: Date): string {
  const sameDay = until.toDateString() === now.toDateString();
  const time = { hour: "numeric", minute: "2-digit" } as const;
  if (sameDay) return until.toLocaleTimeString([], time);
  return until.toLocaleString([], {
    ...time,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: until.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

export const FOLLOW_UP_CHOICES = [1, 2, 3, 5, 7] as const;

const WEEKDAYS: readonly (readonly string[])[] = [
  ["sunday", "sun"],
  ["monday", "mon"],
  ["tuesday", "tue", "tues"],
  ["wednesday", "wed"],
  ["thursday", "thu", "thur", "thurs"],
  ["friday", "fri"],
  ["saturday", "sat"],
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PARTS_OF_DAY: Record<string, number> = {
  morning: 8,
  noon: 12,
  afternoon: 14,
  evening: 18,
};
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/**
 * Reads a snooze time typed in plain words, all on this Mac: "in .5 hours", "tonight",
 * "tomorrow 3pm", "fri", "next week", "dec 12 9am" or "12/24". A day without a time means
 * 8 AM; a time without a day means today, or tomorrow once it has passed. An hour without AM/PM
 * follows its part of the day ("morning 7" is 7 AM); without one, hours 1–7 mean the afternoon.
 * A part of the day with "this" means today, without rolling forward once it has passed.
 * Returns null for anything it can't read fully, or a time not after `now`.
 */
export function parseSnoozeText(text: string, now: Date): Date | null {
  let rest = ` ${text
    .toLowerCase()
    // Preserve punctuation touching numbers so malformed values cannot become valid tokens.
    .replace(/(?<![\d.,])[,.]+(?![\d.,])/g, " ")
    .replace(/\b(at|on)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
  if (!rest.trim()) return null;
  const take = (pattern: RegExp): RegExpMatchArray | null => {
    const match = rest.match(pattern);
    if (match) rest = rest.replace(match[0], " ");
    return match;
  };

  const relative = rest.match(
    /^ in (an?|\d+(?:\.\d+)?|\.\d+) ?(m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?) $/,
  );
  if (relative) {
    const amount = /^an?$/.test(relative[1]) ? 1 : Number(relative[1]);
    const until = new Date(now.getTime() + amount * UNIT_MS[relative[2][0]]);
    return until > now ? until : null;
  }

  // A date can end in a comma ("Dec 12, 9am"). Never strip it from an amount.
  rest = rest.replace(/(?<=\d),(?= )/g, "");
  let date: Date | null = null;
  let partHour = -1;
  const today = at(now, 0, 0);
  const weekdayPattern = new RegExp(` (?:next )?(${WEEKDAYS.flat().join("|")}) `);
  if (take(/ today /)) date = today;
  else if (take(/ tonight /)) [date, partHour] = [today, 20];
  else if (take(/ (tomorrow|tmrw?|tmr) /)) date = at(now, 1, 0);
  else if (take(/ next week /)) date = at(now, (1 - now.getDay() + 7) % 7 || 7, 0);
  else if (take(/ (this )?weekend /)) date = at(now, (6 - now.getDay() + 7) % 7 || 7, 0);
  else {
    const weekday = take(weekdayPattern);
    if (weekday) {
      const index = WEEKDAYS.findIndex((names) => names.includes(weekday[1]));
      date = at(now, (index - now.getDay() + 7) % 7 || 7, 0);
    }
  }
  if (!date) {
    const month = `(${MONTHS.join("|")})[a-z]*`;
    const day = "(\\d{1,2})(?:st|nd|rd|th)?";
    const named = take(new RegExp(` ${month} ${day} `)) ?? take(new RegExp(` ${day} ${month} `));
    const numeric = named ? null : take(/ (\d{1,2})\/(\d{1,2}) /);
    let monthIndex = -1;
    let dayOfMonth = 0;
    if (named) {
      const [name, digits] = /^\d/.test(named[1]) ? [named[2], named[1]] : [named[1], named[2]];
      monthIndex = MONTHS.indexOf(name);
      dayOfMonth = Number(digits);
    } else if (numeric) {
      monthIndex = Number(numeric[1]) - 1;
      dayOfMonth = Number(numeric[2]);
    }
    if (monthIndex >= 0) {
      date = new Date(now.getFullYear(), monthIndex, dayOfMonth);
      if (date.getMonth() !== monthIndex || date.getDate() !== dayOfMonth) return null;
      if (date < today) date.setFullYear(date.getFullYear() + 1);
    }
  }

  const part = take(/ (this )?(morning|noon|afternoon|evening) /);
  if (part) {
    partHour = PARTS_OF_DAY[part[2]];
    if (part[1]) date ??= today;
  }
  let hour = partHour;
  let minute = 0;
  const time = take(/ (\d{1,2})(?::(\d{2}))? ?(am|pm|a|p)? /);
  if (time) {
    hour = Number(time[1]);
    minute = time[2] ? Number(time[2]) : 0;
    const meridiem = time[3]?.[0];
    if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) return null;
    if (meridiem === "p" && hour < 12) hour += 12;
    else if (meridiem === "a" && hour === 12) hour = 0;
    else if (!meridiem && hour >= 1 && hour < 12 && (partHour < 0 ? hour < 8 : partHour >= 12))
      hour += 12;
  }
  if (rest.trim()) return null;
  if (!date && hour < 0) return null;

  let until: Date;
  if (date) {
    until = new Date(date);
    if (hour < 0 && date.getTime() === today.getTime()) return null;
    until.setHours(hour < 0 ? 8 : hour, minute, 0, 0);
  } else {
    until = new Date(today);
    until.setHours(hour, minute, 0, 0);
    if (until <= now) until.setDate(until.getDate() + 1);
  }
  return until > now ? until : null;
}
