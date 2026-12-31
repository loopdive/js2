// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What HTTP asks of the headers and the body that arrive on a stream (RFC 9113, section 8), as strictly as nghttp2. */

/** Whether a header reaches the program, is passed over, or breaks the message. */
export const TAKEN = 0;
export const PASSED_OVER = 1;
export const BROKEN = 2;

const NAME = /^[!#$%&'*+\-.0-9^_`a-z|~]+$/;
/** A name whose first wrong character is a large letter. */
const CAPITAL_NAME = /^[!#$%&'*+\-.0-9^_`a-z|~]*[A-Z]/;
const VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
const EDGE_SPACE = /^[ \t]|[ \t]$/;
const AUTHORITY = /^[!$%&'()*+,\-.0-9:;=A-Z[\]_a-z~]*$/;
const METHOD = /^[!#$%&'*+\-.0-9A-Z^_`a-z|~]+$/;
const PATH = /^[\x21-\x7e\x80-\xff]*$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+\-.]*$/;
const SIZE = /^\d{1,19}$/;
const STATUS = /^\d{3}$/;
/** What belongs to a connection of HTTP/1. */
const OF_CONNECTION = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"]);
const PSEUDO_CHECKS: Record<string, RegExp> = {
  ":authority": AUTHORITY,
  ":method": METHOD,
  ":path": PATH,
  ":scheme": SCHEME,
  ":protocol": VALUE,
};

const hundred = (status: number): number => Math.trunc(status / 100);

export class MessageRules {
  /** The method of the request that a stream carries. */
  method = "";
  /** Whether this end has answered only in part, with a status below 200. */
  expectsFinal = false;
  status = -1;
  /** The headers that count for the whole message, with their values. */
  #seen = new Map<string, string>();
  #isPastPseudo = false;
  #size = -1;
  #received = 0;
  readonly #allowsEdgeSpace: boolean;

  constructor(allowsEdgeSpace: boolean) {
    this.#allowsEdgeSpace = allowsEdgeSpace;
  }

  /** What to do with a header of a request (`allowsProtocol` where RFC 8441 is on), an answer or, after the body, a trailer. */
  header(name: string, value: string, isRequest: boolean, isTrailer: boolean, allowsProtocol: boolean): number {
    if (name === "") {
      this.#isPastPseudo = true;
      return PASSED_OVER;
    }
    if (name.startsWith(":")) {
      if (isTrailer || this.#isPastPseudo) return BROKEN;
      return isRequest ? this.#requestPseudo(name, value, allowsProtocol) : this.#answerPseudo(name, value);
    }
    this.#isPastPseudo = true;
    if (!NAME.test(name)) return CAPITAL_NAME.test(name) ? BROKEN : PASSED_OVER;
    if (OF_CONNECTION.has(name)) return BROKEN;
    if (name === "te") return value.toLowerCase() === "trailers" ? TAKEN : BROKEN;
    if (name === "content-length") return this.#contentLength(value, isRequest);
    if (name === "host" && isRequest) {
      if (!AUTHORITY.test(value)) return PASSED_OVER;
      return this.#once(name, value);
    }
    return this.#isValue(value) ? TAKEN : PASSED_OVER;
  }

  #isValue(value: string): boolean {
    return VALUE.test(value) && (this.#allowsEdgeSpace || !EDGE_SPACE.test(value));
  }

  /** Those that a message has only once, and never empty. */
  #once(name: string, value: string): number {
    if (this.#seen.has(name) || value === "") return BROKEN;
    this.#seen.set(name, value);
    return TAKEN;
  }

  #requestPseudo(name: string, value: string, allowsProtocol: boolean): number {
    const check = PSEUDO_CHECKS[name];
    if (check === undefined || !check.test(value)) return BROKEN;
    if (name === ":protocol" && (!allowsProtocol || EDGE_SPACE.test(value))) return BROKEN;
    if (name === ":method") this.method = value;
    return this.#once(name, value);
  }

  #answerPseudo(name: string, value: string): number {
    if (name !== ":status" || this.#once(name, value) === BROKEN || !STATUS.test(value)) return BROKEN;
    this.status = Number(value);
    return this.status === 101 ? BROKEN : TAKEN;
  }

  #contentLength(value: string, isRequest: boolean): number {
    if (!isRequest && this.status === 204) {
      if (this.#size !== -1 || value !== "0") return BROKEN;
      this.#size = 0;
      return PASSED_OVER;
    }
    if (!isRequest && hundred(this.status) === 1) return BROKEN;
    if (!isRequest && hundred(this.status) === 2 && this.method === "CONNECT") return PASSED_OVER;
    if (this.#size !== -1 || !SIZE.test(value)) return BROKEN;
    this.#size = Number(value);
    return TAKEN;
  }

  /** Whether the headers of a request are whole; those of a promise tell nothing of the answer to come. */
  endRequest(isPromise: boolean): boolean {
    const seen = this.#seen;
    const hasProtocol = seen.has(":protocol");
    if (this.method === "CONNECT" && !hasProtocol) {
      if (seen.has(":scheme") || seen.has(":path") || !seen.has(":authority")) return false;
      this.#size = -1;
    } else {
      if (!seen.has(":method") || !seen.has(":path") || !seen.has(":scheme")) return false;
      if (!seen.has(":authority") && !seen.has("host")) return false;
      if (hasProtocol && (this.method !== "CONNECT" || !seen.has(":authority"))) return false;
      const path = seen.get(":path")!;
      const isWeb = /^https?$/i.test(seen.get(":scheme")!);
      if (isWeb && !path.startsWith("/") && !(this.method === "OPTIONS" && path === "*")) return false;
    }
    if (isPromise) this.#forget();
    return true;
  }

  /** Whether the headers of an answer are whole; after a status below 200 others follow. */
  endAnswer(): boolean {
    if (!this.#seen.has(":status")) return false;
    this.expectsFinal = hundred(this.status) === 1;
    if (this.expectsFinal) this.#forget();
    else if (this.method === "HEAD" || this.status === 304 || this.status === 204) this.#size = 0;
    else if (this.method === "CONNECT") this.#size = -1;
    return true;
  }

  #forget(): void {
    this.#seen = new Map();
    this.#isPastPseudo = false;
    this.#size = -1;
    this.status = -1;
  }

  /** Whether so many bytes more may come. */
  data(count: number): boolean {
    this.#received += count;
    return !this.expectsFinal && (this.#size === -1 || this.#received <= this.#size);
  }

  /** Whether the message may end here. */
  end(): boolean {
    return !this.expectsFinal && (this.#size === -1 || this.#received === this.#size);
  }
}
