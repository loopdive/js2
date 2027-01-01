// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10867) What an attribute such as `onabort` holds (HTML Standard §8.1.8.1). */
import type { Event, EventTarget } from "./events.js";

export type Handler<Target> = ((this: Target, event: Event) => unknown) | null;

export class EventHandler<Target extends EventTarget> {
  readonly #target: Target;
  readonly #type: string;
  #handler: Handler<Target> = null;
  /** Apart from the handler itself, which the program may also add as a listener. */
  readonly #call = (event: Event): unknown => this.#handler?.call(this.#target, event);

  constructor(target: Target, type: string) {
    this.#target = target;
    this.#type = type;
  }

  get value(): Handler<Target> {
    return this.#handler;
  }

  set value(handler: Handler<Target>) {
    this.#handler = typeof handler === "function" ? handler : null;
    if (this.#handler) this.#target.addEventListener(this.#type, this.#call);
    else this.#target.removeEventListener(this.#type, this.#call);
  }
}
