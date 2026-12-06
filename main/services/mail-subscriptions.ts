import { lookup as dnsLookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";

/** Newsletters and lists, grouped by sender from List-Unsubscribe headers. Electron-free. */

export interface SubscriptionMessage {
  from: string;
  fromEmail: string;
  /** Raw List-Unsubscribe header ("<mailto:…>, <https://…>"), or "". */
  listUnsubscribe: string;
  /** Raw List-Unsubscribe-Post header, or "". */
  listUnsubscribePost: string;
  unread: boolean;
  date: number;
}

export interface UnsubscribeMethod {
  /** RFC 8058: an HTTPS POST unsubscribes without a page or an email. */
  oneClick?: string;
  mailto?: string;
  /** A web page the user finishes in their browser. */
  url?: string;
}

export interface Subscription {
  name: string;
  email: string;
  count: number;
  opened: number;
  lastAt: number;
  unsubscribe: UnsubscribeMethod;
}

export function parseListUnsubscribe(header: string, post: string): UnsubscribeMethod {
  const targets = [...header.matchAll(/<([^<>]+)>/g)].map((match) => match[1].trim());
  const mailto = targets.find((target) => /^mailto:/i.test(target));
  const https = targets.find((target) => /^https:\/\//i.test(target));
  const oneClick = /List-Unsubscribe=One-Click/i.test(post) && https ? https : undefined;
  return {
    ...(oneClick ? { oneClick } : {}),
    ...(mailto ? { mailto } : {}),
    ...(https && !oneClick ? { url: https } : {}),
  };
}

/** Senders with an unsubscribe method, most mail first. */
export function groupSubscriptions(messages: SubscriptionMessage[]): Subscription[] {
  const groups = new Map<string, Subscription>();
  for (const message of [...messages].sort((a, b) => b.date - a.date)) {
    const method = parseListUnsubscribe(message.listUnsubscribe, message.listUnsubscribePost);
    if (!method.oneClick && !method.mailto && !method.url) continue;
    const email = message.fromEmail.toLowerCase();
    const group = groups.get(email);
    if (group) {
      group.count += 1;
      if (!message.unread) group.opened += 1;
    } else {
      groups.set(email, {
        name: message.from || email,
        email,
        count: 1,
        opened: message.unread ? 0 : 1,
        lastAt: message.date,
        unsubscribe: method,
      });
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i;
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(address, prefix, "ipv6");
const mappedIpv4 = new BlockList();
mappedIpv4.addSubnet("::ffff:0:0", 96, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  if (family === 6 && mappedIpv4.check(address, "ipv6")) return false;
  return !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** One-click targets must be public HTTPS; resolveOneClickTarget also checks the DNS answers. */
export function safeOneClickUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    if (PRIVATE_HOST.test(hostname)) return null;
    const family = isIP(hostname);
    if (family && !isPublicAddress(hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

export interface OneClickTarget {
  url: URL;
  addresses: { address: string; family: 4 | 6 }[];
}

type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;

export async function resolveOneClickTarget(
  value: string,
  lookup: Lookup = (hostname) => dnsLookup(hostname, { all: true }),
): Promise<OneClickTarget | null> {
  const url = safeOneClickUrl(value);
  if (!url) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6)
    return { url, addresses: [{ address: hostname, family: literalFamily }] };

  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(hostname);
  } catch {
    return null;
  }
  const checked: OneClickTarget["addresses"] = [];
  for (const { address, family } of addresses) {
    if ((family !== 4 && family !== 6) || !isPublicAddress(address) || isIP(address) !== family)
      return null;
    checked.push({ address, family });
  }
  return checked.length ? { url, addresses: checked } : null;
}

type PinnedLookup = NonNullable<RequestOptions["lookup"]>;

export function pinnedLookup(addresses: OneClickTarget["addresses"]): PinnedLookup {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
}

export function postOneClick(target: OneClickTarget, timeoutMs = 15_000): Promise<number> {
  const body = "List-Unsubscribe=One-Click";
  return new Promise((resolve, reject) => {
    const req = request(
      target.url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": body.length,
        },
        signal: AbortSignal.timeout(timeoutMs),
        lookup: pinnedLookup(target.addresses),
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        response.on("error", () => {});
        response.resume();
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function sameSiteDomain(a: string, b: string): boolean {
  const first = a.toLowerCase().replace(/\.$/, "");
  const second = b.toLowerCase().replace(/\.$/, "");
  if (!first || !second) return false;
  if (first === second) return true;
  return (
    (first.endsWith(`.${second}`) && second.includes(".")) ||
    (second.endsWith(`.${first}`) && first.includes("."))
  );
}

/** Parses a List-Unsubscribe mailto on the sender's domain or its parent/subdomain, with fixed "unsubscribe" text. */
export function parseMailto(
  value: string,
  senderEmail: string,
): { to: string; subject: string; body: string } | null {
  const match = /^mailto:([^?]+)(?:\?(.*))?$/i.exec(value.trim());
  if (!match) return null;
  let to: string;
  try {
    to = decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
  const validEmail = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/;
  if (!validEmail.test(to) || !validEmail.test(senderEmail)) return null;
  const recipientDomain = to.slice(to.lastIndexOf("@") + 1);
  const senderDomain = senderEmail.slice(senderEmail.lastIndexOf("@") + 1);
  if (!sameSiteDomain(recipientDomain, senderDomain)) return null;
  return {
    to,
    subject: "unsubscribe",
    body: "unsubscribe",
  };
}
