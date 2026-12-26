// (#9596) The embedder of the npm upstream suites: answers the capabilities a standalone program declares, as Node
// answers them for the original suites.
//
// Time is the program's own. Where nothing is left to run before the next timer, the clock jumps to it, so a test that
// waits a second takes no second, and a timer never decides a race against work that is still going on.

import { setImmediate as nextTurn } from "node:timers/promises";

import { EMBEDDER_RANDOM } from "../../src/shared/contracts/host-random.ts";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.ts";
import { EMBEDDER_PAGE } from "../../src/shared/contracts/page-abi.ts";
import { RESUME } from "../../src/shared/contracts/value-bridge-abi.ts";
import { PageHost } from "../../src/runtime/page-host.ts";
import { createRandomHost } from "../../src/runtime/random-host.ts";

const SERVICES = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE, EMBEDDER_PAGE, EMBEDDER_RANDOM];

/** The web API that Node's global object has and the language does not. */
const NODE_WEB_GLOBALS =
  /^(?:AbortController|AbortSignal|Blob|File|FormData|Headers|Request|Response|fetch|URL|URLSearchParams|DOMException|Event|EventTarget|CustomEvent|MessageChannel|BroadcastChannel|TextDecoder|TextEncoder|atob|btoa|crypto|performance|navigator|(?:Readable|Writable|Transform|Compression|Decompression|TextDecoder|TextEncoder)Stream)$/;

const nodeWebGlobals = () =>
  Object.fromEntries(
    Object.getOwnPropertyNames(globalThis)
      .filter((name) => NODE_WEB_GLOBALS.test(name))
      .map((name) => [name, globalThis[name]]),
  );

const MAX_ROUNDS = 10_000;
/** Turns of Node's event loop that a promise of the web API may take before a timer of the program is due. */
const PAGE_TURNS = 5;

export class UpstreamEmbedder {
  /** The import kinds this embedder answers, as `module.name:kind`. */
  static provides = new Set(SERVICES.map(({ module, name }) => `${module}.${name}:function`));

  #exports;
  #skippedMs = 0;
  #wakeAt = Infinity;
  #hasPage = false;

  /** @param {WebAssembly.Module} module the program */
  constructor(module) {
    this.#hasPage = WebAssembly.Module.imports(module).some(({ name }) => name === EMBEDDER_PAGE.name);
    const startedAt = Date.now() - performance.now();
    const page = this.#hasPage ? new PageHost({ pageGlobals: nodeWebGlobals() }, () => this.#exports) : undefined;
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
   * Runs the program until `settled()`, or until it has nothing left to run within `limitMs` of its own time.
   * @returns {Promise<"settled" | "idle" | "busy">} `busy`: its job queue never went quiet
   */
  async runUntil(settled, limitMs) {
    const end = this.#now() + limitMs;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (!this.drain()) return "busy";
      if (settled()) return "settled";
      for (let turn = 0; this.#hasPage && turn < PAGE_TURNS; turn++) {
        await nextTurn();
        this.drain();
        if (settled()) return "settled";
      }
      if (this.#wakeAt > end) return "idle";
      this.#skippedMs += Math.max(0, this.#wakeAt - this.#now());
      this.#wakeAt = Infinity;
      this.#exports[RESUME]();
    }
    return "busy";
  }
}
