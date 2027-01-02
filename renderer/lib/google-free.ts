// Chats and the menu-bar Ask resend earlier turns. An answer given with Google Calendar and Google
// Tasks can repeat them, so a provider that may not receive Google data gets only the turns marked
// `googleFree`: asked while that data was held back, with nothing unmarked resent alongside. Turns
// saved before the mark existed don't have it and are left out.

export interface MarkedTurn {
  googleFree?: true;
}

/** The mark for a turn asked now. */
export function turnMark(googleData: boolean): MarkedTurn {
  return googleData ? {} : { googleFree: true };
}

/** The earlier turns that may go to a provider. */
export function sendableTurns<T extends MarkedTurn>(turns: T[], googleData: boolean): T[] {
  return googleData ? turns : turns.filter((turn) => turn.googleFree);
}

/** Told to the AI when earlier turns were left out, so it doesn't guess at what "it" meant. */
export const EARLIER_TURNS_WITHHELD =
  "Earlier messages in this chat were left out, because they may include Google Calendar or Google Tasks data, which isn't shared with this AI provider. If the user refers to one, say you can't see it.";

/** What a menu-bar follow-up carries of the question and answer before it. */
export function earlierExchange(
  previous: ({ question: string; answer: string } & MarkedTurn) | null,
  googleData: boolean,
  maxAnswer: number,
): string {
  if (!previous?.answer) return "";
  if (!sendableTurns([previous], googleData).length) return `${EARLIER_TURNS_WITHHELD}\n\n`;
  return `Earlier in this panel the user asked: ${previous.question}\nYou answered: ${previous.answer.slice(0, maxAnswer)}\n\n`;
}
