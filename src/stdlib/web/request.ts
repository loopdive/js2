// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Request` (Fetch Standard §5.4), without a page and without a network. */
import { AbortController, AbortSignal } from "./abort.js";
import { Body, takeContent } from "./body.js";
import { Headers } from "./headers.js";
import { ReadableStream } from "./streams.js";
import { normalUrl, URL } from "./url.js";
import { argumentCount, globalClass, isObject, isToken, text } from "./values.js";

/** What a request says about how it wants to be sent; js2 only keeps it. */
const SETTINGS = {
  cache: "default",
  credentials: "same-origin",
  integrity: "",
  keepalive: false,
  mode: "cors",
  redirect: "follow",
  referrer: "about:client",
  referrerPolicy: "",
};

/** The words a program may give for a setting that is not free. */
const WORDS: Partial<Record<keyof typeof SETTINGS, string>> = {
  cache: "default no-store reload no-cache force-cache only-if-cached",
  credentials: "omit same-origin include",
  mode: "cors no-cors same-origin",
  redirect: "follow error manual",
  referrerPolicy:
    " no-referrer no-referrer-when-downgrade same-origin origin strict-origin origin-when-cross-origin " +
    "strict-origin-when-cross-origin unsafe-url",
};

type Settings = typeof SETTINGS;

export interface RequestOptions extends Partial<Settings> {
  readonly method?: string;
  readonly headers?: unknown;
  readonly body?: unknown;
  readonly signal?: AbortSignal | null;
  readonly duplex?: string;
}

function methodOf(method: string): string {
  if (!isToken(method)) throw new TypeError(`'${method}' is not a valid HTTP method.`);
  const upper = method.toUpperCase();
  if (["CONNECT", "TRACE", "TRACK"].includes(upper)) throw new TypeError(`'${method}' HTTP method is unsupported.`);
  return ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"].includes(upper) && upper !== "PATCH"
    ? upper
    : method;
}

function urlOf(input: unknown): string {
  const spelled = text(input);
  const url = URL.parse(spelled);
  if (url === null) throw new TypeError(`Failed to parse URL from ${spelled}`);
  if (url.username || url.password)
    throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${spelled}`);
  return url.href;
}

function settingsOf(init: RequestOptions, inherited: Settings, method: string): Settings {
  const settings: Record<string, unknown> = { ...inherited };
  for (const name of Object.keys(SETTINGS) as (keyof Settings)[]) {
    if (init[name] === undefined) continue;
    const value = name === "keepalive" ? Boolean(init[name]) : text(init[name]);
    if (WORDS[name] !== undefined && !WORDS[name].split(" ").includes(value as string))
      throw new TypeError(`Request constructor: ${value} is not an accepted ${name}`);
    settings[name] = name === "referrer" ? referrerOf(value as string) : value;
  }
  if (settings.cache === "only-if-cached" && settings.mode !== "same-origin")
    throw new TypeError("'only-if-cached' can be set only with 'same-origin' mode");
  if (settings.mode === "no-cors" && !["GET", "HEAD", "POST"].includes(method))
    throw new TypeError(`'${method}' is unsupported in no-cors mode.`);
  return settings as Settings;
}

/** A referrer is a URL, no referrer (the empty text) or the client itself. */
function referrerOf(value: string): string {
  if (value === "") return value;
  const href = normalUrl(value);
  if (href === null) throw new TypeError(`Referrer "${value}" is not a valid URL.`);
  return href;
}

/** A request's own signal, which follows `source`. */
const follow = (source: AbortSignal | null | undefined): AbortSignal =>
  source ? AbortSignal.any([source]) : new AbortController().signal;

export class Request extends Body {
  readonly #url: string;
  readonly #method: string;
  readonly #signal: AbortSignal;
  readonly #settings: Settings;

  constructor(input: string | URL | Request, options: RequestOptions | null = {}) {
    argumentCount(arguments, 1, "Request constructor: 1 argument required, but only 0 present.");
    if (options !== null && !isObject(options)) throw new TypeError("Request constructor: Argument 2 is no object.");
    const init = options ?? {};
    const from = input instanceof Request ? input : undefined;
    const url = from ? from.#url : urlOf(input);
    const method = init.method === undefined ? (from ? from.#method : "GET") : methodOf(text(init.method));
    const settings = settingsOf(init, from ? from.#settings : SETTINGS, method);
    const headers = new Headers(init.headers ?? from?.headers);
    const hasBody = init.body !== undefined && init.body !== null;
    if ((hasBody || (from?.body && init.body === undefined)) && (method === "GET" || method === "HEAD"))
      throw new TypeError("Request with GET/HEAD method cannot have body.");
    if (init.body instanceof ReadableStream && init.duplex !== "half")
      throw new TypeError("RequestInit: duplex option is required when sending a body.");
    // Last, because it uses up the body of `from`.
    super(!hasBody && from ? takeContent(from, false) : init.body, headers);
    this.#url = url;
    this.#method = method;
    this.#signal = follow(init.signal === undefined ? from?.signal : init.signal);
    this.#settings = settings;
  }

  get method(): string {
    return this.#method;
  }

  get url(): string {
    return this.#url;
  }

  get signal(): AbortSignal {
    return this.#signal;
  }

  get destination(): string {
    return "";
  }

  get duplex(): string {
    return "half";
  }

  get cache(): string {
    return this.#settings.cache;
  }

  get credentials(): string {
    return this.#settings.credentials;
  }

  get integrity(): string {
    return this.#settings.integrity;
  }

  get keepalive(): boolean {
    return this.#settings.keepalive;
  }

  get mode(): string {
    return this.#settings.mode;
  }

  get redirect(): string {
    return this.#settings.redirect;
  }

  get referrer(): string {
    return this.#settings.referrer;
  }

  get referrerPolicy(): string {
    return this.#settings.referrerPolicy;
  }

  clone(): Request {
    const body = takeContent(this, true);
    return new Request(this.#url, {
      ...this.#settings,
      method: this.#method,
      headers: this.headers,
      body,
      duplex: "half",
      signal: this.#signal,
    });
  }
}

Object.defineProperty(globalThis, "Request", globalClass(Request));
