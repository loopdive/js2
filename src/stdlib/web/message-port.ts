// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10867) `MessageChannel`, `MessagePort` and `MessageEvent` (HTML Standard §9.4) as Node has them: a listener of any
 * kind starts a port, and `on` gives a listener the message itself. Messages stay in the thread. A port does not keep
 * the program running: one that nothing else runs in gets no more messages.
 */
import { MOVE, type Movable } from "./cloneable.js";
import { DOMException } from "./dom-exception.js";
import { EventHandler, type Handler } from "./event-handler.js";
import { Event, EventTarget } from "./events.js";
import { type Clone, cloneGiving, transferOf } from "./structured-clone.js";
import { argumentCount, globalClass, isObject, OWN } from "./values.js";

// Taken while the library starts: the program may put its own in its place.
const runNext = setImmediate;

const withCode = (error: Error, code: string): Error => Object.assign(error, { code });

interface MessageOptions {
  readonly data?: unknown;
  readonly origin?: string;
  readonly lastEventId?: string;
  readonly source?: MessagePort | null;
  readonly ports?: Iterable<MessagePort>;
}

/** (#10925) The method of a port that takes its next message without waiting, for `receiveMessageOnPort`. */
export const TAKE = Symbol("take");

class MessageEvent extends Event {
  readonly #options: MessageOptions;
  readonly #ports: readonly MessagePort[];

  constructor(type: string, options: MessageOptions | null = {}) {
    argumentCount(arguments, 1, "MessageEvent constructor: 1 argument required, but 0 found.");
    super(type, options as object);
    this.#options = options ?? {};
    this.#ports = Object.freeze([...(this.#options.ports ?? [])]);
  }

  get data(): unknown {
    return this.#options.data ?? null;
  }

  get origin(): string {
    return `${this.#options.origin ?? ""}`;
  }

  get lastEventId(): string {
    return `${this.#options.lastEventId ?? ""}`;
  }

  get source(): MessagePort | null {
    return this.#options.source ?? null;
  }

  get ports(): readonly MessagePort[] {
    return this.#ports;
  }
}

/** One end of a channel. A port that is given away leaves its end, with the messages that wait there, to another. */
class End {
  other: End | undefined;
  port: MessagePort | undefined;
  isStarted = false;
  /** "closed": the last of what the other end sent. */
  readonly #arrived: (Clone | "closed")[] = [];

  start(): void {
    if (this.isStarted) return;
    this.isStarted = true;
    for (const _ of this.#arrived) this.#deliverSoon();
  }

  receive(message: Clone | "closed"): void {
    this.#arrived.push(message);
    this.#deliverSoon();
  }

  /** The next message. The end of the other port closes this one. */
  take(): Clone | undefined {
    const message = this.#arrived.shift();
    if (message !== "closed") return message;
    this.close();
    return undefined;
  }

  /** Each message in a turn of its own, in the order of all that wait for a turn. */
  #deliverSoon(): void {
    runNext(() => {
      // The end of the other port needs no listener.
      if (!this.isStarted && this.#arrived[0] !== "closed") return;
      const message = this.take();
      if (message)
        this.port?.dispatchEvent(new MessageEvent("message", { data: message.value, ports: message.moved as never }));
    });
  }

  close(): void {
    const { other, port } = this;
    if (!other) return;
    this.other = undefined;
    this.#arrived.length = 0;
    other.receive("closed");
    runNext(() => port?.dispatchEvent(new Event("close")));
  }
}

type Listener = (this: MessagePort, value: unknown) => unknown;

class MessagePort extends EventTarget implements Movable {
  #end: End | undefined;
  #isAwaited = false;
  readonly #onMessage = new EventHandler<MessagePort>(this, "message");
  readonly #onMessageError = new EventHandler<MessagePort>(this, "messageerror");
  /** What the target calls in place of each listener of `on`. */
  readonly #wrappers = new Map<Listener, (event: Event) => unknown>();

  constructor(key?: symbol, end?: End) {
    if (key !== OWN) throw withCode(new TypeError("Constructor cannot be called"), "ERR_CONSTRUCT_CALL_INVALID");
    super();
    this.#end = end;
  }

  postMessage(value: unknown, transfer?: Iterable<unknown> | { readonly transfer?: Iterable<unknown> }): void {
    if (arguments.length === 0)
      throw withCode(new TypeError("Not enough arguments to MessagePort.postMessage"), "ERR_MISSING_ARGS");
    const given = [...(isObject(transfer) && Symbol.iterator in transfer ? transfer : transferOf(transfer))];
    if (given.includes(this)) throw new DOMException("Transfer list contains source port", "DataCloneError");
    const message = cloneGiving(value, given);
    this.#end?.other?.receive(message);
  }

  start(): void {
    this.#end?.start();
  }

  close(): void {
    this.#end?.close();
  }

  ref(): void {
    this.#isAwaited = true;
  }

  unref(): void {
    this.#isAwaited = false;
  }

  hasRef(): boolean {
    return this.#isAwaited;
  }

  get onmessage(): Handler<MessagePort> {
    return this.#onMessage.value;
  }

  set onmessage(handler: Handler<MessagePort>) {
    this.#onMessage.value = handler;
  }

  get onmessageerror(): Handler<MessagePort> {
    return this.#onMessageError.value;
  }

  set onmessageerror(handler: Handler<MessagePort>) {
    this.#onMessageError.value = handler;
  }

  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void {
    super.addEventListener(...args);
    if (args[0] !== "message") return;
    this.ref();
    this.start();
  }

  on(type: string, listener: Listener): this {
    this.addEventListener(type, this.#wrapperOf(listener));
    return this;
  }

  once(type: string, listener: Listener): this {
    this.addEventListener(type, this.#wrapperOf(listener), { once: true });
    return this;
  }

  off(type: string, listener: Listener): this {
    this.removeEventListener(type, this.#wrapperOf(listener));
    return this;
  }

  #wrapperOf(listener: Listener): (event: Event) => unknown {
    const known = this.#wrappers.get(listener);
    if (known) return known;
    const wrapper = (event: Event) => listener.call(this, event instanceof MessageEvent ? event.data : event);
    this.#wrappers.set(listener, wrapper);
    return wrapper;
  }

  [TAKE](): Clone | undefined {
    return this.#end?.take();
  }

  [MOVE](): { readonly moved: MessagePort; finish(): void } {
    const end = this.#end;
    if (!end?.other) throw new DOMException("MessagePort in transfer list is already detached", "DataCloneError");
    const moved = new MessagePort(OWN, end);
    const finish = () => {
      this.#end = undefined;
      end.isStarted = false;
      end.port = moved;
    };
    return { moved, finish };
  }
}

function newPort(end: End, other: End): MessagePort {
  end.other = other;
  end.port = new MessagePort(OWN, end);
  return end.port;
}

class MessageChannel {
  readonly port1: MessagePort;
  readonly port2: MessagePort;

  constructor() {
    const [first, second] = [new End(), new End()];
    this.port1 = newPort(first, second);
    this.port2 = newPort(second, first);
  }
}

Object.defineProperty(globalThis, "MessageEvent", globalClass(MessageEvent));
Object.defineProperty(globalThis, "MessagePort", globalClass(MessagePort));
Object.defineProperty(globalThis, "MessageChannel", globalClass(MessageChannel));

export { MessageChannel, MessagePort };
