// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) The two ways between a thread and the one that started it. Each is a word of the thread's record: the newest
 * message, a block that begins with the name of the one before (`src/shared/contracts/thread-host.ts`).
 */
import { transferable } from "../web/cloneable.js";
import { ByteReader, ByteWriter } from "./message-bytes.js";
import { readValue, writeValue } from "./message-values.js";

declare const __js2wasm_shared_buffer_name: (buffer: SharedArrayBuffer) => number;
declare const __js2wasm_shared_buffer_named: (name: number) => SharedArrayBuffer;
declare const __js2wasm_ask_threads: (question: number, thread: number, value: number) => number;

const { waitAsync, notify, exchange, compareExchange, load } = Atomics as unknown as typeof Atomics & {
  waitAsync(place: Int32Array, index: number, value: number, timeout: number): { value: string | Promise<string> };
};

/** The questions of `THREAD_QUESTION`. */
export const ask = {
  self: (): number => __js2wasm_ask_threads(0, 0, 0),
  start: (record: number, program: number): number => __js2wasm_ask_threads(1, record, program),
  end: (record: number, code: number): number => __js2wasm_ask_threads(2, record, code),
  release: (block: number): number => __js2wasm_ask_threads(3, block, 0),
  number: (): number => __js2wasm_ask_threads(4, 0, 0),
};

/** The words of a record (`THREAD_PLACES`), and their number. */
export const WORD = { ended: 2, error: 3, toThread: 4, fromThread: 5, count: 6 };

/** A new block that is given back: with its two words in front, its size is a power of 2, so later ones fit there. */
export const newBlock = (byteLength: number): SharedArrayBuffer =>
  new SharedArrayBuffer(2 ** Math.ceil(Math.log2(byteLength + 8)) - 8);

/** Sends a clone of `value` by the word `index` of `record`, and takes the buffers of `transfer` from the caller. */
export function send(record: Int32Array, index: number, value: unknown, transfer?: Iterable<unknown>): void {
  const given = transferable(transfer);
  const writer = new ByteWriter();
  writeValue(writer, value, new Map());
  for (const buffer of given) buffer.transfer();
  const block = newBlock(4 + writer.length);
  writer.copyTo(new Uint8Array(block, 4));
  push(record, index, block);
}

function push(record: Int32Array, index: number, block: SharedArrayBuffer): void {
  const name = __js2wasm_shared_buffer_name(block);
  const before = new Int32Array(block, 0, 1);
  let newest = load(record, index);
  for (;;) {
    before[0] = newest;
    const found = compareExchange(record, index, newest, name);
    if (found === newest) break;
    newest = found;
  }
  notify(record, index);
}

/** Takes all messages of the word, the oldest first. */
function takeAll(record: Int32Array, index: number): number[] {
  const names: number[] = [];
  // The host puts 1 there when the thread has ended.
  for (
    let name = exchange(record, index, 0);
    name > 1;
    name = new Int32Array(__js2wasm_shared_buffer_named(name), 0, 1)[0]!
  )
    names.push(name);
  return names.reverse();
}

function messageOf(name: number): unknown {
  const bytes = new Uint8Array(__js2wasm_shared_buffer_named(name)).slice(4);
  ask.release(name);
  return readValue(new ByteReader(bytes), []);
}

/** Longer than any program runs. A wait without an end does not keep a program running, one with an end does. */
const LONG = 2 ** 48;
/** Due after the jobs that are queued: each message has a turn of its own. */
const AT_ONCE = 2 ** -10;
const nobody = new Int32Array(new SharedArrayBuffer(4));

/** Hands on the messages that arrive at one word, while it is open. */
export class Inbox {
  readonly #messages: number[] = [];
  #isOpen = false;
  #isAwaited = true;
  /** The number of the wait that counts. */
  #waits = 0;
  deliver: (value: unknown) => void = () => {};
  /** Called when there is no message left. */
  emptied: () => void = () => {};

  constructor(
    private readonly record: Int32Array,
    private readonly index: number,
  ) {}

  /** The next message now, if there is one: `[value]`. */
  poll(): [unknown] | undefined {
    this.#messages.push(...takeAll(this.record, this.index));
    const name = this.#messages.shift();
    return name === undefined ? undefined : [messageOf(name)];
  }

  open(): void {
    if (this.#isOpen) return;
    this.#isOpen = true;
    this.#wait();
  }

  close(): void {
    this.#isOpen = false;
    this.#waits++;
    notify(this.record, this.index);
  }

  /** Whether waiting for messages keeps the program running. */
  await(isAwaited: boolean): void {
    if (this.#isAwaited === isAwaited) return;
    this.#isAwaited = isAwaited;
    if (!this.#isOpen) return;
    this.#wait();
    notify(this.record, this.index);
  }

  /** `hasMore`: it looks again at once. The thread may have ended after its last message, which wakes nobody. */
  #wait(hasMore = false): void {
    const own = ++this.#waits;
    const { value } =
      hasMore || this.#messages.length
        ? waitAsync(nobody, 0, 0, AT_ONCE)
        : waitAsync(this.record, this.index, 0, this.#isAwaited ? LONG : Infinity);
    Promise.resolve(value).then(() => {
      if (this.#waits === own) this.#receive();
    });
  }

  #receive(): void {
    const message = this.poll();
    try {
      if (message) this.deliver(message[0]);
      else this.emptied();
    } finally {
      if (this.#isOpen) this.#wait(message !== undefined);
    }
  }
}
