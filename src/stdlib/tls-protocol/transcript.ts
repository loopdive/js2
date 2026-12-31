// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** All that both sides said, of which they compare the hash. */
import type { Hasher, MakeHasher } from "../cryptography/block-hasher.js";
import { together } from "../cryptography/blocks.js";
import { MESSAGE } from "./numbers.js";
import { message } from "./messages.js";

export class Transcript {
  /** Kept until it is known which hash functions this connection needs. */
  #words: Uint8Array[] | undefined = [];
  #hasher: Hasher | undefined;

  add(bytes: Uint8Array): void {
    this.#words?.push(bytes);
    this.#hasher?.update(bytes);
  }
  start(make: MakeHasher): void {
    this.#hasher = make();
    this.#hasher.update(together(this.#words!));
  }
  /** The words themselves, which a client's key signs in TLS 1.2. */
  all(): Uint8Array {
    return together(this.#words!);
  }
  forget(): void {
    this.#words = undefined;
  }
  /** The hash up to now, and of `more`. */
  hash(more: Uint8Array = new Uint8Array(0)): Uint8Array {
    const hasher = this.#hasher!.copy();
    hasher.update(more);
    return hasher.finish();
  }
  /** The same with a hash function that both sides may still not choose. */
  hashWith(make: MakeHasher, more: Uint8Array): Uint8Array {
    const hasher = make();
    hasher.update(together([...this.#words!, more]));
    return hasher.finish();
  }
  /** The first hello stands there as its hash, once the server asked for another one. */
  replaceHello(make: MakeHasher): void {
    this.#words = [message(MESSAGE.helloHash, this.hashWith(make, new Uint8Array(0))).bytes];
  }
}
