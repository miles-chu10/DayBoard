// A small IMAP and SMTP server over TLS for tests: one account, its folders in memory, and a
// certificate made when it starts. It speaks only the commands DayBoard's mail code sends.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";

/** A throwaway certificate for `host`. Trust `cert` to accept it; `certFile` stays until remove(). */
export function makeCertificate(host = "localhost") {
  const directory = mkdtempSync(path.join(tmpdir(), "dayboard-mail-cert-"));
  const keyFile = path.join(directory, "key.pem");
  const certFile = path.join(directory, "cert.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
      ...["-keyout", keyFile, "-out", certFile, "-subj", `/CN=${host}`],
      ...["-addext", `subjectAltName=DNS:${host}`],
    ],
    { stdio: "ignore" },
  );
  return {
    key: readFileSync(keyFile, "utf8"),
    cert: readFileSync(certFile, "utf8"),
    certFile,
    remove: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export function mail({ id, from, to = "me@example.test", subject, body = "", date, headers = {} }) {
  const lines = [
    ...(id ? [`Message-ID: <${id}>`] : []),
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${(date ?? new Date()).toUTCString()}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "Content-Type: text/plain; charset=utf-8",
  ];
  return { raw: `${lines.join("\r\n")}\r\n\r\n${body}\r\n`, date: date ?? new Date() };
}

const quote = (value) =>
  value ? `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : "NIL";

function headersOf(raw) {
  const block = raw.slice(0, raw.indexOf("\r\n\r\n")).replace(/\r\n[ \t]+/g, " ");
  return block.split("\r\n").map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  });
}
const header = (raw, name) => headersOf(raw).find(([key]) => key === name)?.[1] ?? "";

function addresses(value) {
  if (!value) return "NIL";
  const list = value.split(",").map((part) => {
    const match = /^\s*(?:"?([^"<]*?)"?\s*<)?([^<>\s]+)@([^<>\s]+?)>?\s*$/.exec(part);
    return `(${quote(match?.[1])} NIL ${quote(match?.[2])} ${quote(match?.[3])})`;
  });
  return `(${list.join("")})`;
}

function envelope(raw) {
  const from = addresses(header(raw, "from"));
  const replyTo = header(raw, "reply-to");
  return `(${[
    quote(header(raw, "date")),
    quote(header(raw, "subject")),
    from,
    from,
    replyTo ? addresses(replyTo) : from,
    addresses(header(raw, "to")),
    addresses(header(raw, "cc")),
    "NIL",
    quote(header(raw, "in-reply-to")),
    quote(header(raw, "message-id")),
  ].join(" ")})`;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const pad = (value) => String(value).padStart(2, "0");
const internalDate = (date) =>
  `"${pad(date.getUTCDate())}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ${date
    .toISOString()
    .slice(11, 19)} +0000"`;

/** Atoms, quoted strings, literals (already inlined as strings) and parenthesised lists. */
function parse(text) {
  let at = 0;
  const list = (end) => {
    const items = [];
    while (at < text.length && text[at] !== end) {
      if (text[at] === " ") at += 1;
      else if (text[at] === "(") {
        at += 1;
        items.push(list(")"));
        at += 1;
      } else if (text[at] === '"') {
        let value = "";
        for (at += 1; text[at] !== '"'; at += 1) value += text[at] === "\\" ? text[++at] : text[at];
        at += 1;
        items.push(value);
      } else {
        const match = /^(?:[^\s()"[]|\[[^\]]*\])+/.exec(text.slice(at));
        items.push(match[0]);
        at += match[0].length;
      }
    }
    return items;
  };
  return list("");
}

function inRange(range, uid, last) {
  return range.split(",").some((part) => {
    const [from, to = from] = part.split(":").map((end) => (end === "*" ? last : Number(end)));
    return uid >= Math.min(from, to) && uid <= Math.max(from, to);
  });
}

function matches(message, terms) {
  const queue = [...terms];
  const one = () => {
    const term = queue.shift();
    if (Array.isArray(term)) return matches(message, term);
    const contains = (value, part) => value.toLowerCase().includes(String(part).toLowerCase());
    switch (term.toUpperCase()) {
      case "ALL":
        return true;
      case "UNDELETED":
        return !message.flags.has("\\Deleted");
      case "SINCE": {
        const [day, month, year] = queue.shift().split("-");
        return message.date >= new Date(Date.UTC(Number(year), MONTHS.indexOf(month), Number(day)));
      }
      case "FROM":
      case "TO":
        return contains(header(message.raw, term.toLowerCase()), queue.shift());
      case "TEXT":
        return contains(message.raw, queue.shift());
      case "HEADER": {
        const name = queue.shift().toLowerCase();
        return contains(header(message.raw, name), queue.shift());
      }
      case "OR": {
        const first = one();
        const second = one();
        return first || second;
      }
      default:
        throw new Error(`The mock server can't search by ${term}`);
    }
  };
  while (queue.length) if (!one()) return false;
  return true;
}

const DEFAULT_FOLDERS = {
  INBOX: "",
  Drafts: "\\Drafts",
  Sent: "\\Sent",
  Trash: "\\Trash",
  Junk: "\\Junk",
};

export async function startMockMail({
  certificate,
  user = "me@example.test",
  password = "correct-password",
  imapUser = user,
  folders = DEFAULT_FOLDERS,
  capabilities = ["MOVE", "UIDPLUS"],
  imapStartTlsPort,
  smtpStartTlsPort,
  offerStartTls = true,
}) {
  const state = {
    user,
    password,
    imapUser,
    sent: [],
    logins: [],
    commands: [],
    /** Passwords received before the connection was encrypted. */
    exposed: [],
    refuseLogin: "",
    refuse: new Set(),
    /** Recipients the SMTP server turns away while it accepts the others. */
    unknown: new Set(),
    /** Answers header searches with nothing, as some servers do. */
    noHeaderSearch: false,
    /** A promise that holds the answer to the next IMAP sign-in. */
    holdLogin: null,
    folders: new Map(),
  };
  let validity = 1000;
  const addFolder = (name, use) =>
    state.folders.set(name, { name, use, validity: (validity += 1), next: 1, messages: [] });
  for (const [name, use] of Object.entries(folders)) addFolder(name, use);
  const add = (name, { raw, date = new Date() }, flags = []) => {
    const folder = state.folders.get(name);
    const message = { uid: folder.next++, raw, date, flags: new Set(flags) };
    folder.messages.push(message);
    return message;
  };
  const sockets = new Set();
  /** Connections still open. */
  state.open = () => sockets.size;
  const context = tls.createSecureContext({ key: certificate.key, cert: certificate.cert });

  function serve(implicit, greet) {
    return (raw) => {
      let socket = raw;
      let onData;
      const secure = (start) => {
        const upgraded = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
        socket = upgraded;
        listen();
        start?.();
      };
      const listen = () => {
        sockets.add(socket);
        socket.on("error", () => {});
        socket.on("close", () => sockets.delete(socket));
        socket.on("data", (chunk) => onData(chunk.toString("latin1")));
      };
      const connection = {
        encrypted: implicit,
        write: (text) => socket.writable && socket.write(Buffer.from(text, "latin1")),
        end: () => socket.end(),
        upgrade: () => {
          raw.removeAllListeners("data");
          connection.encrypted = true;
          secure();
        },
      };
      onData = greet(connection);
      if (implicit) secure(() => connection.hello());
      else {
        listen();
        connection.hello();
      }
    };
  }

  const imap = (connection) => {
    let buffer = "";
    let selected = null;
    let signedIn = false;
    const line = (text) => connection.write(`${text}\r\n`);
    const caps = () =>
      [
        "IMAP4rev1",
        "SPECIAL-USE",
        ...capabilities,
        ...(connection.encrypted || !offerStartTls ? [] : ["STARTTLS", "LOGINDISABLED"]),
      ].join(" ");
    connection.hello = () => line(`* OK [CAPABILITY ${caps()}] Mock ready`);

    const remove = (uids) => {
      for (const uid of uids) {
        const index = selected.messages.findIndex((message) => message.uid === uid);
        if (index < 0) continue;
        selected.messages.splice(index, 1);
        line(`* ${index + 1} EXPUNGE`);
      }
    };
    const fetchItems = (message, wanted) => {
      const parts = [`UID ${message.uid}`];
      for (const item of wanted) {
        const name = item.toUpperCase();
        if (name === "FLAGS") parts.push(`FLAGS (${[...message.flags].join(" ")})`);
        else if (name === "INTERNALDATE") parts.push(`INTERNALDATE ${internalDate(message.date)}`);
        else if (name === "ENVELOPE") parts.push(`ENVELOPE ${envelope(message.raw)}`);
        else if (name === "BODYSTRUCTURE") {
          const size = message.raw.length - message.raw.indexOf("\r\n\r\n") - 4;
          parts.push(
            `BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" ${size} 1 NIL NIL NIL)`,
          );
        } else if (name.startsWith("BODY.PEEK[")) {
          const [, section, start] = /^BODY\.PEEK\[([^\]]*)\](?:<(\d+)\.\d+>)?/.exec(name);
          const split = message.raw.indexOf("\r\n\r\n") + 4;
          let text = message.raw.slice(split);
          const fields = /^HEADER\.FIELDS \((.*)\)$/.exec(section)?.[1].toLowerCase().split(" ");
          if (fields)
            text = `${headersOf(message.raw)
              .filter(([key]) => fields.includes(key))
              .map(([key, value]) => `${key}: ${value}\r\n`)
              .join("")}\r\n`;
          else if (section.endsWith("MIME") || section === "HEADER")
            text = "Content-Type: text/plain; charset=utf-8\r\n\r\n";
          if (start) text = text.slice(Number(start));
          parts.push(`BODY[${section}]${start ? `<${start}>` : ""} {${text.length}}\r\n${text}`);
        }
      }
      return parts.join(" ");
    };

    const run = (tag, command, args) => {
      const ok = (text = "Done") => line(`${tag} OK ${text}`);
      const no = (text) => line(`${tag} NO ${text}`);
      if (command === "LOGIN" && state.holdLogin) {
        const held = state.holdLogin;
        state.holdLogin = null;
        return void held.then(() => run(tag, command, args));
      }
      if (state.refuse.has(command)) return no("[CANNOT] Refused by the test");
      switch (command) {
        case "CAPABILITY":
          line(`* CAPABILITY ${caps()}`);
          return ok();
        case "STARTTLS":
          ok("Begin TLS");
          return connection.upgrade();
        case "LOGIN":
          state.logins.push({ protocol: "imap", user: args[0] });
          if (!connection.encrypted) state.exposed.push("imap");
          if (state.refuseLogin) return no(state.refuseLogin);
          if (args[0] !== state.imapUser || args[1] !== state.password)
            return no("[AUTHENTICATIONFAILED] Invalid credentials");
          signedIn = true;
          return ok(`[CAPABILITY ${caps()}] Signed in`);
        case "LOGOUT":
          line("* BYE");
          ok();
          return connection.end();
        case "NOOP":
        case "SUBSCRIBE":
          return ok();
        default:
      }
      if (!signedIn) return no("Sign in first");
      switch (command) {
        case "LIST":
          if (args[1] === "") line('* LIST (\\Noselect) "/" ""');
          else
            for (const folder of state.folders.values())
              line(
                `* LIST (\\HasNoChildren${folder.use && ` ${folder.use}`}) "/" "${folder.name}"`,
              );
          return ok();
        case "LSUB":
          return ok();
        case "CREATE":
          if (state.folders.has(args[0])) return no("[ALREADYEXISTS] Exists");
          addFolder(args[0], "");
          return ok();
        case "SELECT":
        case "EXAMINE":
          selected = state.folders.get(args[0]);
          if (!selected) return no("[NONEXISTENT] No such folder");
          line(`* ${selected.messages.length} EXISTS`);
          line("* FLAGS (\\Seen \\Deleted \\Draft)");
          line("* OK [PERMANENTFLAGS (\\Seen \\Deleted \\Draft \\*)] Flags");
          line(`* OK [UIDVALIDITY ${selected.validity}] Valid`);
          line(`* OK [UIDNEXT ${selected.next}] Next`);
          return ok(`[READ-${command === "SELECT" ? "WRITE" : "ONLY"}] Selected`);
        case "CLOSE":
        case "UNSELECT":
          selected = null;
          return ok();
        case "UID SEARCH": {
          const blind = state.noHeaderSearch && args.flat(9).includes("HEADER");
          const found = blind ? [] : selected.messages.filter((message) => matches(message, args));
          line(`* SEARCH${found.map((message) => ` ${message.uid}`).join("")}`);
          return ok();
        }
        default:
      }
      const last = selected?.messages.at(-1)?.uid ?? 0;
      const chosen = (selected?.messages ?? []).filter((message) =>
        inRange(String(args[0]), message.uid, last),
      );
      switch (command) {
        case "UID FETCH":
          for (const message of chosen)
            line(
              `* ${selected.messages.indexOf(message) + 1} FETCH (${fetchItems(message, [args[1]].flat())})`,
            );
          return ok();
        case "UID STORE":
          for (const message of chosen)
            for (const flag of args[2])
              if (args[1].startsWith("-")) message.flags.delete(flag);
              else message.flags.add(flag);
          return ok();
        case "UID COPY":
        case "UID MOVE": {
          if (!state.folders.has(args[1])) return no("[TRYCREATE] No such folder");
          const copies = chosen.map((message) => add(args[1], message, message.flags));
          if (command === "UID MOVE") remove(chosen.map((message) => message.uid));
          const map = `${chosen.map((m) => m.uid).join(",")} ${copies.map((m) => m.uid).join(",")}`;
          return ok(`[COPYUID ${state.folders.get(args[1]).validity} ${map}] Done`);
        }
        case "UID EXPUNGE":
          remove(chosen.filter((message) => message.flags.has("\\Deleted")).map((m) => m.uid));
          return ok();
        case "EXPUNGE":
          remove(
            selected.messages.filter((message) => message.flags.has("\\Deleted")).map((m) => m.uid),
          );
          return ok();
        case "APPEND": {
          const flags = Array.isArray(args[1]) ? args[1] : [];
          add(args[0], { raw: args.at(-1) }, flags);
          return ok();
        }
        default:
          return line(`${tag} BAD Unknown command ${command}`);
      }
    };

    return (chunk) => {
      buffer += chunk;
      let pending = "";
      let offset = 0;
      for (;;) {
        const end = buffer.indexOf("\r\n", offset);
        if (end < 0) return;
        const text = buffer.slice(offset, end);
        const literal = /\{(\d+)(\+?)\}$/.exec(text);
        if (literal) {
          const from = end + 2;
          const size = Number(literal[1]);
          if (buffer.length < from + size) {
            // Ask once; the whole command is read again when the rest arrives.
            if (!literal[2] && buffer.length === from) line("+ Ready");
            return;
          }
          const value = buffer.slice(from, from + size);
          pending += `${text.slice(0, literal.index)}${quote(value) === "NIL" ? '""' : quote(value)}`;
          offset = from + size;
          continue;
        }
        const [tag, first, ...rest] = parse(pending + text);
        buffer = buffer.slice(end + 2);
        pending = "";
        offset = 0;
        const command =
          first?.toUpperCase() === "UID"
            ? `UID ${rest.shift().toUpperCase()}`
            : (first ?? "").toUpperCase();
        state.commands.push(command);
        run(tag, command, rest);
      }
    };
  };

  const smtp = (connection) => {
    let buffer = "";
    let data = false;
    let message = { from: "", to: [] };
    const line = (text) => connection.write(`${text}\r\n`);
    connection.hello = () => line("220 mock ESMTP");
    return (chunk) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf(data ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) {
          data = false;
          state.sent.push({ ...message, raw: `${text.replace(/^\.\./gm, ".")}\r\n` });
          line("250 Queued");
          continue;
        }
        const command = text.split(/[ :]/)[0].toUpperCase();
        if (command === "EHLO") {
          line("250-mock");
          if (!connection.encrypted && offerStartTls) line("250-STARTTLS");
          line("250 AUTH PLAIN");
        } else if (command === "STARTTLS") {
          line("220 Go");
          connection.upgrade();
        } else if (command === "AUTH") {
          const [, name, secret] = Buffer.from(text.split(" ")[2], "base64").toString().split("\0");
          state.logins.push({ protocol: "smtp", user: name });
          if (!connection.encrypted) state.exposed.push("smtp");
          line(
            name === state.user && secret === (state.smtpPassword ?? state.password)
              ? "235 Signed in"
              : "535 Invalid credentials",
          );
        } else if (command === "MAIL") {
          message = { from: /<(.*?)>/.exec(text)[1], to: [] };
          line("250 OK");
        } else if (command === "RCPT") {
          const to = /<(.*?)>/.exec(text)[1];
          if (state.refuse.has("RCPT") || state.unknown.has(to)) line("550 No such person");
          else {
            message.to.push(to);
            line("250 OK");
          }
        } else if (command === "DATA") {
          data = true;
          line("354 Go");
        } else if (command === "QUIT") {
          line("221 Bye");
          connection.end();
        } else line("250 OK");
      }
    };
  };

  const open = (greet, startTlsPort) =>
    new Promise((resolve, reject) => {
      const server = net.createServer(serve(!startTlsPort, greet));
      server.once("error", reject);
      server.listen(startTlsPort ?? 0, "localhost", () => resolve(server));
    });
  const servers = [await open(imap, imapStartTlsPort), await open(smtp, smtpStartTlsPort)];
  return {
    state,
    add,
    subjects: (name) =>
      (state.folders.get(name)?.messages ?? [])
        .filter((message) => !message.flags.has("\\Deleted"))
        .map((message) => header(message.raw, "subject")),
    imap: { host: "localhost", port: servers[0].address().port },
    smtp: { host: "localhost", port: servers[1].address().port },
    /** Drops every open connection, as a network change does. */
    drop: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      return Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
    },
  };
}
