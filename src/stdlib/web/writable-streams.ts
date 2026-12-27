// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10057) `WritableStream` with its default writer (Streams Standard §5). */
import { AbortController, type AbortSignal } from "./abort.js";
import { checkedFunction, ChunkQueue, invalidState, type Strategy } from "./stream-queue.js";
import { globalClass, isObject, OWN } from "./values.js";

interface Sink {
  readonly start?: (controller: WritableStreamDefaultController) => unknown;
  readonly write?: (chunk: unknown, controller: WritableStreamDefaultController) => unknown;
  readonly close?: () => unknown;
  readonly abort?: (reason: unknown) => unknown;
  readonly type?: unknown;
}

/** A promise that is settled from outside. */
class Outcome {
  readonly promise: Promise<void>;
  private isPending = true;
  private settle!: { resolve(): void; reject(reason: unknown): void };

  constructor() {
    this.promise = new Promise((resolve, reject) => (this.settle = { resolve, reject }));
  }

  static resolved(): Outcome {
    const outcome = new Outcome();
    outcome.resolve();
    return outcome;
  }

  static rejected(reason: unknown): Outcome {
    const outcome = new Outcome();
    outcome.reject(reason);
    outcome.ignore();
    return outcome;
  }

  resolve(): void {
    this.isPending = false;
    this.settle.resolve();
  }

  reject(reason: unknown): void {
    this.isPending = false;
    this.settle.reject(reason);
  }

  /** A rejection that nobody handles is no error. */
  ignore(): this {
    this.promise.catch(() => {});
    return this;
  }

  /** This outcome rejected, or a rejected one in its place where it is settled. */
  failed(reason: unknown): Outcome {
    if (!this.isPending) return Outcome.rejected(reason);
    this.reject(reason);
    return this;
  }
}

/** What a function of the program answers, as a promise of its own, which settles later than a promise it answers. */
const answered = (run: () => unknown): Promise<unknown> => new Promise((resolve) => resolve(run()));

/** The same without a promise of its own. Node does so for each chunk: the order of what follows can be seen. */
function answeredAtOnce(run: () => unknown): Promise<unknown> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error);
  }
}

/** The functions of `sink` as they are now, called on it. */
function sinkOf(sink: Sink): Sink {
  const functionOf = <Name extends "start" | "write" | "close" | "abort">(name: Name): Sink[Name] =>
    (checkedFunction(sink[name], `sink.${name}`) as Function | undefined)?.bind(sink);
  return {
    start: functionOf("start"),
    write: functionOf("write"),
    close: functionOf("close"),
    abort: functionOf("abort"),
  };
}

/** What a writer shows of its stream. */
interface View {
  ready: Outcome;
  closed: Outcome;
}

/** In the queue after the last chunk. */
const CLOSE = Symbol("close");

/** The queue between the writer of a stream and its sink. */
class Outlet {
  readonly controller: WritableStreamDefaultController;
  readonly abortController = new AbortController();
  state: "writable" | "erroring" | "errored" | "closed" = "writable";
  error: unknown;
  /** That of the writer, if the stream is locked. */
  view: View | undefined;
  private isFull: boolean;
  /** One for each chunk in the queue but the one that the sink has. */
  private readonly writes: Outcome[] = [];
  private currentWrite: Outcome | undefined;
  private closing: Outcome | undefined;
  private currentClose: Outcome | undefined;
  private abortion: { readonly outcome: Outcome; readonly reason: unknown; readonly wasErroring: boolean } | undefined;
  private isStarted = false;

  constructor(
    private readonly sink: Sink,
    private readonly queue: ChunkQueue,
  ) {
    this.controller = new WritableStreamDefaultController(OWN, this);
    this.isFull = queue.room <= 0;
    const started = sink.start?.(this.controller);
    answered(() => started).then(
      () => {
        this.isStarted = true;
        this.advance();
      },
      (error) => {
        this.isStarted = true;
        this.fail(error);
      },
    );
  }

  get room(): number | null {
    return this.state === "closed" ? 0 : this.state === "writable" ? this.queue.room : null;
  }

  get isClosing(): boolean {
    return this.closing !== undefined || this.currentClose !== undefined;
  }

  /** Gives the stream to a writer. */
  lock(): View {
    const { state, error } = this;
    const waits = state === "writable" && !this.isClosing && this.isFull;
    const closed =
      state === "errored" ? Outcome.rejected(error) : state === "closed" ? Outcome.resolved() : new Outcome().ignore();
    const ready =
      state === "erroring" || state === "errored"
        ? Outcome.rejected(error)
        : waits
          ? new Outcome().ignore()
          : Outcome.resolved();
    return (this.view = { ready, closed });
  }

  /** What `chunk` takes of the queue; a strategy that cannot say ends the stream. */
  measure(chunk: unknown): number {
    try {
      return this.queue.measure(chunk);
    } catch (error) {
      this.failWritable(error);
      return 1;
    }
  }

  write(chunk: unknown, size: number): Promise<void> {
    const written = new Outcome();
    this.writes.push(written);
    try {
      this.queue.add(chunk, size);
    } catch (error) {
      this.failWritable(error);
      return written.promise;
    }
    this.updateRoom();
    this.advance();
    return written.promise;
  }

  close(): Promise<void> {
    if (this.isOver) return Promise.reject(invalidState("The stream is not writable"));
    const closing = (this.closing = new Outcome());
    if (this.isFull && this.state === "writable") this.view?.ready.resolve();
    this.queue.add(CLOSE, 0);
    this.advance();
    return closing.promise;
  }

  abort(reason: unknown): Promise<void> {
    if (this.isOver) return Promise.resolve();
    this.abortController.abort(reason);
    // A listener of the signal can end the stream.
    if (this.isOver) return Promise.resolve();
    if (this.abortion) return this.abortion.outcome.promise;
    const wasErroring = this.state === "erroring";
    const outcome = new Outcome();
    this.abortion = { outcome, reason: wasErroring ? undefined : reason, wasErroring };
    if (!wasErroring) this.startFailing(reason);
    return outcome.promise;
  }

  private get isOver(): boolean {
    return this.state === "closed" || this.state === "errored";
  }

  failWritable(error: unknown): void {
    if (this.state !== "writable") return;
    this.queue.forgetStrategy();
    this.startFailing(error);
  }

  private fail(error: unknown): void {
    if (this.state === "writable") this.startFailing(error);
    else this.finishFailing();
  }

  private startFailing(reason: unknown): void {
    this.state = "erroring";
    this.error = reason;
    if (this.view) this.view.ready = this.view.ready.failed(reason);
    if (!this.currentWrite && !this.currentClose && this.isStarted) this.finishFailing();
  }

  private finishFailing(): void {
    this.state = "errored";
    this.queue.clear();
    for (const write of this.writes.splice(0)) write.reject(this.error);
    const { abortion } = this;
    this.abortion = undefined;
    if (abortion === undefined || abortion.wasErroring) {
      abortion?.outcome.reject(this.error);
      this.rejectClosed();
      return;
    }
    const aborted = answered(() => this.sink.abort?.(abortion.reason));
    this.queue.forgetStrategy();
    aborted.then(
      () => {
        abortion.outcome.resolve();
        this.rejectClosed();
      },
      (error) => {
        abortion.outcome.reject(error);
        this.rejectClosed();
      },
    );
  }

  private rejectClosed(): void {
    this.closing?.reject(this.error);
    this.closing = undefined;
    if (this.view) this.view.closed = this.view.closed.failed(this.error);
  }

  private updateRoom(): void {
    if (this.isClosing || this.state !== "writable") return;
    const isFull = this.queue.room <= 0;
    if (isFull === this.isFull) return;
    this.isFull = isFull;
    if (!isFull) this.view?.ready.resolve();
    else if (this.view) this.view.ready = new Outcome().ignore();
  }

  /** Gives the sink what is next, one at a time. */
  private advance(): void {
    if (!this.isStarted || this.currentWrite) return;
    if (this.state === "erroring") this.finishFailing();
    else if (this.queue.isEmpty) return;
    else if (this.queue.first === CLOSE) this.closeSink();
    else this.writeToSink(this.queue.first);
  }

  private writeToSink(chunk: unknown): void {
    const write = (this.currentWrite = this.writes.shift()!);
    answeredAtOnce(() => this.sink.write?.(chunk, this.controller)).then(
      () => {
        this.currentWrite = undefined;
        write.resolve();
        this.queue.take();
        this.updateRoom();
        this.advance();
      },
      (error) => {
        this.currentWrite = undefined;
        if (this.state === "writable") this.queue.forgetStrategy();
        write.reject(error);
        this.fail(error);
      },
    );
  }

  private closeSink(): void {
    const close = (this.currentClose = this.closing!);
    this.closing = undefined;
    this.queue.take();
    const closed = answered(() => this.sink.close?.());
    this.queue.forgetStrategy();
    closed.then(
      () => {
        this.currentClose = undefined;
        close.resolve();
        this.state = "closed";
        this.error = undefined;
        this.abortion?.outcome.resolve();
        this.abortion = undefined;
        this.view?.closed.resolve();
      },
      (error) => {
        this.currentClose = undefined;
        close.reject(error);
        this.abortion?.outcome.reject(error);
        this.abortion = undefined;
        this.fail(error);
      },
    );
  }
}

const outlets = new WeakMap<WritableStream, Outlet>();

class WritableStreamDefaultController {
  readonly #outlet: Outlet;

  constructor(key: symbol, outlet: Outlet) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
    this.#outlet = outlet;
  }

  get signal(): AbortSignal {
    return this.#outlet.abortController.signal;
  }

  error(reason?: unknown): void {
    this.#outlet.failWritable(reason);
  }
}

const detachedError = (): TypeError => invalidState("The writer is not attached to a stream");
const lockedError = (): TypeError => invalidState("WritableStream is locked");
const closingError = (): TypeError => invalidState("The stream is closing or closed");

class WritableStreamDefaultWriter {
  #outlet: Outlet | undefined;
  readonly #view: View;

  constructor(stream: WritableStream) {
    const outlet = outlets.get(stream);
    if (outlet === undefined) throw new TypeError('The "stream" argument must be an instance of WritableStream.');
    if (outlet.view) throw lockedError();
    this.#outlet = outlet;
    this.#view = outlet.lock();
  }

  get closed(): Promise<void> {
    return this.#view.closed.promise;
  }

  get ready(): Promise<void> {
    return this.#view.ready.promise;
  }

  get desiredSize(): number | null {
    if (this.#outlet === undefined) throw detachedError();
    return this.#outlet.room;
  }

  abort(reason?: unknown): Promise<void> {
    return this.#outlet?.abort(reason) ?? Promise.reject(detachedError());
  }

  close(): Promise<void> {
    if (this.#outlet?.isClosing) return Promise.reject(closingError());
    return this.#outlet?.close() ?? Promise.reject(detachedError());
  }

  releaseLock(): void {
    if (this.#outlet === undefined) return;
    this.#outlet.view = undefined;
    this.#outlet = undefined;
    const released = invalidState("Writer released");
    this.#view.ready = this.#view.ready.failed(released);
    this.#view.closed = this.#view.closed.failed(released);
  }

  write(chunk?: unknown): Promise<void> {
    const outlet = this.#outlet;
    if (outlet === undefined) return Promise.reject(detachedError());
    const size = outlet.measure(chunk);
    // The strategy is code of the program, which can release this writer.
    if (outlet !== this.#outlet) return Promise.reject(detachedError());
    if (outlet.state === "errored") return Promise.reject(outlet.error);
    if (outlet.isClosing || outlet.state === "closed") return Promise.reject(closingError());
    if (outlet.state === "erroring") return Promise.reject(outlet.error);
    return outlet.write(chunk, size);
  }
}

class WritableStream {
  constructor(sink: Sink = {}, strategy: Strategy | null = {}) {
    if (!isObject(sink)) throw new TypeError('The "sink" argument must be of type object.');
    if (strategy !== null && !isObject(strategy))
      throw new TypeError('The "strategy" argument must be of type object.');
    if (sink.type !== undefined) throw new RangeError("The type of a sink must be left out");
    outlets.set(this, new Outlet(sinkOf(sink), new ChunkQueue(strategy)));
  }

  get locked(): boolean {
    return outlets.get(this)!.view !== undefined;
  }

  getWriter(): WritableStreamDefaultWriter {
    return new WritableStreamDefaultWriter(this);
  }

  abort(reason?: unknown): Promise<void> {
    if (this.locked) return Promise.reject(lockedError());
    return outlets.get(this)!.abort(reason);
  }

  close(): Promise<void> {
    if (this.locked) return Promise.reject(lockedError());
    const outlet = outlets.get(this)!;
    return outlet.isClosing ? Promise.reject(closingError()) : outlet.close();
  }
}

Object.defineProperty(globalThis, "WritableStreamDefaultController", globalClass(WritableStreamDefaultController));
Object.defineProperty(globalThis, "WritableStreamDefaultWriter", globalClass(WritableStreamDefaultWriter));
Object.defineProperty(globalThis, "WritableStream", globalClass(WritableStream));
