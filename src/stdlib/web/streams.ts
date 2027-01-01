// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9351) `ReadableStream` with its default reader (Streams Standard §4). Byte streams are not there. Pipes take whatever
 * has the methods of a `WritableStream`, also one of Node's own library.
 */
import { type Destination, pipe, type PipeOptions, pipeRequest } from "./pipe.js";
import { ChunkQueue, invalidState, type Strategy } from "./stream-queue.js";
import { concatenate, globalClass, isObject, OWN } from "./values.js";

interface Source {
  readonly start?: (controller: ReadableStreamDefaultController) => unknown;
  readonly pull?: (controller: ReadableStreamDefaultController) => unknown;
  readonly cancel?: (reason: unknown) => unknown;
  readonly type?: string;
}

interface PendingRead {
  readonly resolve: (result: ReadResult) => void;
  readonly reject: (reason: unknown) => void;
}

type ReadResult = { readonly value: unknown; readonly done: boolean };

/** The queue between the source and the reader of a stream. */
class Channel {
  readonly controller: ReadableStreamDefaultController;
  readonly closed: Promise<void>;
  state: "readable" | "closed" | "errored" = "readable";
  error: unknown;
  /** Somebody read from it or canceled it. */
  isDisturbed = false;
  reader: ReadableStreamDefaultReader | undefined;
  private settle!: { resolve(): void; reject(reason: unknown): void };
  private readonly requests: PendingRead[] = [];
  private isStarted = false;
  private isClosing = false;
  private isPulling = false;
  private pullsAgain = false;

  constructor(
    private readonly source: Source,
    private readonly queue: ChunkQueue,
  ) {
    this.controller = new ReadableStreamDefaultController(OWN, this);
    this.closed = new Promise((resolve, reject) => (this.settle = { resolve, reject }));
    this.closed.catch(() => {});
    const started = source.start?.(this.controller);
    Promise.resolve(started).then(
      () => {
        this.isStarted = true;
        this.pull();
      },
      (error) => this.fail(error),
    );
  }

  get room(): number | null {
    return this.state === "errored" ? null : this.state === "closed" ? 0 : this.queue.room;
  }

  private get canPull(): boolean {
    return (
      this.isStarted && this.state === "readable" && !this.isClosing && (this.requests.length > 0 || this.room! > 0)
    );
  }

  private pull(): void {
    if (!this.canPull) return;
    if (this.isPulling) {
      this.pullsAgain = true;
      return;
    }
    this.isPulling = true;
    new Promise((resolve) => resolve(this.source.pull?.(this.controller))).then(
      () => {
        this.isPulling = false;
        if (!this.pullsAgain) return;
        this.pullsAgain = false;
        this.pull();
      },
      (error) => this.fail(error),
    );
  }

  enqueue(chunk: unknown): void {
    if (this.isClosing || this.state !== "readable") throw invalidState("Controller is already closed");
    const request = this.requests.shift();
    if (request) request.resolve({ value: chunk, done: false });
    else this.keep(chunk);
    this.pull();
  }

  /** Puts `chunk` in the queue; a strategy that cannot say its size ends the stream. */
  private keep(chunk: unknown): void {
    try {
      this.queue.add(chunk, this.queue.measure(chunk));
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  close(): void {
    if (this.isClosing || this.state !== "readable") throw invalidState("Controller is already closed");
    this.isClosing = true;
    if (this.queue.isEmpty) this.finish();
  }

  private finish(): void {
    this.state = "closed";
    for (const { resolve } of this.requests.splice(0)) resolve({ value: undefined, done: true });
    this.settle.resolve();
  }

  fail(error: unknown): void {
    if (this.state !== "readable") return;
    this.state = "errored";
    this.error = error;
    this.queue.clear();
    for (const { reject } of this.requests.splice(0)) reject(error);
    this.settle.reject(error);
  }

  read(): Promise<ReadResult> {
    this.isDisturbed = true;
    if (this.state === "errored") return Promise.reject(this.error);
    if (this.state === "closed") return Promise.resolve({ value: undefined, done: true });
    if (this.queue.isEmpty)
      return new Promise((resolve, reject) => {
        this.requests.push({ resolve, reject });
        this.pull();
      });
    const value = this.queue.take();
    if (this.isClosing && this.queue.isEmpty) this.finish();
    else this.pull();
    return Promise.resolve({ value, done: false });
  }

  /** The reader leaves: what it still waits for never comes. */
  release(): void {
    for (const { reject } of this.requests.splice(0)) reject(invalidState("Releasing reader"));
    this.reader = undefined;
  }

  async cancel(reason: unknown): Promise<void> {
    this.isDisturbed = true;
    if (this.state === "errored") throw this.error;
    if (this.state === "closed") return;
    this.queue.clear();
    this.finish();
    await this.source.cancel?.(reason);
  }
}

const channels = new WeakMap<ReadableStream, Channel>();

class ReadableStreamDefaultController {
  readonly #channel: Channel;

  constructor(key: symbol, channel: Channel) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
    this.#channel = channel;
  }

  get desiredSize(): number | null {
    return this.#channel.room;
  }

  enqueue(chunk?: unknown): void {
    this.#channel.enqueue(chunk);
  }

  close(): void {
    this.#channel.close();
  }

  error(reason?: unknown): void {
    this.#channel.fail(reason);
  }
}

class ReadableStreamDefaultReader {
  #channel: Channel | undefined;
  #closed: Promise<void>;
  #leave!: (reason: unknown) => void;

  constructor(stream: ReadableStream) {
    const channel = channels.get(stream);
    if (channel === undefined) throw new TypeError('The "stream" argument must be an instance of ReadableStream.');
    if (channel.reader) throw invalidState("ReadableStream is locked");
    channel.reader = this;
    this.#channel = channel;
    this.#closed = new Promise((resolve, reject) => {
      channel.closed.then(resolve, reject);
      this.#leave = reject;
    });
    this.#closed.catch(() => {});
  }

  get closed(): Promise<void> {
    return this.#closed;
  }

  read(): Promise<ReadResult> {
    return this.#channel?.read() ?? Promise.reject(invalidState("The reader is not attached to a stream"));
  }

  cancel(reason?: unknown): Promise<void> {
    return this.#channel?.cancel(reason) ?? Promise.reject(invalidState("The reader is not attached to a stream"));
  }

  releaseLock(): void {
    if (this.#channel === undefined) return;
    this.#channel.release();
    this.#channel = undefined;
    const released = invalidState("Reader released");
    this.#leave(released);
    this.#closed = Promise.reject(released);
    this.#closed.catch(() => {});
  }
}

class ReadableStream {
  constructor(source: Source | null = {}, strategy: Strategy | null = {}) {
    if (source?.type === "bytes") throw new TypeError("js2 has no byte streams: leave out type 'bytes'");
    channels.set(this, new Channel(source ?? {}, new ChunkQueue(strategy)));
  }

  static from(items: Iterable<unknown> | AsyncIterable<unknown>): ReadableStream {
    const isAsync = isObject(items) && Symbol.asyncIterator in items;
    const iterator = isAsync
      ? (items as AsyncIterable<unknown>)[Symbol.asyncIterator]()
      : (items as Iterable<unknown>)[Symbol.iterator]();
    return new ReadableStream(
      {
        async pull(controller) {
          const { done, value } = await iterator.next();
          if (done) controller.close();
          else controller.enqueue(await value);
        },
        async cancel(reason) {
          await iterator.return?.(reason);
        },
      },
      { highWaterMark: 0 },
    );
  }

  get locked(): boolean {
    return channels.get(this)!.reader !== undefined;
  }

  getReader(): ReadableStreamDefaultReader {
    return new ReadableStreamDefaultReader(this);
  }

  cancel(reason?: unknown): Promise<void> {
    if (this.locked) return Promise.reject(invalidState("ReadableStream is locked"));
    return channels.get(this)!.cancel(reason);
  }

  async pipeTo(destination: Destination, options?: PipeOptions | null): Promise<void> {
    return pipe(pipeRequest(this, destination, "destination", options));
  }

  pipeThrough<Output>(
    pair: { readonly readable: Output; readonly writable: Destination },
    options?: PipeOptions | null,
  ): Output {
    const { readable, writable } = pair;
    if (!isObject(readable)) throw new TypeError('The "transform.readable" property must be a ReadableStream.');
    pipe(pipeRequest(this, writable, "transform.writable", options)).catch(() => {});
    return readable;
  }

  tee(): [ReadableStream, ReadableStream] {
    const reader = this.getReader();
    const branches: ReadableStreamDefaultController[] = [];
    const reasons: unknown[] = [];
    let step: Promise<void> | undefined;
    /** One read for both; the branch that asks next while it runs waits for the same. */
    const pull = (): Promise<void> =>
      (step ??= reader.read().then(({ value, done }) => {
        step = undefined;
        branches.forEach((branch, index) => {
          if (index in reasons) return;
          if (done) branch.close();
          else branch.enqueue(value);
        });
      }));
    const branch = (index: number): ReadableStream =>
      new ReadableStream({
        start(controller) {
          branches[index] = controller;
        },
        pull,
        async cancel(reason) {
          reasons[index] = reason;
          if (0 in reasons && 1 in reasons) await reader.cancel(reasons);
        },
      });
    return [branch(0), branch(1)];
  }

  async *values(options: { readonly preventCancel?: boolean } = {}): AsyncGenerator<unknown> {
    const reader = this.getReader();
    let isDone = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        yield value;
      }
      isDone = true;
    } finally {
      if (!isDone && !options.preventCancel) await reader.cancel();
      reader.releaseLock();
    }
  }
}

Object.defineProperty(globalThis, "ReadableStreamDefaultController", globalClass(ReadableStreamDefaultController));
Object.defineProperty(globalThis, "ReadableStreamDefaultReader", globalClass(ReadableStreamDefaultReader));
Object.defineProperty(globalThis, "ReadableStream", globalClass(ReadableStream));
Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
  value: ReadableStream.prototype.values,
  writable: true,
  configurable: true,
});

/** Node's library answers the question for its own streams under this name. */
const DISTURBED = Symbol.for("nodejs.stream.disturbed");

export const isDisturbed = (stream: ReadableStream): boolean =>
  channels.get(stream)?.isDisturbed ?? (stream as unknown as Record<symbol, boolean>)[DISTURBED]!;

/** Every chunk of `stream`, which must be bytes. */
export async function readBytes(stream: ReadableStream): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return concatenate(chunks);
    if (!(value instanceof Uint8Array)) throw new TypeError("Received non-Uint8Array chunk");
    chunks.push(value);
  }
}

/** A stream of one chunk, or of none if there are no bytes. */
export const streamOf = (bytes: Uint8Array): ReadableStream =>
  new ReadableStream({
    start(controller) {
      if (bytes.length > 0) controller.enqueue(bytes);
      controller.close();
    },
  });

export { ReadableStream };
