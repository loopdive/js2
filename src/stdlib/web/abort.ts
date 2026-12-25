// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `AbortController` and `AbortSignal` (DOM Standard §3). */
import { DOMException } from "./dom-exception.js";
import { Event, EventTarget } from "./events.js";
import { defineClass, OWN } from "./values.js";

const aborted = (): DOMException => new DOMException("This operation was aborted", "AbortError");

type Handler = ((this: AbortSignal, event: Event) => unknown) | null;

class AbortSignal extends EventTarget {
  #isAborted = false;
  #reason: unknown = undefined;
  #handler: Handler = null;
  /** The signals of `AbortSignal.any` that wait for this one. */
  #dependents: AbortSignal[] = [];

  constructor(key?: symbol) {
    if (key !== OWN) throw Object.assign(new TypeError("Illegal constructor"), { code: "ERR_ILLEGAL_CONSTRUCTOR" });
    super();
  }

  static abort(reason: unknown = aborted()): AbortSignal {
    const signal = new AbortSignal(OWN);
    signal.#isAborted = true;
    signal.#reason = reason;
    return signal;
  }

  static timeout(delay: number): AbortSignal {
    const signal = new AbortSignal(OWN);
    setTimeout(
      () => fireSignal(signal, new DOMException("The operation was aborted due to timeout", "TimeoutError")),
      delay,
    );
    return signal;
  }

  static any(signals: Iterable<AbortSignal>): AbortSignal {
    const sources = [...signals];
    const first = sources.find((source) => source.#isAborted);
    if (first) return AbortSignal.abort(first.#reason);
    const signal = new AbortSignal(OWN);
    for (const source of sources) source.#dependents.push(signal);
    return signal;
  }

  /** Aborts `signal` with those that depend on it: all have the reason before any of them says so. */
  static fire(signal: AbortSignal, reason: unknown): void {
    if (signal.#isAborted) return;
    const reached = [signal];
    for (const one of reached) {
      one.#isAborted = true;
      one.#reason = reason;
      reached.push(...one.#dependents.filter((dependent) => !dependent.#isAborted && !reached.includes(dependent)));
      one.#dependents = [];
    }
    for (const one of reached) one.dispatchEvent(new Event("abort"));
  }

  get aborted(): boolean {
    return this.#isAborted;
  }

  get reason(): unknown {
    return this.#reason;
  }

  get onabort(): Handler {
    return this.#handler;
  }

  set onabort(handler: Handler) {
    if (this.#handler) this.removeEventListener("abort", this.#handler);
    this.#handler = typeof handler === "function" ? handler : null;
    if (this.#handler) this.addEventListener("abort", this.#handler);
  }

  throwIfAborted(): void {
    if (this.#isAborted) throw this.#reason;
  }
}

export const fireSignal = AbortSignal.fire;
Reflect.deleteProperty(AbortSignal, "fire");

class AbortController {
  readonly #signal = new AbortSignal(OWN);

  get signal(): AbortSignal {
    return this.#signal;
  }

  abort(reason: unknown = aborted()): void {
    fireSignal(this.#signal, reason);
  }
}

defineClass(AbortSignal);
defineClass(AbortController);

export { AbortController, AbortSignal };
