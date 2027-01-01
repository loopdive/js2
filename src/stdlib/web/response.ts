// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Response` (Fetch Standard §5.5). */
import { Body, takeContent } from "./body.js";
import { Headers, immutableHeaders } from "./headers.js";
import { normalUrl } from "./url.js";
import { argumentCount, globalClass, isObject, text } from "./values.js";

interface ResponseOptions {
  readonly status?: number;
  readonly statusText?: string;
  readonly headers?: unknown;
}

export const NO_BODY_STATUS = [101, 204, 205, 304];
export const REDIRECT_STATUS = [301, 302, 303, 307, 308];

function statusOf(status: unknown): number {
  const code = Math.trunc(Number(status)) & 0xffff;
  if (code >= 200 && code <= 599) return code;
  throw new RangeError('init["status"] must be in the range of 200 to 599, inclusive.');
}

function statusTextOf(statusText: unknown): string {
  const reason = text(statusText);
  if (/[^\t -~\x80-\xff]/.test(reason)) throw new TypeError("Invalid statusText");
  return reason;
}

export class Response extends Body {
  #status: number;
  readonly #statusText: string;
  #type = "default";
  #url = "";
  #redirected = false;

  constructor(body: unknown = null, options: ResponseOptions | null = {}) {
    if (options !== null && !isObject(options)) throw new TypeError("Response constructor: Argument 2 is no object.");
    const status = statusOf(options?.status ?? 200);
    const statusText = statusTextOf(options?.statusText ?? "");
    const headers = new Headers(options?.headers);
    if (body !== null && NO_BODY_STATUS.includes(status))
      throw new TypeError(`Response constructor: Invalid response status code ${status}`);
    super(body, headers);
    this.#status = status;
    this.#statusText = statusText;
  }

  static json(data: unknown, options: ResponseOptions | null = {}): Response {
    argumentCount(arguments, 1, "Response.json: 1 argument required, but only 0 present.");
    const body = JSON.stringify(data);
    if (body === undefined) throw new TypeError("Value is not JSON serializable");
    const headers = new Headers(options?.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(body, { status: options?.status, statusText: options?.statusText, headers });
  }

  static redirect(url: string, status: number = 302): Response {
    argumentCount(arguments, 1, "Response.redirect: 1 argument required, but only 0 present.");
    const target = text(url);
    const location = normalUrl(target);
    if (location === null) throw new TypeError(`Failed to parse URL from ${target}`);
    if (!REDIRECT_STATUS.includes(status)) throw new RangeError(`Invalid status code ${status}`);
    return immutableResponse(new Response(null, { status, headers: { location } }));
  }

  static fetched(url: string, body: unknown, options: ResponseOptions, redirected = false): Response {
    const response = new Response(body, options);
    response.#redirected = redirected;
    response.#type = "basic";
    response.#url = url;
    return immutableResponse(response);
  }

  static error(): Response {
    const response = new Response();
    response.#status = 0;
    response.#type = "error";
    return immutableResponse(response);
  }

  get type(): string {
    return this.#type;
  }

  get url(): string {
    return this.#url;
  }

  get redirected(): boolean {
    return this.#redirected;
  }

  get status(): number {
    return this.#status;
  }

  get ok(): boolean {
    return this.#status >= 200 && this.#status <= 299;
  }

  get statusText(): string {
    return this.#statusText;
  }

  clone(): Response {
    const body = takeContent(this, true);
    const copy = new Response(body, { statusText: this.#statusText, headers: this.headers });
    copy.#status = this.#status;
    copy.#type = this.#type;
    copy.#url = this.#url;
    copy.#redirected = this.#redirected;
    if (immutableHeaders.has(this.headers)) immutableHeaders.add(copy.headers);
    return copy;
  }
}

function immutableResponse(response: Response): Response {
  immutableHeaders.add(response.headers);
  return response;
}

export const fetchedResponse = Response.fetched;
Reflect.deleteProperty(Response, "fetched");
Object.defineProperty(globalThis, "Response", globalClass(Response));
