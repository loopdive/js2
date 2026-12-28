// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9909) What the page does for a package. All that the code of a compiled module asks of a page comes through one import as
 * a request (`src/shared/contracts/page-abi.ts`). Only what is listed here is answered.
 */
import { PageHost, type PageOptions } from "../../../src/runtime/page-host.js";
import { createRandomHost } from "../../../src/runtime/random-host.js";
import { settleAfterCall } from "../../../src/runtime/value-bridge.js";
import { createWakeHost } from "../../../src/runtime/wake-host.js";
import { EMBEDDER_RANDOM } from "../../../src/shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../../src/shared/contracts/host-time.js";
import { EMBEDDER_PAGE, type PageRequest, WINDOW } from "../../../src/shared/contracts/page-abi.js";

export interface Asked {
  readonly what: string;
  readonly granted: boolean;
}

const OWN_GLOBALS: ReadonlySet<string> = new Set(["fetch", "window", "self"]);

/** What a program may do with an answer of `fetch`. A promise asks each value for `then`. */
const OF_RESPONSE: ReadonlySet<string> = new Set(["ok", "status", "text", "then"]);

/**
 * What the page and the program need to call each other's functions and to wait for promises. `takes` only says whether
 * a member could be set.
 */
const PLUMBING: ReadonlySet<PageRequest[0]> = new Set(["settle", "arguments", "answer", "throw", "takes"]);

const isAllowed = ([operation, object, member]: PageRequest): boolean => {
  if (PLUMBING.has(operation)) return true;
  // A method by its prototype would reach what no name here says.
  if ((operation !== "get" && operation !== "call") || typeof member !== "string") return false;
  return object === WINDOW ? member === "fetch" : OF_RESPONSE.has(member);
};

/** What the page gives a package that may load `addresses`. `note` hears of all that its code asks for. */
export function pageFor(
  addresses: readonly string[],
  note: (asked: Asked) => void,
): Required<Pick<PageOptions, "pageGlobals" | "onRequest">> {
  const load = async (address: unknown, ...options: unknown[]) => {
    const text = String(address);
    const url = URL.canParse(text) ? new URL(text).href : text;
    const granted = addresses.includes(url) && options.length === 0;
    note({ what: `fetch ${url}${options.length > 0 ? " with options" : ""}`, granted });
    if (!granted) throw new TypeError("Failed to fetch");
    const response = await fetch(url);
    return { ok: response.ok, status: response.status, text: () => response.text() };
  };
  return {
    pageGlobals: { fetch: load },
    onRequest(request) {
      const [operation, , member] = request;
      // The program finds only `fetch`, whose addresses `load` reports, and its own global object.
      if (operation === "global") {
        if (!OWN_GLOBALS.has(member)) note({ what: member, granted: false });
      } else if (!isAllowed(request)) {
        const name = typeof member === "string" ? member : member.m;
        note({ what: `${operation} ${name}`, granted: false });
        throw new TypeError(`${name} is not given to this package`);
      }
    },
  };
}

/** All that a module gets: the page above, and what computes or waits. One that asks for more does not start. */
export function importsFor(
  exports: () => Record<string, Function>,
  addresses: readonly string[],
  note: (asked: Asked) => void,
): WebAssembly.Imports {
  return {
    env: {
      [EMBEDDER_PAGE.name]: new PageHost(pageFor(addresses, note), exports).exchange,
      [EMBEDDER_CLOCK.name]: Date.now,
      [EMBEDDER_MONOTONIC_CLOCK.name]: () => performance.now(),
      [EMBEDDER_WAKE.name]: createWakeHost({ exports, afterCall: settleAfterCall, toHostError: (error) => error }),
      [EMBEDDER_RANDOM.name]: createRandomHost(),
    },
  };
}

/** What the page calls the imports. */
export const IMPORT_TITLES: Readonly<Record<string, string>> = {
  [EMBEDDER_PAGE.name]: "this page, which answers each request or refuses it",
  [EMBEDDER_CLOCK.name]: "the time",
  [EMBEDDER_MONOTONIC_CLOCK.name]: "the time since its start",
  [EMBEDDER_WAKE.name]: "a timer",
  [EMBEDDER_RANDOM.name]: "random numbers",
};
