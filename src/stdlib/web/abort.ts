// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `AbortController` and `AbortSignal` (DOM Standard §3). */
import { DOMException } from "./dom-exception.js";
import { Event, EventTarget } from "./events.js";
import { globalClass, OWN } from "./values.js";

// (#9776) Taken while the library starts: the program may put its own in its place.
const startTimer = setTimeout;

const aborted = (): DOMException => new DOMException("This operation was aborted", "AbortError");

type Handler = ((this: AbortSignal, event: Event) => unknown) | null;

class AbortSignal extends EventTarget {
  #isAborted = false;
  #reason: unknown = undefined;
  #handler: Handler = null;
  /** Apart from the handler itself, which the program may also add as a listener. */
  readonly #callHandler = (event: Event): unknown => this.#handler?.call(this, event);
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
    if (typeof delay !== "number") throw new TypeError('The "delay" argument must be of type number.');
    if (!(delay >= 0 && delay < 2 ** 32)) throw new RangeError(`The value of "delay" is out of range: ${delay}`);
    const signal = new AbortSignal(OWN);
    startTimer(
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
    this.#handler = typeof handler === "function" ? handler : null;
    if (this.#handler) this.addEventListener("abort", this.#callHandler);
    else this.removeEventListener("abort", this.#callHandler);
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

Object.defineProperty(globalThis, "AbortSignal", globalClass(AbortSignal));
Object.defineProperty(globalThis, "AbortController", globalClass(AbortController));

export { AbortController, AbortSignal };
