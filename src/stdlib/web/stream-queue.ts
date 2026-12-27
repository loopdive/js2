// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10057) What waits in a stream, readable or writable, and how much room is left (Streams Standard §8.1). */

export interface Strategy {
  readonly highWaterMark?: number;
  readonly size?: (chunk: unknown) => number;
}

export const invalidState = (message: string): TypeError =>
  Object.assign(new TypeError(`Invalid state: ${message}`), { code: "ERR_INVALID_STATE" });

/** `value`, which the program gave as `name`: a function or nothing. */
export function checkedFunction<Value>(value: Value, name: string): Value {
  if (value === undefined || typeof value === "function") return value;
  throw new TypeError(`The "${name}" property must be of type function.`);
}

export class ChunkQueue {
  private readonly chunks: { readonly chunk: unknown; readonly size: number }[] = [];
  private readonly highWaterMark: number;
  /** The program's strategy, or none once the stream has ended. */
  private sizeOf: ((chunk: unknown) => number) | undefined;
  private size = 0;

  constructor(strategy: Strategy | null) {
    const { highWaterMark = 1, size } = strategy ?? {};
    this.highWaterMark = +highWaterMark;
    if (!(this.highWaterMark >= 0))
      throw new RangeError(`The highWaterMark of a stream must not be ${this.highWaterMark}`);
    this.sizeOf = checkedFunction(size, "strategy.size");
  }

  get room(): number {
    return this.highWaterMark - this.size;
  }

  get isEmpty(): boolean {
    return this.chunks.length === 0;
  }

  get first(): unknown {
    return this.chunks[0]!.chunk;
  }

  /** What the program's strategy says that `chunk` takes. */
  measure(chunk: unknown): number {
    const { sizeOf } = this;
    return sizeOf ? +sizeOf(chunk) : 1;
  }

  /** The program is asked for no further size. */
  forgetStrategy(): void {
    this.sizeOf = undefined;
  }

  add(chunk: unknown, size: number): void {
    if (!(size >= 0 && size < Infinity)) throw new RangeError(`The size of a chunk must not be ${size}`);
    this.chunks.push({ chunk, size });
    this.size += size;
  }

  take(): unknown {
    const { chunk, size } = this.chunks.shift()!;
    // Sums of fractions can end below zero.
    this.size = Math.max(this.size - size, 0);
    return chunk;
  }

  clear(): void {
    this.chunks.length = 0;
    this.size = 0;
  }
}
