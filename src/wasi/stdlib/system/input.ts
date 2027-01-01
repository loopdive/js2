// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) `process.stdin`: the part of node's readable streams that programs use for their input. */
import { Utf8Decoder } from "../../../stdlib/encoding/utf8.js";
import { BYTES_SIZE } from "./memory.js";
import { READ, readBytes, waitFor } from "./streams.js";
import { Buffer, type Encoding, decode, encodingOf, joined } from "./text-coding.js";

type Chunk = string | Buffer;
type Listener = (chunk?: Chunk) => void;

/** For how many milliseconds the program waits for input before it looks after its timers again. */
const PATIENCE = 10;

export class Input {
  readonly fd = 0;
  readableEnded = false;
  private listeners: Record<string, Listener[]> = {};
  private encoding: Encoding;
  private decoder: Utf8Decoder | undefined;
  /** What arrived and nobody took. */
  private held: Chunk[] = [];
  private flows = false;
  private isRunning = false;
  private isAtEnd = false;
  /** A `read` asked for more than is held. */
  private isShort = false;

  setEncoding(encoding: Encoding): this {
    this.encoding = encodingOf(encoding);
    if (this.encoding === "utf8") this.decoder = new Utf8Decoder();
    return this;
  }

  on(event: string, listener: Listener): this {
    (this.listeners[event] ??= []).push(listener);
    if (event === "data" && !this.listensTo("readable")) this.resume();
    if (event === "readable") {
      this.flows = false;
      this.run();
    }
    return this;
  }
  addListener(event: string, listener: Listener): this {
    return this.on(event, listener);
  }
  once(event: string, listener: Listener): this {
    const once: Listener = (chunk) => {
      this.off(event, once);
      listener.call(this, chunk);
    };
    return this.on(event, once);
  }
  off(event: string, listener: Listener): this {
    this.listeners[event] = (this.listeners[event] ?? []).filter((own) => own !== listener);
    return this;
  }
  removeListener(event: string, listener: Listener): this {
    return this.off(event, listener);
  }
  removeAllListeners(event?: string): this {
    if (event === undefined) this.listeners = {};
    else this.listeners[event] = [];
    return this;
  }

  resume(): this {
    this.flows = true;
    this.run();
    return this;
  }
  pause(): this {
    this.flows = false;
    return this;
  }
  /** Reads no more: a program that waits for nothing else ends. */
  destroy(): this {
    this.flows = false;
    this.held = [];
    this.readableEnded = true;
    this.emit("close");
    return this;
  }
  isPaused(): boolean {
    return !this.flows;
  }

  /** What has arrived, or exactly `size` units of it; null where there is not as much. */
  read(size?: number): Chunk | null {
    const all = this.joined();
    if (all.length === 0) return null;
    if (size === undefined || size === all.length) this.held = [];
    else if (size < all.length) this.held = [all.slice(size) as Chunk];
    else if (this.isAtEnd) this.held = [];
    else {
      this.isShort = true;
      this.run();
      return null;
    }
    this.run();
    return size === undefined || size >= all.length ? all : (all.slice(0, size) as Chunk);
  }

  /** Without an async generator, which alone brings 150 KB. */
  [Symbol.asyncIterator](): AsyncIterator<Chunk, undefined> {
    return {
      next: () => this.next(),
      return: () => Promise.resolve({ value: undefined, done: true }),
    };
  }

  private next(): Promise<IteratorResult<Chunk, undefined>> {
    const value = this.read();
    if (value !== null) return Promise.resolve({ value, done: false });
    if (this.isAtEnd) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => void this.once("readable", () => resolve(this.next())));
  }

  private listensTo(event: string): boolean {
    return (this.listeners[event] ?? []).length > 0;
  }

  private emit(event: string, chunk?: Chunk): void {
    for (const listener of [...(this.listeners[event] ?? [])]) listener.call(this, chunk);
  }

  private joined(): Chunk {
    if (this.held.length === 1) return this.held[0]!;
    if (this.encoding) return this.held.join("");
    return joined(this.held as Buffer[]);
  }

  private run(): void {
    if (this.isRunning || this.readableEnded) return;
    this.isRunning = true;
    setImmediate(() => this.turn());
  }

  /** Hands over what is there. In between the timers and promises of the program have their turn. */
  private turn(): void {
    this.isRunning = false;
    const takesMore = this.flows || this.held.length === 0 || this.isShort;
    if (this.readableEnded) return;
    if (this.flows && this.held.length > 0) this.emit("data", this.read()!);
    else if (this.isAtEnd) {
      if (this.held.length > 0) return;
      this.readableEnded = true;
      this.emit("end");
      this.emit("close");
      return;
    } else if (takesMore && waitFor(0, READ, PATIENCE)) this.take(readBytes(0, BYTES_SIZE));
    if (this.flows || (this.listensTo("readable") && (this.held.length === 0 || this.isShort)) || this.isAtEnd)
      this.run();
  }

  private take(bytes: Uint8Array<ArrayBuffer>): void {
    this.isAtEnd = bytes.length === 0;
    this.isShort = false;
    const chunk = this.decoded(bytes);
    if (chunk.length > 0) this.held.push(chunk);
    if (this.flows && chunk.length > 0) this.emit("data", this.read()!);
    else if (this.listensTo("readable")) this.emit("readable");
  }

  private decoded(bytes: Uint8Array<ArrayBuffer>): Chunk {
    if (!this.encoding) return new Buffer(bytes.buffer);
    if (!this.decoder) return decode(bytes, this.encoding);
    return this.isAtEnd ? this.decoder.end() : this.decoder.write(bytes);
  }
}
