/** IMAP reading steps that work the same on every mail server. */

import { randomUUID } from "node:crypto";

import type { FetchMessageObject, ImapFlow } from "imapflow";

import {
  cleanBody,
  decodePart,
  htmlToText,
  snippetFrom,
  textPartOf,
  type BodyStructure,
  type TextPart,
} from "./mail-text.js";

const SNIPPET_BYTES = 3000;
const BODY_BYTES = 512 * 1024;

/** Matching UIDs, newest first. */
export async function searchUids(client: ImapFlow, query: object, max?: number): Promise<number[]> {
  const uids = (await client.search(query, { uid: true })) || [];
  return uids.sort((a, b) => b - a).slice(0, max);
}

export function internalTime(message: FetchMessageObject): number {
  const date = message.internalDate;
  return date instanceof Date ? date.getTime() : date ? Date.parse(date) || 0 : 0;
}

/** The start of each message's text, with one FETCH per distinct MIME section. */
export async function snippets(
  client: ImapFlow,
  messages: FetchMessageObject[],
): Promise<Map<number, string>> {
  const parts = new Map<number, TextPart>();
  for (const message of messages) {
    const part = textPartOf(message.bodyStructure as BodyStructure | undefined);
    if (part) parts.set(message.uid, part);
  }
  const byKey = new Map<string, number[]>();
  for (const [uid, part] of parts) byKey.set(part.key, [...(byKey.get(part.key) ?? []), uid]);
  const result = new Map<number, string>();
  for (const [key, uids] of byKey) {
    for await (const message of client.fetch(
      uids.join(","),
      { uid: true, bodyParts: [{ key, maxLength: SNIPPET_BYTES }] },
      { uid: true },
    )) {
      const raw = message.bodyParts?.values().next().value;
      const part = parts.get(message.uid);
      if (!raw || !part) continue;
      result.set(message.uid, snippetFrom(decodePart(raw, part, !!message.binaryParts?.size)));
    }
  }
  return result;
}

async function streamText(content: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of content) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export async function messageBody(client: ImapFlow, uid: number): Promise<string> {
  const message = await client.fetchOne(
    String(uid),
    { uid: true, bodyStructure: true },
    { uid: true },
  );
  const part = message ? textPartOf(message.bodyStructure as BodyStructure | undefined) : null;
  if (!part) return "";
  // download() removes the transfer encoding and converts the charset to UTF-8.
  const download = await client.download(String(uid), part.key, {
    uid: true,
    maxBytes: BODY_BYTES,
  });
  if (!download.content) return "";
  const text = await streamText(download.content);
  return cleanBody(part.html ? htmlToText(text) : text);
}

export function newMessageId(email: string): string {
  return `<${randomUUID()}@${email.split("@")[1] || "dayboard.app"}>`;
}
