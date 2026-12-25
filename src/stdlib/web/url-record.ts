// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9351) The parser of the URL Standard (§4.4), its states written as one function for each part of a URL.
 */
import { CONTROLS, escapeText, FRAGMENT, PATH, QUERY, SPECIAL_QUERY, USERINFO } from "./percent-encoding.js";
import { parseHost } from "./url-host.js";

export interface UrlRecord {
  scheme: string;
  username: string;
  password: string;
  host: string | null;
  port: number | null;
  /** The segments, or a string where the Standard calls the path opaque. */
  path: string[] | string;
  query: string | null;
  fragment: string | null;
}

/** The port of a special scheme, null for `file`; no other scheme has a row. */
const DEFAULT_PORTS = new Map<string, number | null>([
  ["http", 80],
  ["https", 443],
  ["ws", 80],
  ["wss", 443],
  ["ftp", 21],
  ["file", null],
]);

export const isSpecial = ({ scheme }: UrlRecord): boolean => DEFAULT_PORTS.has(scheme);
const isSlash = (url: UrlRecord, char: string | undefined): boolean =>
  char === "/" || (char === "\\" && isSpecial(url));
/** As a path holds it, with a colon. */
const isDrive = (segment: string | undefined): boolean => /^[a-z]:$/i.test(segment ?? "");
const isDriveLetter = (text: string): boolean => /^[a-z][:|]$/i.test(text);
const startsWithDriveLetter = (text: string): boolean => /^[a-z][:|](?:[/\\?]|$)/i.test(text);
const withoutTabs = (text: string): string => text.replace(/[\t\n\r]/g, "");
const withoutSlashes = (text: string): string => text.replace(/^[/\\]+/, "");

/** `text` before and after the first character that `isEnd` accepts. */
function cut(text: string, isEnd: (char: string) => boolean): [string, string] {
  let index = 0;
  while (index < text.length && !isEnd(text[index]!)) index++;
  return [text.slice(0, index), text.slice(index)];
}

/** The host of a `file` URL, where `localhost` is the same as none. */
function parseFileHost(text: string): string | null {
  const host = text === "" ? "" : parseHost(text, true);
  return host === "localhost" ? "" : host;
}

/** The host and the text of the port after its colon, which is undefined where there is none. */
function splitPort(text: string): [string, string | undefined] {
  const match = /^((?:\[[^\]]*\]?|[^:[])*)(?::(.*))?$/s.exec(text);
  return match === null ? [text, undefined] : [match[1]!, match[2]];
}

/** Sets the port from its digits; false where the number is too large. */
function setPort(url: UrlRecord, digits: string): boolean {
  const port = Number(digits);
  if (port > 65535) return false;
  url.port = digits === "" || port === DEFAULT_PORTS.get(url.scheme) ? null : port;
  return true;
}

function setAuthority(url: UrlRecord, text: string): boolean {
  const at = text.lastIndexOf("@");
  const [username, password] = cut(text.slice(0, Math.max(at, 0)), (char) => char === ":");
  url.username = escapeText(username, USERINFO);
  url.password = escapeText(password.slice(1), USERINFO);
  const [host, port = ""] = splitPort(text.slice(at + 1));
  if (host === "" && (isSpecial(url) || at >= 0 || text.length > at + 1)) return false;
  url.host = host === "" ? "" : parseHost(host, isSpecial(url));
  return url.host !== null && /^[0-9]*$/.test(port) && setPort(url, port);
}

function shortenPath(url: UrlRecord, path: string[]): void {
  if (url.scheme !== "file" || path.length !== 1 || !isDrive(path[0])) path.pop();
}

/** `path` with the segments of `text`. */
function addToPath(url: UrlRecord, path: string[], text: string): string[] {
  const segments = isSpecial(url) ? text.split(/[/\\]/) : text.split("/");
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    const dots = segment.includes(".") || segment.includes("%") ? segment.replace(/%2e/gi, ".") : segment;
    if (dots === "..") shortenPath(url, path);
    if (dots === ".." || dots === ".") {
      if (index === segments.length - 1) path.push("");
    } else if (url.scheme === "file" && path.length === 0 && isDriveLetter(segment)) path.push(`${segment[0]}:`);
    else path.push(escapeText(segment, PATH));
  }
  return path;
}

/** Sets the path from `text`, all that comes after the authority but the query. */
function setPath(url: UrlRecord, text: string): void {
  url.path = [];
  if (text !== "" || isSpecial(url)) url.path = addToPath(url, [], isSlash(url, text[0]) ? text.slice(1) : text);
}

function setQuery(url: UrlRecord, text: string): void {
  url.query = escapeText(text, isSpecial(url) ? SPECIAL_QUERY : QUERY);
}

/** `text` before its question mark; the query after it, if any, `url` gets. */
function takeQuery(url: UrlRecord, text: string): string {
  const mark = text.indexOf("?");
  if (mark < 0) return text;
  setQuery(url, text.slice(mark + 1));
  return text.slice(0, mark);
}

function parseAuthorityAndPath(url: UrlRecord, text: string): boolean {
  const [authority, rest] = cut(text, (char) => char === "?" || isSlash(url, char));
  if (!setAuthority(url, authority)) return false;
  setPath(url, takeQuery(url, rest));
  return true;
}

function addRelativePath(url: UrlRecord, text: string, base: UrlRecord): void {
  const before = takeQuery(url, text);
  if (isSlash(url, before[0])) {
    setPath(url, before);
    return;
  }
  const path = [...base.path];
  url.path = path;
  if (text === "") url.query = base.query;
  if (before === "") return;
  shortenPath(url, path);
  addToPath(url, path, before);
}

/** `text` where `base` gives all that it does not say itself. */
function parseRelative(url: UrlRecord, text: string, base: UrlRecord): boolean {
  url.scheme = base.scheme;
  if (isSlash(url, text[0]) && isSlash(url, text[1]))
    return parseAuthorityAndPath(url, isSpecial(url) ? withoutSlashes(text) : text.slice(2));
  url.username = base.username;
  url.password = base.password;
  url.host = base.host;
  url.port = base.port;
  addRelativePath(url, text, base);
  return true;
}

function parseFile(url: UrlRecord, text: string, base: UrlRecord | null): boolean {
  url.scheme = "file";
  url.host = "";
  if (isSlash(url, text[0]) && isSlash(url, text[1])) {
    const [host, rest] = cut(text.slice(2), (char) => char === "?" || isSlash(url, char));
    const namesDrive = isDriveLetter(host);
    if (!namesDrive) url.host = parseFileHost(host);
    setPath(url, takeQuery(url, namesDrive ? text.slice(2) : rest));
    return url.host !== null;
  }
  if (base === null || base.scheme !== "file") setPath(url, takeQuery(url, text));
  else {
    url.host = base.host;
    if (isSlash(url, text[0])) {
      const before = takeQuery(url, text);
      const keepsDrive = !startsWithDriveLetter(text.slice(1)) && isDrive(base.path[0]);
      url.path = addToPath(url, keepsDrive ? [base.path[0]!] : [], before.slice(1));
    } else if (startsWithDriveLetter(text)) setPath(url, takeQuery(url, text));
    else addRelativePath(url, text, base);
  }
  return true;
}

function parseAfterScheme(url: UrlRecord, text: string, base: UrlRecord | null): boolean {
  if (url.scheme === "file") return parseFile(url, text, base);
  if (isSpecial(url)) {
    if (base !== null && base.scheme === url.scheme && !text.startsWith("//")) return parseRelative(url, text, base);
    return parseAuthorityAndPath(url, withoutSlashes(text));
  }
  if (text.startsWith("//")) return parseAuthorityAndPath(url, text.slice(2));
  const before = takeQuery(url, text);
  if (text.startsWith("/")) setPath(url, before);
  else {
    const path = escapeText(before, CONTROLS);
    url.path = url.query === null && url.fragment === null ? path : path.replace(/ $/, "%20");
  }
  return true;
}

/** The record of `input`, or null. */
export function parseRecord(input: string, base: UrlRecord | null): UrlRecord | null {
  const trimmed = withoutTabs(input.replace(/^[\0-\x20]+/, "").replace(/[\0-\x20]+$/, ""));
  const [text, fragment] = cut(trimmed, (char) => char === "#");
  const url: UrlRecord = {
    scheme: "",
    username: "",
    password: "",
    host: null,
    port: null,
    path: [],
    query: null,
    fragment: fragment === "" ? null : escapeText(fragment.slice(1), FRAGMENT),
  };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (scheme !== null) {
    url.scheme = scheme[1]!.toLowerCase();
    return parseAfterScheme(url, text.slice(scheme[0].length), base) ? url : null;
  }
  if (base === null) return null;
  if (typeof base.path === "string") return text === "" && fragment !== "" ? { ...base, fragment: url.fragment } : null;
  return (base.scheme === "file" ? parseFile : parseRelative)(url, text, base) ? url : null;
}

export const portOf = ({ port }: UrlRecord): string => (port === null ? "" : `:${port}`);

export const pathOf = ({ path }: UrlRecord): string =>
  typeof path === "string" ? path : path.map((segment) => `/${segment}`).join("");

export function serializeRecord(url: UrlRecord): string {
  const password = url.password === "" ? "" : `:${url.password}`;
  const credentials = url.username === "" && password === "" ? "" : `${url.username}${password}@`;
  const path = pathOf(url);
  // Without a host, `//` would read as the start of one.
  const authority =
    url.host === null ? (path.startsWith("//") ? "/." : "") : `//${credentials}${url.host}${portOf(url)}`;
  const query = url.query === null ? "" : `?${url.query}`;
  return `${url.scheme}:${authority}${path}${query}${url.fragment === null ? "" : `#${url.fragment}`}`;
}

const hasCredentialsOrPort = ({ username, password, port }: UrlRecord): boolean =>
  username !== "" || password !== "" || port !== null;

export const hasNoAuthority = ({ host, scheme }: UrlRecord): boolean =>
  host === null || host === "" || scheme === "file";

export function updateProtocol(url: UrlRecord, value: string): void {
  const scheme = /^([a-z][a-z0-9+.-]*)(?::|$)/i.exec(withoutTabs(value))?.[1]!.toLowerCase();
  if (scheme === undefined || DEFAULT_PORTS.has(scheme) !== isSpecial(url)) return;
  if ((scheme === "file" && hasCredentialsOrPort(url)) || (url.scheme === "file" && url.host === "")) return;
  url.scheme = scheme;
  if (url.port === DEFAULT_PORTS.get(scheme)) url.port = null;
}

export function updateHost(url: UrlRecord, value: string, withPort: boolean): void {
  if (typeof url.path === "string") return;
  const [text] = cut(withoutTabs(value), (char) => char === "?" || char === "#" || isSlash(url, char));
  const isFile = url.scheme === "file";
  const [name, port] = isFile ? [text, undefined] : splitPort(text);
  if (port !== undefined && (!withPort || name === "")) return;
  if (name === "" && !isFile && (isSpecial(url) || hasCredentialsOrPort(url))) return;
  const host = isFile ? parseFileHost(name) : name === "" ? "" : parseHost(name, isSpecial(url));
  if (host === null) return;
  url.host = host;
  const digits = /^[0-9]*/.exec(port ?? "")![0];
  if (digits !== "") setPort(url, digits);
}

export function updatePort(url: UrlRecord, value: string): void {
  const digits = /^[0-9]*/.exec(withoutTabs(value))![0];
  if (digits !== "" || value === "") setPort(url, digits);
}

export function updatePath(url: UrlRecord, value: string): void {
  if (typeof url.path === "string") return;
  setPath(url, withoutTabs(value));
  // `foo:` without a path would read as a URL with an opaque one.
  if (url.host === null && url.path.length === 0) url.path = [""];
}

export function updateQuery(url: UrlRecord, value: string): void {
  if (value === "") url.query = null;
  else setQuery(url, withoutTabs(value.replace(/^\?/, "")));
}

export function updateFragment(url: UrlRecord, value: string): void {
  url.fragment = value === "" ? null : escapeText(withoutTabs(value.replace(/^#/, "")), FRAGMENT);
}
