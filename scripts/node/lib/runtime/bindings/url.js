// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node parses a URL in C++ (the library Ada). This is the parser of the URL Standard (https://url.spec.whatwg.org/), its
// states written as one function for each part of a URL. A URL record is `{ scheme, username, password, host, port, path,
// query, fragment }`: `path` is an array of segments, or a string where the Standard calls it opaque; `host`, `port`,
// `query` and `fragment` are null where the URL has none.

const DEFAULT_PORTS = { __proto__: null, http: 80, https: 443, ws: 80, wss: 443, ftp: 21, file: null };
/** `ada::scheme::type`; every other scheme is 1. */
const SCHEME_TYPES = { __proto__: null, http: 0, https: 2, ws: 3, ftp: 4, wss: 5, file: 6 };
const NOT_SPECIAL = 1;
const OMITTED = 0xffffffff;

const isSpecial = (scheme) => scheme in DEFAULT_PORTS;
const isSlash = (url, char) => char === "/" || (char === "\\" && isSpecial(url.scheme));
const isDriveLetter = (text) => /^[a-z][:|]$/i.test(text);
const startsWithDriveLetter = (text) => /^[a-z][:|](?:[/\\?]|$)/i.test(text);
const withoutTabs = (text) => text.replace(/[\t\n\r]/g, "");

// The percent-encode sets: what each has beyond controls and non-ASCII characters.
const FRAGMENT = ' "<>`';
const QUERY = ' "#<>';
const SPECIAL_QUERY = `${QUERY}'`;
const PATH = `${QUERY}?^\`{}`;
const USERINFO = `${PATH}/:;=@[\\]|`;

const hexByte = (byte) => byte.toString(16).toUpperCase().padStart(2, "0");

function percentEncode(text, set) {
  let encoded = "";
  for (const char of text.toWellFormed()) {
    const code = char.codePointAt(0);
    if (code > 0x7f) encoded += encodeURIComponent(char);
    else if (code < 0x20 || code === 0x7f || set.includes(char)) encoded += `%${hexByte(code)}`;
    else encoded += char;
  }
  return encoded;
}

/** `text` before and after the first character that `isEnd` accepts. */
function cut(text, isEnd) {
  let index = 0;
  while (index < text.length && !isEnd(text[index])) index++;
  return { before: text.slice(0, index), rest: text.slice(index) };
}

/** A part of an IPv4 address, decimal, octal or hexadecimal; NaN for what is no number. */
function parseIPv4Number(text) {
  if (/^0x[0-9a-f]*$/i.test(text)) return text.length === 2 ? 0 : Number(text);
  if (/^0[0-7]+$/.test(text)) return Number(`0o${text}`);
  return /^(?:0|[1-9][0-9]*)$/.test(text) ? Number(text) : NaN;
}

/** The address of a host whose last part is a number, or null. */
function parseIPv4(host) {
  const parts = host.split(".");
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  if (parts.length > 4) return null;
  const numbers = parts.map(parseIPv4Number);
  const last = numbers.pop();
  if (!(last < 256 ** (4 - numbers.length)) || !numbers.every((number) => number < 256)) return null;
  const address = numbers.reduce((sum, number, index) => sum + number * 256 ** (3 - index), last);
  return [3, 2, 1, 0].map((power) => Math.floor(address / 256 ** power) % 256).join(".");
}

const endsInNumber = (host) => /(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)\.?$/i.test(host);

/** The groups of one side of `::`, or null. Only the end of the address may hold an IPv4 address. */
function parseGroups(text, isEnd) {
  if (text === "") return [];
  const groups = [];
  const parts = text.split(":");
  for (const [index, part] of parts.entries()) {
    const bytes = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part);
    if (bytes !== null && isEnd && index === parts.length - 1) {
      const [a, b, c, d] = bytes.slice(1).map(Number);
      if (Math.max(a, b, c, d) > 255 || bytes.slice(1).some((byte) => /^0./.test(byte))) return null;
      groups.push(a * 256 + b, c * 256 + d);
    } else if (/^[0-9a-f]{1,4}$/i.test(part)) groups.push(Number(`0x${part}`));
    else return null;
  }
  return groups;
}

/** Where the first longest run of two or more zeros in `groups` begins, and its length. */
function longestZeros(groups) {
  let [start, length] = [-1, 1];
  for (let index = 0; index < groups.length; index++) {
    let end = index;
    while (groups[end] === 0) end++;
    if (end - index > length) [start, length] = [index, end - index];
    index = end;
  }
  return [start, length];
}

function parseIPv6(text) {
  const sides = text.split("::");
  if (sides.length > 2) return null;
  const head = parseGroups(sides[0], sides.length === 1);
  const tail = sides.length === 1 ? [] : parseGroups(sides[1], true);
  if (head === null || tail === null) return null;
  const zeros = 8 - head.length - tail.length;
  if (sides.length === 1 ? zeros !== 0 : zeros < 1) return null;
  const groups = [...head, ...Array.from({ length: zeros }, () => 0), ...tail];
  const hex = (some) => some.map((group) => group.toString(16)).join(":");
  const [start, length] = longestZeros(groups);
  return start < 0 ? `[${hex(groups)}]` : `[${hex(groups.slice(0, start))}::${hex(groups.slice(start + length))}]`;
}

const FORBIDDEN_HOST = /[\0\t\n\r #/:<>?@[\\\]^|]/;
const FORBIDDEN_DOMAIN = /[\0-\x20#%/:<>?@[\\\]^|\x7f]/;

const idna = () => requireBuiltin.library.internalBinding("idna");
const IDNA_OPTIONS = { checkBidi: true, checkJoiners: true };
const MAX_IDNA_BYTES = 16384; // ada::idna::max_domain_input_bytes

/** Ada in Node 24.24 checks direction within each label, so a numeric neighbour of an RTL label is valid. */
function asciiHost(domain, escaped) {
  if (!/[^\0-\x7f]/.test(domain)) {
    const ascii = domain.toLowerCase();
    // The simple ASCII path bypasses Ada's IDNA input limit. It also keeps malformed ACE labels.
    if (ascii.length > MAX_IDNA_BYTES && (escaped || ascii.includes("xn-"))) return null;
    return ascii;
  }
  if (domain.length > MAX_IDNA_BYTES) return null;
  if (domain.length * 3 > MAX_IDNA_BYTES) {
    let bytes = 0;
    for (const char of domain) {
      const code = char.codePointAt(0);
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (bytes > MAX_IDNA_BYTES) return null;
    }
  }
  // Split on the four IDNA separators. Let UTS 46 map case, including a final Greek capital sigma.
  const labels = domain.split(/[.\u3002\uff0e\uff61]/);
  for (let i = 0; i < labels.length; i++) {
    const ascii = idna().toASCII(labels[i], IDNA_OPTIONS);
    if (ascii === null) return null;
    labels[i] = ascii;
  }
  return labels.join(".");
}

/** Only decode the ACE labels. An opaque host retains its case and may contain invalid Punycode. */
function unicodeHost(host) {
  if (host.length > MAX_IDNA_BYTES || !host.includes("xn--")) return host;
  return host
    .split(".")
    .map((label) => {
      if (!label.startsWith("xn--") || /[A-Z]/.test(label)) return label;
      const result = idna().toUnicode(label, IDNA_OPTIONS);
      return result.error ? label : result.domain;
    })
    .join(".");
}

/** The host as it is written, or null. */
function parseHost(text, special) {
  if (text.startsWith("[")) return text.endsWith("]") ? parseIPv6(text.slice(1, -1)) : null;
  if (!special) return FORBIDDEN_HOST.test(text) ? null : percentEncode(text, "");
  let domain;
  try {
    // What is no UTF-8, or no percent-encoding, holds a character that no domain has.
    domain = decodeURIComponent(text);
  } catch {
    return null;
  }
  domain = asciiHost(domain, text.includes("%"));
  if (domain === null || domain === "" || FORBIDDEN_DOMAIN.test(domain)) return null;
  return endsInNumber(domain) ? parseIPv4(domain) : domain;
}

/** The host of a `file` URL, where `localhost` is the same as none. */
function parseFileHost(text) {
  const host = text === "" ? "" : parseHost(text, true);
  return host === "localhost" ? "" : host;
}

/** The host and the text of the port after its colon, which is undefined where there is none. */
function splitPort(text) {
  const [, host, port] = /^((?:\[[^\]]*\]?|[^:[])*)(?::(.*))?$/s.exec(text) ?? [undefined, text];
  return [host, port];
}

/** Sets the port from its digits; false where the number is too large. */
function setPort(url, digits) {
  const port = Number(digits);
  if (port > 65535) return false;
  url.port = digits === "" || port === DEFAULT_PORTS[url.scheme] ? null : port;
  return true;
}

function setAuthority(url, text) {
  const at = text.lastIndexOf("@");
  const { before: username, rest: password } = cut(text.slice(0, Math.max(at, 0)), (char) => char === ":");
  url.username = percentEncode(username, USERINFO);
  url.password = percentEncode(password.slice(1), USERINFO);
  const [host, port = ""] = splitPort(text.slice(at + 1));
  if (host === "" && (isSpecial(url.scheme) || at >= 0 || text.length > at + 1)) return false;
  url.host = host === "" ? "" : parseHost(host, isSpecial(url.scheme));
  return url.host !== null && /^[0-9]*$/.test(port) && setPort(url, port);
}

function shortenPath(url) {
  const { path } = url;
  if (url.scheme === "file" && path.length === 1 && /^[a-z]:$/i.test(path[0])) return;
  path.pop();
}

/** Adds the segments of `text` to the path. */
function addToPath(url, text) {
  const segments = isSpecial(url.scheme) ? text.split(/[/\\]/) : text.split("/");
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const isLast = index === segments.length - 1;
    const dots = segment.replace(/%2e/gi, ".");
    if (dots === "..") shortenPath(url);
    if (dots === ".." || dots === ".") {
      if (isLast) url.path.push("");
    } else if (url.scheme === "file" && url.path.length === 0 && isDriveLetter(segment))
      url.path.push(`${segment[0]}:`);
    else url.path.push(percentEncode(segment, PATH));
  }
}

/** Sets the path from `text`, all that comes after the authority but the query. */
function setPath(url, text) {
  url.path = [];
  if (text !== "" || isSpecial(url.scheme)) addToPath(url, isSlash(url, text[0]) ? text.slice(1) : text);
}

const setQuery = (url, text) => {
  url.query = percentEncode(text, isSpecial(url.scheme) ? SPECIAL_QUERY : QUERY);
};

/** The parts of `text` before and after its question mark, whose query, if any, `url` gets. */
function takeQuery(url, text) {
  const { before, rest: query } = cut(text, (char) => char === "?");
  if (query !== "") setQuery(url, query.slice(1));
  return before;
}

function parseAuthorityAndPath(url, text) {
  const { before: authority, rest } = cut(text, (char) => char === "?" || isSlash(url, char));
  if (!setAuthority(url, authority)) return false;
  setPath(url, takeQuery(url, rest));
  return true;
}

const withoutSlashes = (text) => text.replace(/^[/\\]+/, "");

/** `text` where `base` gives all that it does not say itself. */
function parseRelative(url, text, base) {
  url.scheme = base.scheme;
  if (isSlash(url, text[0]) && isSlash(url, text[1]))
    return parseAuthorityAndPath(url, isSpecial(url.scheme) ? withoutSlashes(text) : text.slice(2));
  const { username, password, host, port } = base;
  Object.assign(url, { username, password, host, port });
  addRelativePath(url, text, base);
  return true;
}

function addRelativePath(url, text, base) {
  const before = takeQuery(url, text);
  if (isSlash(url, before[0])) setPath(url, before);
  else {
    url.path = base.path.slice();
    if (text === "") url.query = base.query;
    if (before === "") return;
    shortenPath(url);
    addToPath(url, before);
  }
}

function parseFile(url, text, base) {
  url.scheme = "file";
  url.host = "";
  if (isSlash(url, text[0]) && isSlash(url, text[1])) {
    const { before: host, rest } = cut(text.slice(2), (char) => char === "?" || isSlash(url, char));
    if (isDriveLetter(host)) setPath(url, takeQuery(url, text.slice(2)));
    else {
      url.host = parseFileHost(host);
      setPath(url, takeQuery(url, rest));
    }
    return url.host !== null;
  }
  if (base === null || base.scheme !== "file") {
    setPath(url, takeQuery(url, text));
    return true;
  }
  url.host = base.host;
  if (isSlash(url, text[0])) {
    const before = takeQuery(url, text);
    url.path = !startsWithDriveLetter(text.slice(1)) && /^[a-z]:$/i.test(base.path[0]) ? [base.path[0]] : [];
    addToPath(url, before.slice(1));
  } else if (startsWithDriveLetter(text)) setPath(url, takeQuery(url, text));
  else addRelativePath(url, text, base);
  return true;
}

function parseAfterScheme(url, text, base) {
  if (url.scheme === "file") return parseFile(url, text, base);
  if (isSpecial(url.scheme)) {
    if (base !== null && base.scheme === url.scheme && !text.startsWith("//")) return parseRelative(url, text, base);
    return parseAuthorityAndPath(url, withoutSlashes(text));
  }
  if (text.startsWith("//")) return parseAuthorityAndPath(url, text.slice(2));
  const before = takeQuery(url, text);
  if (text.startsWith("/")) setPath(url, before);
  else {
    const isEnd = url.query === null && url.fragment === null;
    url.path = percentEncode(before, "");
    if (!isEnd) url.path = url.path.replace(/ $/, "%20");
  }
  return true;
}

/** The record of `input`, or null. `base` is a record or null. */
function parseRecord(input, base) {
  const trimmed = withoutTabs(input.replace(/^[\0-\x20]+/, "").replace(/[\0-\x20]+$/, ""));
  const { before: text, rest: fragment } = cut(trimmed, (char) => char === "#");
  const url = {
    scheme: "",
    username: "",
    password: "",
    host: null,
    port: null,
    path: [],
    query: null,
    fragment: fragment === "" ? null : percentEncode(fragment.slice(1), FRAGMENT),
  };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (scheme !== null) {
    url.scheme = scheme[1].toLowerCase();
    return parseAfterScheme(url, text.slice(scheme[0].length), base) ? url : null;
  }
  if (base === null) return null;
  if (typeof base.path === "string") return text === "" && fragment !== "" ? { ...base, fragment: url.fragment } : null;
  return (base.scheme === "file" ? parseFile : parseRelative)(url, text, base) ? url : null;
}

function parse(input, base) {
  const parsedBase = base === undefined ? null : parseRecord(base, null);
  return base !== undefined && parsedBase === null ? null : parseRecord(input, parsedBase);
}

/** The offsets of the last URL that `serialize` wrote, in the order `lib/internal/url.js` reads them. */
const urlComponents = new Uint32Array(9);

function serialize(url) {
  let href = `${url.scheme}:`;
  const protocolEnd = href.length;
  if (url.host !== null) href += "//";
  href += url.username;
  const usernameEnd = href.length;
  if (url.password !== "") href += `:${url.password}`;
  const hostStart = href.length;
  if (url.username !== "" || url.password !== "") href += "@";
  href += url.host ?? "";
  const hostEnd = href.length;
  if (url.port !== null) href += `:${url.port}`;
  const path = typeof url.path === "string" ? url.path : url.path.map((segment) => `/${segment}`).join("");
  if (url.host === null && path.startsWith("//")) href += "/.";
  const pathnameStart = href.length;
  href += path;
  const searchStart = url.query === null ? OMITTED : href.length;
  if (url.query !== null) href += `?${url.query}`;
  const hashStart = url.fragment === null ? OMITTED : href.length;
  if (url.fragment !== null) href += `#${url.fragment}`;
  const type = SCHEME_TYPES[url.scheme] ?? NOT_SPECIAL;
  const port = url.port ?? OMITTED;
  urlComponents.set([protocolEnd, usernameEnd, hostStart, hostEnd, port, pathnameStart, searchStart, hashStart, type]);
  return href;
}

const hasNoAuthority = (url) => url.host === null || url.host === "" || url.scheme === "file";

function updateProtocol(url, value) {
  const scheme = /^([a-z][a-z0-9+.-]*)(?::|$)/i.exec(withoutTabs(value))?.[1].toLowerCase();
  if (scheme === undefined || isSpecial(scheme) !== isSpecial(url.scheme)) return false;
  const hasAuthority = url.username !== "" || url.password !== "" || url.port !== null;
  if ((scheme === "file" && hasAuthority) || (url.scheme === "file" && url.host === "")) return false;
  url.scheme = scheme;
  if (url.port === DEFAULT_PORTS[scheme]) url.port = null;
  return true;
}

function updateHost(url, value, withPort) {
  if (typeof url.path === "string") return false;
  const { before: text } = cut(withoutTabs(value), (char) => char === "?" || char === "#" || isSlash(url, char));
  const isFile = url.scheme === "file";
  const [name, port] = isFile ? [text] : splitPort(text);
  if (port !== undefined && (!withPort || name === "")) return false;
  const hasAuthority = url.username !== "" || url.password !== "" || url.port !== null;
  if (name === "" && !isFile && (isSpecial(url.scheme) || hasAuthority)) return false;
  const host = isFile ? parseFileHost(name) : name === "" ? "" : parseHost(name, isSpecial(url.scheme));
  if (host === null) return false;
  url.host = host;
  const [digits] = /^[0-9]*/.exec(port ?? "");
  if (digits !== "") setPort(url, digits);
  return true;
}

function updatePort(url, value) {
  if (hasNoAuthority(url)) return false;
  const [digits] = /^[0-9]*/.exec(withoutTabs(value));
  return (digits !== "" || value === "") && setPort(url, digits);
}

/** By the numbers of `updateActions` in `lib/internal/url.js`: changes the record, or answers false. */
const UPDATES = [
  updateProtocol,
  (url, value) => updateHost(url, value, true),
  (url, value) => updateHost(url, value, false),
  updatePort,
  (url, value) => {
    if (hasNoAuthority(url)) return false;
    url.username = percentEncode(value, USERINFO);
    return true;
  },
  (url, value) => {
    if (hasNoAuthority(url)) return false;
    url.password = percentEncode(value, USERINFO);
    return true;
  },
  (url, value) => {
    if (typeof url.path === "string") return false;
    setPath(url, withoutTabs(value));
    // `foo:` without a path would read as a URL with an opaque one.
    if (url.host === null && url.path.length === 0) url.path.push("");
    return true;
  },
  (url, value) => {
    if (value === "") url.query = null;
    else setQuery(url, withoutTabs(value.replace(/^\?/, "")));
    return true;
  },
  (url, value) => {
    url.fragment = value === "" ? null : percentEncode(withoutTabs(value.replace(/^#/, "")), FRAGMENT);
    return true;
  },
  (url, value) => {
    const parsed = parseRecord(value, null);
    return parsed !== null && Object.assign(url, parsed);
  },
];

function invalidURL(input, base) {
  const { ERR_INVALID_URL } = requireBuiltin("internal/errors").codes;
  return new ERR_INVALID_URL(input.toWellFormed(), base?.toWellFormed());
}

module.exports.urlComponents = urlComponents;

module.exports.parse = (input, base, raiseException) => {
  const url = parse(input, base);
  if (url !== null) return serialize(url);
  if (raiseException) throw invalidURL(input, base);
};

module.exports.canParse = (input, base) => parse(input, base) !== null;

module.exports.update = (href, action, value) => {
  const url = parseRecord(href, null);
  return UPDATES[action](url, value) ? serialize(url) : false;
};

module.exports.pathToFileURL = (path, isWindows, hostname) => {
  const url = parseRecord("file://", null);
  // `[]|~` stay as they are in the path of a URL that is text.
  setPath(url, percentEncode(path, isWindows ? "%[]|~" : "%[]|~\\"));
  if (hostname !== undefined && (hostname === "" || !updateHost(url, hostname, false)))
    throw invalidURL(path, hostname);
  return serialize(url);
};

module.exports.format = (href, hash, unicode, search, auth) => {
  const url = parseRecord(href, null);
  if (unicode && url.host !== null) url.host = unicodeHost(url.host);
  if (!hash) url.fragment = null;
  if (!search) url.query = null;
  if (!auth) url.username = url.password = "";
  return serialize(url);
};

module.exports.getOrigin = (input) => {
  const url = parseRecord(input, null);
  if (url === null) throw invalidURL(input);
  if (!isSpecial(url.scheme) || url.scheme === "file") return "null";
  return serialize({ ...url, username: "", password: "", path: "", query: null, fragment: null });
};

module.exports.domainToASCII = (domain) => {
  const url = parseRecord("ws://x", null);
  return updateHost(url, domain, false) ? url.host : "";
};

module.exports.domainToUnicode = (domain) => unicodeHost(module.exports.domainToASCII(domain));
