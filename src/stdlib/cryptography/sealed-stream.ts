// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What GCM and ChaCha20-Poly1305 have in common: a stream over the message, and a code of what comes out. */
import type { Blocks } from "./blocks.js";
import type { Mode, SealingMode } from "./cipher-modes.js";

/** A code in the making. */
export interface Code {
  readonly blocks: Blocks;
  /** The tag, for so many bytes that are only proven and so many of the message. */
  finish(dataLength: number, length: number): Uint8Array<ArrayBuffer>;
}

export class SealedStream implements SealingMode {
  readonly unit = 1;
  readonly pads = false;
  readonly isDataFirst = true;
  readonly #stream: Mode;
  readonly #code: Code;
  readonly #encrypts: boolean;
  #dataLength = 0;
  #length = 0;

  constructor(stream: Mode, code: Code, encrypts: boolean) {
    this.#stream = stream;
    this.#code = code;
    this.#encrypts = encrypts;
  }
  addData(bytes: Uint8Array): void {
    this.#code.blocks.update(bytes);
    this.#dataLength += bytes.length;
  }
  turn(bytes: Uint8Array): void {
    // Data may still follow where nothing of the message came.
    if (bytes.length === 0) return;
    const { blocks } = this.#code;
    if (this.#length === 0) blocks.align();
    this.#length += bytes.length;
    if (!this.#encrypts) blocks.update(bytes);
    this.#stream.turn(bytes);
    if (this.#encrypts) blocks.update(bytes);
  }
  tag(): Uint8Array<ArrayBuffer> {
    this.#code.blocks.align();
    return this.#code.finish(this.#dataLength, this.#length);
  }
}
