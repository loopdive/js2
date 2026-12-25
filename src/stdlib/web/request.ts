// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Request` (Fetch Standard §5.4), without a page and without a network. */
import { AbortController, AbortSignal } from "./abort.js";
import { Body, takeContent } from "./body.js";
import { Headers } from "./headers.js";
import { URL } from "./url.js";
import { argumentCount, defineClass, text } from "./values.js";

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

type Settings = typeof SETTINGS;

interface RequestOptions extends Partial<Settings> {
  readonly method?: string;
  readonly headers?: unknown;
  readonly body?: unknown;
  readonly signal?: AbortSignal | null;
  readonly duplex?: string;
}

function methodOf(method: string): string {
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(method)) throw new TypeError(`'${method}' is not a valid HTTP method.`);
  const upper = method.toUpperCase();
  if (["CONNECT", "TRACE", "TRACK"].includes(upper)) throw new TypeError(`'${method}' HTTP method is unsupported.`);
  return ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"].includes(upper) && upper !== "PATCH"
    ? upper
    : method;
}

function urlOf(input: unknown): string {
  const spelled = text(input);
  if (!URL.canParse(spelled)) throw new TypeError(`Failed to parse URL from ${spelled}`);
  const url = new URL(spelled);
  if (url.username || url.password)
    throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${spelled}`);
  return url.href;
}

/** A referrer is a URL, no referrer (the empty text) or the client itself. */
function referrerOf(value: string): string {
  if (value === "") return value;
  if (!URL.canParse(value)) throw new TypeError(`Referrer "${value}" is not a valid URL.`);
  return new URL(value).href;
}

/** A request's own signal, which follows `source`. */
const follow = (source: AbortSignal | null | undefined): AbortSignal =>
  source ? AbortSignal.any([source]) : new AbortController().signal;

class Request extends Body {
  readonly #url: string;
  readonly #method: string;
  readonly #signal: AbortSignal;
  readonly #settings: Settings;

  constructor(input: string | URL | Request, options: RequestOptions | null = {}) {
    argumentCount(arguments, 1, "Request constructor: 1 argument required, but only 0 present.");
    const init = options ?? {};
    const from = input instanceof Request ? input : undefined;
    const url = from ? from.#url : urlOf(input);
    const method = init.method === undefined ? (from ? from.#method : "GET") : methodOf(text(init.method));
    const hasBody = init.body !== undefined && init.body !== null;
    if ((hasBody || (from?.body && init.body === undefined)) && (method === "GET" || method === "HEAD"))
      throw new TypeError("Request with GET/HEAD method cannot have body.");
    const taken = !hasBody && from ? takeContent(from, false) : init.body;
    super(taken, new Headers(init.headers ?? from?.headers));
    this.#url = url;
    this.#method = method;
    this.#signal = follow(init.signal === undefined ? from?.signal : init.signal);
    const settings: Record<string, unknown> = { ...(from ? from.#settings : SETTINGS) };
    for (const name of Object.keys(SETTINGS) as (keyof Settings)[])
      if (init[name] !== undefined) settings[name] = name === "keepalive" ? Boolean(init[name]) : text(init[name]);
    if (init.referrer !== undefined) settings.referrer = referrerOf(text(init.referrer));
    this.#settings = settings as Settings;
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
      signal: this.#signal,
    });
  }
}

defineClass(Request);
