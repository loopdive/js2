// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9351) The library of `src/stdlib/web`: the classes of the web platform that need no page and no network. A program
 * gets the parts whose globals it names, with those they are built from, as one module.
 */
import {
  WEB_ABORT,
  WEB_BASE64,
  WEB_BLOBS,
  WEB_CLONE,
  WEB_CRYPTO,
  WEB_EVENT_HANDLERS,
  WEB_EVENTS,
  WEB_EXCEPTION,
  WEB_FORMS,
  WEB_HEADERS,
  WEB_MESSAGES,
  WEB_PORTS,
  WEB_STREAM_QUEUE,
  WEB_STREAMS,
  WEB_THREADLESS,
  WEB_URLS,
  WEB_UTF8,
  WEB_VALUES,
  WEB_WRITABLE_STREAMS,
} from "../stdlib/generated/web-library.js";
import { THREADLESS_WORKER_THREADS } from "../shared/contracts/thread-host.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";
import { MICROTASK_LIBRARY, PERFORMANCE_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";

const part = (name: string, text: string, globals: readonly string[], uses: readonly SourceSupply[]) =>
  librarySupply(`web-${name}`, text, globals, { uses });

const VALUES = part("values", WEB_VALUES, [], []);
const UTF8 = part("utf8", WEB_UTF8, [], []);
const URLS = part("urls", WEB_URLS, ["URL", "URLSearchParams"], [VALUES, UTF8]);
const HEADERS = part("headers", WEB_HEADERS, ["Headers"], [VALUES]);
export const EXCEPTION_LIBRARY = part("exception", WEB_EXCEPTION, ["DOMException"], [VALUES]);
const BASE64 = part("base64", WEB_BASE64, ["btoa", "atob"], [EXCEPTION_LIBRARY]);
const CLONE = part("clone", WEB_CLONE, ["structuredClone"], [EXCEPTION_LIBRARY]);
const EVENTS = part(
  "events",
  WEB_EVENTS,
  ["Event", "CustomEvent", "EventTarget"],
  [VALUES, MICROTASK_LIBRARY, PERFORMANCE_LIBRARY],
);
const EVENT_HANDLERS = part("event-handlers", WEB_EVENT_HANDLERS, [], [EVENTS]);
const ABORT = part(
  "abort",
  WEB_ABORT,
  ["AbortController", "AbortSignal"],
  [EXCEPTION_LIBRARY, EVENT_HANDLERS, TIMER_LIBRARY],
);
const PORTS = part(
  "ports",
  WEB_PORTS,
  ["MessageChannel", "MessagePort", "MessageEvent"],
  [CLONE, EVENT_HANDLERS, TIMER_LIBRARY],
);
const THREADLESS = part("threadless", WEB_THREADLESS, [THREADLESS_WORKER_THREADS.global], [PORTS]);
const STREAM_QUEUE = part("stream-queue", WEB_STREAM_QUEUE, [], []);
const STREAMS = part(
  "streams",
  WEB_STREAMS,
  ["ReadableStream", "ReadableStreamDefaultReader", "ReadableStreamDefaultController"],
  [VALUES, STREAM_QUEUE],
);
const WRITABLE_STREAMS = part(
  "writable-streams",
  WEB_WRITABLE_STREAMS,
  ["WritableStream", "WritableStreamDefaultWriter", "WritableStreamDefaultController"],
  [VALUES, STREAM_QUEUE, ABORT],
);
const BLOBS = part("blobs", WEB_BLOBS, ["Blob", "File"], [UTF8, STREAMS]);
const FORMS = part("forms", WEB_FORMS, ["FormData"], [BLOBS]);
const MESSAGES = part("messages", WEB_MESSAGES, ["Request", "Response"], [URLS, HEADERS, ABORT, FORMS]);

/** Its random bits come from the host. */
export const CRYPTO_LIBRARY = part(
  "crypto",
  WEB_CRYPTO,
  ["crypto", "Crypto", "CryptoKey", "SubtleCrypto"],
  [EXCEPTION_LIBRARY],
);

/** A part after those it uses. */
export const WEB_LIBRARY_PARTS: readonly SourceSupply[] = [
  VALUES,
  UTF8,
  URLS,
  HEADERS,
  EXCEPTION_LIBRARY,
  BASE64,
  CLONE,
  EVENTS,
  EVENT_HANDLERS,
  ABORT,
  PORTS,
  THREADLESS,
  STREAM_QUEUE,
  STREAMS,
  WRITABLE_STREAMS,
  BLOBS,
  FORMS,
  MESSAGES,
  CRYPTO_LIBRARY,
];

/** `supplies` with the parts of the web library among them joined to one, whose parts share their functions. */
export function joinWebLibrary(supplies: readonly SourceSupply[]): readonly SourceSupply[] {
  const parts = supplies.filter((supply) => WEB_LIBRARY_PARTS.includes(supply));
  if (parts.length === 0) return supplies;
  const globals = parts.flatMap(({ library }) => library.globals);
  const web = librarySupply("web", parts.map(({ text }) => text).join(""), globals);
  return [...supplies.filter((supply) => !parts.includes(supply)), { ...web, parts }];
}
