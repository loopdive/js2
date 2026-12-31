// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Every key of a connection from the secret that both sides share. */
import type { MakeHasher } from "../cryptography/block-hasher.js";
import { together } from "../cryptography/blocks.js";
import { expanded, extracted } from "../cryptography/hkdf.js";
import { Hmac, hashOf } from "../cryptography/hmac.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import type { Keys } from "./protection.js";
import { NONCE } from "./protection.js";
import type { Suite } from "./suites.js";
import { number, vector } from "./wire.js";

/** `HKDF-Expand-Label` of RFC 8446. */
export function labelled(
  make: MakeHasher,
  secret: Uint8Array,
  label: string,
  context: Uint8Array,
  length = make().size,
): Uint8Array {
  const info = together([number(length, 2), vector(1, bytesOfText(`tls13 ${label}`)), vector(1, context)]);
  return expanded(make, secret, info, length);
}

/** The keys of one direction, from its secret. */
export const keysOf = ({ cipher, hash }: Suite, secret: Uint8Array): Keys => ({
  key: labelled(hash, secret, "key", new Uint8Array(0), cipher.keySize),
  start: labelled(hash, secret, "iv", new Uint8Array(0), NONCE),
});

/** The secrets of TLS 1.3 one after the other: each takes in what came last. */
export class Schedule {
  readonly #make: MakeHasher;
  #secret: Uint8Array;
  constructor(make: MakeHasher, shared: Uint8Array = new Uint8Array(make().size)) {
    this.#make = make;
    this.#secret = extracted(make, new Uint8Array(make().size), shared);
  }
  /** A secret for `label`, bound to what was said so far, of which `hash` is the hash. */
  secret(label: string, hash: Uint8Array = hashOf(this.#make, new Uint8Array(0))): Uint8Array {
    return labelled(this.#make, this.#secret, label, hash);
  }
  mix(shared: Uint8Array = new Uint8Array(this.#make().size)): void {
    this.#secret = extracted(this.#make, this.secret("derived"), shared);
  }
}

export function codeOf(make: MakeHasher, key: Uint8Array, bytes: Uint8Array): Uint8Array {
  const code = Hmac.of(make, key);
  code.update(bytes);
  return code.finish();
}

/** What proves that the sender knows `secret` and heard the same. */
export const finishedCode = (make: MakeHasher, secret: Uint8Array, hash: Uint8Array): Uint8Array =>
  codeOf(make, labelled(make, secret, "finished", new Uint8Array(0)), hash);

/** The function of TLS 1.2 that makes keys (RFC 5246, section 5). */
export function pseudorandom(
  make: MakeHasher,
  secret: Uint8Array,
  label: string,
  seed: Uint8Array,
  length: number,
): Uint8Array {
  const start = together([bytesOfText(label), seed]);
  const bytes = new Uint8Array(length);
  let chain = start;
  for (let at = 0; at < length; at += make().size) {
    chain = codeOf(make, secret, chain) as Uint8Array<ArrayBuffer>;
    bytes.set(codeOf(make, secret, together([chain, start])).subarray(0, length - at), at);
  }
  return bytes;
}

/** The keys of both directions in TLS 1.2, the client's first. */
export function keyBlock(
  suite: Suite,
  master: Uint8Array,
  clientRandom: Uint8Array,
  serverRandom: Uint8Array,
): [Keys, Keys] {
  const { keySize, openNonce } = suite.cipher;
  const startSize = NONCE - openNonce;
  const seed = together([serverRandom, clientRandom]);
  const block = pseudorandom(suite.hash, master, "key expansion", seed, 2 * (keySize + startSize));
  const keys = (index: number): Keys => ({
    key: block.subarray(index * keySize, (index + 1) * keySize),
    start: block.subarray(2 * keySize + index * startSize, 2 * keySize + (index + 1) * startSize),
  });
  return [keys(0), keys(1)];
}
