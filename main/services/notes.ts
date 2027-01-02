// Notes: local markdown notes the user writes, saves from an Assistant chat, or an agent creates.

import type { Note } from "../shared-types.js";

export const MAX_NOTES = 500;
export const MAX_NOTE_TITLE = 200;
export const MAX_NOTE_BODY = 100_000;

/** How `chatAsNote` starts a saved chat; notes saved before `googleData` existed have only this. */
const SAVED_CHAT = "_Saved from the Assistant on ";

/** Whether a note may hold Google Calendar or Google Tasks data. */
export function noteHasGoogleData(note: Pick<Note, "body" | "googleData">): boolean {
  return note.googleData === undefined ? note.body.includes(SAVED_CHAT) : note.googleData !== false;
}

function isNote(value: unknown): value is Note {
  if (typeof value !== "object" || value === null) return false;
  const note = value as Record<string, unknown>;
  return (
    typeof note.id === "string" &&
    typeof note.title === "string" &&
    typeof note.body === "string" &&
    Number.isFinite(note.createdAt) &&
    Number.isFinite(note.updatedAt)
  );
}

export function parseNotes(value: unknown): Note[] {
  const notes = (value as { notes?: unknown } | null)?.notes;
  return Array.isArray(notes) ? notes.filter(isNote).slice(-MAX_NOTES) : [];
}

/** Newest edit first. */
export function sortNotes(notes: Note[]): Note[] {
  return [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A title from the first line of the body when none was given. */
export function noteTitle(title: string, body: string): string {
  const given = title.replace(/\s+/g, " ").trim();
  if (given) return given.slice(0, MAX_NOTE_TITLE);
  const firstLine = body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  return (firstLine ?? "Untitled").slice(0, MAX_NOTE_TITLE);
}

export function parseNoteInput(value: unknown): {
  id?: string;
  expectedUpdatedAt?: number;
  title: string;
  body: string;
  googleData?: boolean;
} {
  if (typeof value !== "object" || value === null) throw new Error("A note must be an object.");
  const input = value as Record<string, unknown>;
  if (input.id !== undefined && (typeof input.id !== "string" || !input.id))
    throw new Error("A note id must be text.");
  if (input.title !== undefined && typeof input.title !== "string")
    throw new Error("A note title must be text.");
  if (typeof input.body !== "string") throw new Error("A note body must be text.");
  if (input.body.length > MAX_NOTE_BODY) throw new Error("This note is too long to save.");
  if (
    input.expectedUpdatedAt !== undefined &&
    (typeof input.expectedUpdatedAt !== "number" || !Number.isFinite(input.expectedUpdatedAt))
  )
    throw new Error("A note version must be a finite timestamp.");
  if (input.googleData !== undefined && typeof input.googleData !== "boolean")
    throw new Error("A note's Google data mark must be true or false.");
  return {
    ...(input.expectedUpdatedAt !== undefined
      ? { expectedUpdatedAt: input.expectedUpdatedAt as number }
      : {}),
    ...(input.id ? { id: input.id as string } : {}),
    title: (input.title as string | undefined) ?? "",
    body: input.body,
    ...(input.googleData !== undefined ? { googleData: input.googleData } : {}),
  };
}

/** Creates a note, or updates the one with `input.id`; returns the list and the saved note. */
export function saveNote(
  notes: Note[],
  input: {
    id?: string;
    expectedUpdatedAt?: number;
    title: string;
    body: string;
    googleData?: boolean;
  },
  now: number,
  newId: string,
): { notes: Note[]; note: Note } {
  const existing = input.id ? notes.find((note) => note.id === input.id) : undefined;
  if (input.id && !existing) throw new Error("That note no longer exists.");
  if (
    existing &&
    input.expectedUpdatedAt !== undefined &&
    existing.updatedAt !== input.expectedUpdatedAt
  )
    throw new Error(
      "This note changed elsewhere. Copy your unsaved text before reopening the latest note.",
    );
  if (!existing && notes.length >= MAX_NOTES)
    throw new Error(`DayBoard keeps up to ${MAX_NOTES} notes. Delete one to add another.`);
  // Editing a saved chat doesn't make the rest of it safe to share.
  const googleData =
    existing && noteHasGoogleData(existing) ? true : (input.googleData ?? existing?.googleData);
  const note: Note = {
    id: existing?.id ?? newId,
    title: noteTitle(input.title, input.body),
    body: input.body,
    ...(googleData !== undefined ? { googleData } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: existing ? Math.max(now, existing.updatedAt + 1) : now,
  };
  return {
    notes: existing ? notes.map((item) => (item.id === note.id ? note : item)) : [...notes, note],
    note,
  };
}
