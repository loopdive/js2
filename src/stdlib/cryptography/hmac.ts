// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** HMAC (FIPS 198-1). */
import type { Hasher, MakeHasher } from "./block-hasher.js";

/** A message authentication code in the making, itself a hasher: `copy` saves the work on the key where one key serves often. */
export class Hmac implements Hasher {
  readonly #inner: Hasher;
  readonly #outer: Hasher;

  private constructor(inner: Hasher, outer: Hasher) {
    this.#inner = inner;
    this.#outer = outer;
  }

  static of(make: MakeHasher, secret: Uint8Array): Hmac {
    const [inner, outer] = [make(), make()];
    const key = new Uint8Array(inner.block);
    key.set(secret.length > inner.block ? hashOf(make, secret) : secret);
    inner.update(key.map((byte) => byte ^ 0x36));
    outer.update(key.map((byte) => byte ^ 0x5c));
    return new Hmac(inner, outer);
  }

  get block(): number {
    return this.#inner.block;
  }

  get size(): number {
    return this.#inner.size;
  }

  update(bytes: Uint8Array): void {
    this.#inner.update(bytes);
  }

  finish(): Uint8Array<ArrayBuffer> {
    this.#outer.update(this.#inner.finish());
    return this.#outer.finish();
  }

  copy(): Hmac {
    return new Hmac(this.#inner.copy(), this.#outer.copy());
  }
}

export function hashOf(make: MakeHasher, bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const hasher = make();
  hasher.update(bytes);
  return hasher.finish();
}
