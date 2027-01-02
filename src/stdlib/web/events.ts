// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Event`, `CustomEvent` and `EventTarget` (DOM Standard §2), for targets that are in no tree. */
import { argumentCount, globalClass, isObject } from "./values.js";

type Flags<Name extends string> = Partial<Readonly<Record<Name, boolean>>>;
type EventOptions = Flags<"bubbles" | "cancelable" | "composed">;

// (#9776) Taken while the library starts: the program may put its own in their place.
const currentTime = performance.now;
const runSoon = queueMicrotask;

/** What only the dispatch may change of an event. */
class Dispatch {
  target: EventTarget | null = null;
  isRunning = false;
  isStopped = false;
  isStoppedNow = false;
  isCanceled = false;
  isPassive = false;
}

const dispatches = new WeakMap<Event, Dispatch>();

const dispatchOf = (event: Event): Dispatch => dispatches.get(event)!;

class Event {
  readonly #type: string;
  readonly #options: EventOptions;
  readonly #created = currentTime();

  constructor(type: string, options: EventOptions | null = {}) {
    argumentCount(arguments, 1, 'The "type" argument must be specified');
    this.#type = `${type}`;
    this.#options = {
      bubbles: Boolean(options?.bubbles),
      cancelable: Boolean(options?.cancelable),
      composed: Boolean(options?.composed),
    };
    dispatches.set(this, new Dispatch());
  }

  get type(): string {
    return this.#type;
  }

  get bubbles(): boolean {
    return this.#options.bubbles!;
  }

  get cancelable(): boolean {
    return this.#options.cancelable!;
  }

  get composed(): boolean {
    return this.#options.composed!;
  }

  get timeStamp(): number {
    return this.#created;
  }

  get isTrusted(): boolean {
    return false;
  }

  get target(): EventTarget | null {
    return dispatchOf(this).target;
  }

  get srcElement(): EventTarget | null {
    return dispatchOf(this).target;
  }

  get currentTarget(): EventTarget | null {
    const { isRunning, target } = dispatchOf(this);
    return isRunning ? target : null;
  }

  get eventPhase(): number {
    return dispatchOf(this).isRunning ? 2 : 0;
  }

  get defaultPrevented(): boolean {
    return dispatchOf(this).isCanceled;
  }

  get returnValue(): boolean {
    return !dispatchOf(this).isCanceled;
  }

  set returnValue(value: boolean) {
    if (!value) this.preventDefault();
  }

  get cancelBubble(): boolean {
    return dispatchOf(this).isStopped;
  }

  set cancelBubble(value: boolean) {
    if (value) this.stopPropagation();
  }

  composedPath(): EventTarget[] {
    const { isRunning, target } = dispatchOf(this);
    return isRunning ? [target!] : [];
  }

  preventDefault(): void {
    const dispatch = dispatchOf(this);
    if (this.cancelable && !dispatch.isPassive) dispatch.isCanceled = true;
  }

  stopPropagation(): void {
    dispatchOf(this).isStopped = true;
  }

  stopImmediatePropagation(): void {
    const dispatch = dispatchOf(this);
    dispatch.isStopped = dispatch.isStoppedNow = true;
  }
}

class CustomEvent extends Event {
  readonly #detail: unknown;

  constructor(type: string, options: (EventOptions & { readonly detail?: unknown }) | null = {}) {
    argumentCount(arguments, 1, 'The "type" argument must be specified');
    super(type, options);
    this.#detail = options?.detail ?? null;
  }

  get detail(): unknown {
    return this.#detail;
  }
}

type Callback = ((event: Event) => unknown) | { handleEvent(event: Event): unknown };

interface ListenerOptions extends Flags<"capture" | "once" | "passive"> {
  readonly signal?: EventTarget & { readonly aborted: boolean };
}

interface Listener {
  readonly callback: Callback;
  readonly isCapture: boolean;
  readonly isOnce: boolean;
  readonly isPassive: boolean;
  isRemoved: boolean;
}

const optionsOf = (options: boolean | ListenerOptions | null | undefined): ListenerOptions =>
  isObject(options) ? options : { capture: Boolean(options) };

function requireCallback(callback: unknown): void {
  if (callback !== null && callback !== undefined && !isObject(callback))
    throw new TypeError('The "listener" argument must be an instance of EventListener.');
}

function callListener(target: EventTarget, { callback }: Listener, event: Event): void {
  try {
    if (typeof callback === "function") Reflect.apply(callback, target, [event]);
    else callback.handleEvent(event);
  } catch (error) {
    // The others are called all the same; the program ends as with any other uncaught error.
    runSoon(() => {
      throw error;
    });
  }
}

/** What Node's `events` asks a target that is not its own (`lib/internal/event_target.js`). */
const IS_TARGET: unique symbol = Symbol.for("nodejs.event_target");
const LISTENERS: unique symbol = Symbol.for("kEvents");

class EventTarget {
  static readonly [IS_TARGET] = true;
  readonly #listeners = new Map<string, Listener[]>();

  get [LISTENERS](): { get(type: string): object } {
    const get = (type: string): object => {
      const all = this.#listeners.get(type) ?? [];
      const before = (next: object | undefined, { callback }: Listener): object => ({ listener: callback, next });
      return { size: all.length, next: all.reduceRight(before, undefined) };
    };
    return { get };
  }

  addEventListener(type: string, callback: Callback | null, options?: boolean | ListenerOptions | null): void {
    argumentCount(arguments, 2, 'The "type" and "listener" arguments must be specified');
    requireCallback(callback);
    const { capture, once, passive, signal } = optionsOf(options);
    if (!callback || signal?.aborted) return;
    const name = `${type}`;
    const isCapture = Boolean(capture);
    const listeners = this.#listeners.get(name) ?? [];
    if (listeners.some((other) => other.callback === callback && other.isCapture === isCapture)) return;
    const added = { callback, isCapture, isOnce: Boolean(once), isPassive: Boolean(passive), isRemoved: false };
    // A dispatch goes through the list it found.
    this.#listeners.set(name, [...listeners, added]);
    signal?.addEventListener("abort", () => this.#remove(name, added), { once: true });
  }

  removeEventListener(type: string, callback: Callback | null, options?: boolean | ListenerOptions | null): void {
    argumentCount(arguments, 2, 'The "type" and "listener" arguments must be specified');
    requireCallback(callback);
    const isCapture = Boolean(optionsOf(options).capture);
    const removed = this.#listeners
      .get(`${type}`)
      ?.find((listener) => listener.callback === callback && listener.isCapture === isCapture);
    if (removed) this.#remove(`${type}`, removed);
  }

  #remove(name: string, removed: Listener): void {
    removed.isRemoved = true;
    const others = this.#listeners.get(name)!.filter((listener) => listener !== removed);
    this.#listeners.set(name, others);
  }

  dispatchEvent(event: Event): boolean {
    argumentCount(arguments, 1, 'The "event" argument must be specified');
    const dispatch = isObject(event) ? dispatches.get(event) : undefined;
    if (dispatch === undefined) throw new TypeError('The "event" argument must be an instance of Event.');
    if (dispatch.isRunning)
      throw Object.assign(new Error("The event is already being dispatched"), { code: "ERR_EVENT_RECURSION" });
    dispatch.target = this;
    dispatch.isRunning = true;
    const listeners = dispatch.isStopped ? [] : (this.#listeners.get(event.type) ?? []);
    // At the target, those of the capture phase come first.
    const ordered = [true, false].flatMap((isFirst) => listeners.filter((one) => one.isCapture === isFirst));
    for (const listener of ordered) {
      if (listener.isRemoved) continue;
      if (listener.isOnce) this.#remove(event.type, listener);
      dispatch.isPassive = listener.isPassive;
      callListener(this, listener, event);
      dispatch.isPassive = false;
      if (dispatch.isStoppedNow) break;
    }
    dispatch.isRunning = dispatch.isStopped = dispatch.isStoppedNow = false;
    return !dispatch.isCanceled;
  }
}

for (const holder of [Event, Event.prototype])
  ["NONE", "CAPTURING_PHASE", "AT_TARGET", "BUBBLING_PHASE"].forEach((name, value) =>
    Object.defineProperty(holder, name, { value, enumerable: true }),
  );
Object.defineProperty(globalThis, "Event", globalClass(Event));
Object.defineProperty(globalThis, "CustomEvent", globalClass(CustomEvent));
Object.defineProperty(globalThis, "EventTarget", globalClass(EventTarget));

export { Event, EventTarget };
