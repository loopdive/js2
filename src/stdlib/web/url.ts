// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `URL` (URL Standard §6.1) and its parameters. */
import { escapeText, USERINFO } from "./percent-encoding.js";
import { onChange, replacePairs, serializeForm, URLSearchParams } from "./search-params.js";
import {
  hasNoAuthority,
  isSpecial,
  parseRecord,
  pathOf,
  portOf,
  serializeRecord,
  updateFragment,
  updateHost,
  updatePath,
  updatePort,
  updateProtocol,
  updateQuery,
  type UrlRecord,
} from "./url-record.js";
import { argumentCount, globalClass, text } from "./values.js";

function parse(input: string, base: string | undefined): UrlRecord | null {
  const baseRecord = base === undefined ? null : parseRecord(base, null);
  return base !== undefined && baseRecord === null ? null : parseRecord(input, baseRecord);
}

/** `input` as a URL is written, or null if it is none. */
export function normalUrl(input: string): string | null {
  const record = parseRecord(input, null);
  return record && serializeRecord(record);
}

/** What node throws for `input`. */
function invalidUrl(input: string, base?: string): TypeError {
  const error = new TypeError("Invalid URL");
  Object.assign(error, { code: "ERR_INVALID_URL", input }, base === undefined ? {} : { base });
  return error;
}

class URL {
  #record: UrlRecord;
  #params: URLSearchParams | undefined;

  constructor(input: string | URL, base: string | URL | undefined = undefined) {
    argumentCount(arguments, 1, 'The "url" argument must be specified');
    const [url, from] = [text(input), base === undefined ? undefined : text(base)];
    const record = parse(url, from);
    if (record === null) throw invalidUrl(url, from);
    this.#record = record;
  }

  static canParse(input: string, base: string | undefined = undefined): boolean {
    argumentCount(arguments, 1, 'The "url" argument must be specified');
    return parse(text(input), base === undefined ? undefined : text(base)) !== null;
  }

  static parse(input: string, base: string | undefined = undefined): URL | null {
    argumentCount(arguments, 1, 'The "url" argument must be specified');
    return URL.canParse(input, base) ? new URL(input, base) : null;
  }

  /** The parameters, if somebody holds them, are those of the query. */
  #refreshParams(): void {
    if (this.#params) replacePairs(this.#params, this.#record.query ?? "");
  }

  toString(): string {
    return serializeRecord(this.#record);
  }

  toJSON(): string {
    return serializeRecord(this.#record);
  }

  get href(): string {
    return serializeRecord(this.#record);
  }

  set href(value: string) {
    const url = text(value);
    const record = parseRecord(url, null);
    if (record === null) throw invalidUrl(url);
    this.#record = record;
    this.#refreshParams();
  }

  get origin(): string {
    const url = this.#record;
    if (url.scheme === "blob") {
      const inner = parseRecord(pathOf(url), null);
      return inner !== null && /^https?$/.test(inner.scheme)
        ? `${inner.scheme}://${inner.host}${portOf(inner)}`
        : "null";
    }
    return isSpecial(url) && url.scheme !== "file" ? `${url.scheme}://${url.host}${portOf(url)}` : "null";
  }

  get protocol(): string {
    return `${this.#record.scheme}:`;
  }

  set protocol(value: string) {
    updateProtocol(this.#record, text(value));
  }

  get username(): string {
    return this.#record.username;
  }

  set username(value: string) {
    const username = text(value);
    if (!hasNoAuthority(this.#record)) this.#record.username = escapeText(username, USERINFO);
  }

  get password(): string {
    return this.#record.password;
  }

  set password(value: string) {
    const password = text(value);
    if (!hasNoAuthority(this.#record)) this.#record.password = escapeText(password, USERINFO);
  }

  get host(): string {
    return `${this.#record.host ?? ""}${portOf(this.#record)}`;
  }

  set host(value: string) {
    updateHost(this.#record, text(value), true);
  }

  get hostname(): string {
    return this.#record.host ?? "";
  }

  set hostname(value: string) {
    updateHost(this.#record, text(value), false);
  }

  get port(): string {
    return portOf(this.#record).slice(1);
  }

  set port(value: string) {
    const port = text(value);
    if (!hasNoAuthority(this.#record)) updatePort(this.#record, port);
  }

  get pathname(): string {
    return pathOf(this.#record);
  }

  set pathname(value: string) {
    updatePath(this.#record, text(value));
  }

  get search(): string {
    return this.#record.query ? `?${this.#record.query}` : "";
  }

  set search(value: string) {
    updateQuery(this.#record, text(value));
    this.#refreshParams();
  }

  get searchParams(): URLSearchParams {
    if (this.#params === undefined) {
      this.#params = new URLSearchParams();
      this.#refreshParams();
      onChange(this.#params, (pairs) => {
        this.#record.query = pairs.length === 0 ? null : serializeForm(pairs as [string, string][]);
      });
    }
    return this.#params;
  }

  get hash(): string {
    return this.#record.fragment ? `#${this.#record.fragment}` : "";
  }

  set hash(value: string) {
    updateFragment(this.#record, text(value));
  }
}

Object.defineProperty(globalThis, "URL", globalClass(URL));
Object.defineProperty(globalThis, "URLSearchParams", globalClass(URLSearchParams, true));
export { URL };
