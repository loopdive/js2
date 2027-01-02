// (#9596) The embedder of the npm upstream suites: answers the capabilities a standalone program declares, as Node
// answers them for the original suites.
//
// Time is the program's own. Where nothing is left to run before the next timer, the clock jumps to it, so a test that
// waits a second takes no second, and a timer never decides a race against work that is still going on.

import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";

import { EMBEDDER_RANDOM } from "../../src/shared/contracts/host-random.ts";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.ts";
import { EMBEDDER_PAGE } from "../../src/shared/contracts/page-abi.ts";
import { RESUME } from "../../src/shared/contracts/value-bridge-abi.ts";
import { PageHost } from "../../src/runtime/page-host.ts";
import { createRandomHost } from "../../src/runtime/random-host.ts";

const SERVICES = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE, EMBEDDER_PAGE, EMBEDDER_RANDOM];

/** The web API that Node's global object has and the language does not. */
const NODE_WEB_GLOBALS =
  /^(?:AbortController|AbortSignal|Blob|File|FormData|Headers|Request|Response|fetch|URL|URLSearchParams|DOMException|Event|EventTarget|CustomEvent|MessageChannel|BroadcastChannel|TextDecoder|TextEncoder|atob|btoa|crypto|performance|navigator|WebSocket|(?:Readable|Writable|Transform|Compression|Decompression|TextDecoder|TextEncoder)Stream)$/;

/** Those that the window of a suite's page has itself are left out. */
const nodeWebGlobals = (window = {}) =>
  Object.fromEntries(
    Object.getOwnPropertyNames(globalThis)
      .filter((name) => NODE_WEB_GLOBALS.test(name) && !(name in window))
      .map((name) => [name, globalThis[name]]),
  );

const MAX_ROUNDS = 10_000;
/** Turns of Node's event loop that a promise of the web API may take before a timer of the program is due. */
const PAGE_TURNS = 5;
/** How long, in real time, one may take where the program has nothing else to do: signatures are made on other threads. */
const PAGE_LIMIT_MS = 1_000;
/**
 * How long a test on a document may take, whose timers and frames come at their real time. One that stops too early
 * fails the tests after it as well, so this only ends what hangs: React's longest test takes some 30 seconds.
 */
const DOCUMENT_LIMIT_MS = 120_000;

export class UpstreamEmbedder {
  /** The import kinds this embedder answers, as `module.name:kind`. */
  static provides = new Set(SERVICES.map(({ module, name }) => `${module}.${name}:function`));

  #exports;
  #skippedMs = 0;
  #wakeAt = Infinity;
  #hasPage = false;
  #document;

  /**
   * @param {WebAssembly.Module} module the program
   * @param {Document} [document] the page it runs on
   */
  constructor(module, document) {
    this.#document = document;
    this.#hasPage = WebAssembly.Module.imports(module).some(({ name }) => name === EMBEDDER_PAGE.name);
    const startedAt = Date.now() - performance.now();
    const pageOptions = {
      pageAccess: "trusted",
      domRoot: document,
      pageGlobals: nodeWebGlobals(document?.defaultView),
    };
    const page = this.#hasPage ? new PageHost(pageOptions, () => this.#exports) : undefined;
    const answers = {
      [EMBEDDER_CLOCK.name]: () => Math.floor(startedAt + this.#now()),
      [EMBEDDER_MONOTONIC_CLOCK.name]: () => this.#now(),
      [EMBEDDER_WAKE.name]: (ms) => void (this.#wakeAt = this.#now() + ms),
      [EMBEDDER_RANDOM.name]: createRandomHost(),
      ...(page ? { [EMBEDDER_PAGE.name]: page.exchange } : {}),
    };
    this.imports = { env: answers };
  }

  /** @param {WebAssembly.Instance} instance */
  attach(instance) {
    this.#exports = instance.exports;
  }

  #now() {
    return performance.now() + this.#skippedMs;
  }

  /** Runs every queued promise job; `false` when the queue never goes quiet. */
  drain() {
    const { __drain_microtasks: drain, __microtasks_pending: pending } = this.#exports;
    if (typeof drain !== "function") return true;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      drain();
      if (typeof pending !== "function" || Number(pending()) === 0) return true;
    }
    return false;
  }

  /**
   * Runs the queued jobs and what is due now. A program throws the reason of a promise that its jobs left rejected where
   * it is entered again, and asks for that at once.
   */
  settle() {
    this.drain();
    for (let round = 0; round < MAX_ROUNDS && this.#wakeAt <= this.#now(); round++) this.#resume();
  }

  /**
   * Runs the program until `settled()`, or until it has nothing left to run within `limitMs` of its own time.
   * @returns {Promise<"settled" | "idle" | "late" | "busy">} `late`: a document's time is over, `busy`: its job queue
   * never went quiet
   */
  async runUntil(settled, limitMs) {
    if (this.#document) return this.#runOnDocument(settled);
    const end = this.#now() + limitMs;
    // Only time ends this: a test that reads thousands of files one after the other needs a round for each.
    while (this.drain()) {
      if (settled()) return "settled";
      for (let turn = 0; this.#hasPage && turn < PAGE_TURNS; turn++) {
        await nextTurn();
        this.drain();
        if (settled()) return "settled";
      }
      if (this.#wakeAt > end) {
        if (!(await this.#isBusyPage(settled))) return "idle";
        continue;
      }
      this.#skippedMs += Math.max(0, this.#wakeAt - this.#now());
      this.#resume();
    }
    return "busy";
  }

  /** Waits for the page, and says whether the program goes on with what it answered. */
  async #isBusyPage(settled) {
    const wakeAt = this.#wakeAt;
    for (const end = performance.now() + PAGE_LIMIT_MS; this.#hasPage && performance.now() < end; ) {
      await sleep(1);
      this.drain();
      if (settled() || this.#wakeAt !== wakeAt) return true;
    }
    return false;
  }

  /** The same as `runUntil`, but time passes: the page has timers and frames of its own. */
  async #runOnDocument(settled) {
    const end = this.#now() + DOCUMENT_LIMIT_MS;
    while (this.drain()) {
      if (settled()) return "settled";
      if (this.#now() > end) return "late";
      if (this.#wakeAt <= this.#now()) this.#resume();
      else await sleep(1);
    }
    return "busy";
  }

  #resume() {
    this.#wakeAt = Infinity;
    this.#exports[RESUME]();
  }
}
