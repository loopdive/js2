// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) `process.stdout` and `process.stderr`: every write is done when it returns. */
import { bytesOf, writeBytes } from "./streams.js";
import { type Encoding, encode } from "./text-coding.js";

type Done = () => void;

export class Output {
  constructor(readonly fd: number) {}

  write(chunk: string | Uint8Array, encoding?: Encoding | Done, done?: Done): boolean {
    const [kind, callback] = typeof encoding === "function" ? [undefined, encoding] : [encoding, done];
    if (typeof chunk !== "string" && !(chunk instanceof Uint8Array))
      throw new TypeError('The "chunk" argument must be of type string or an instance of Uint8Array.');
    writeBytes(this.fd, typeof chunk === "string" ? encode(chunk, kind) : bytesOf(chunk));
    if (callback) Promise.resolve().then(() => callback());
    return true;
  }
}
