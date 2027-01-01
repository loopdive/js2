// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Keys from other secrets (HKDF, RFC 5869). */
import type { MakeHasher } from "./block-hasher.js";
import { Hmac } from "./hmac.js";

/** One key with all that `secret` hides. */
export function extracted(make: MakeHasher, salt: Uint8Array, secret: Uint8Array): Uint8Array<ArrayBuffer> {
  const code = Hmac.of(make, salt);
  code.update(secret);
  return code.finish();
}

/** `length` bytes for the use that `info` names. */
export function expanded(make: MakeHasher, key: Uint8Array, info: Uint8Array, length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  const code = Hmac.of(make, key);
  let last = new Uint8Array(0);
  for (let at = 0, block = 1; at < length; at += code.size, block++) {
    const next = code.copy();
    next.update(last);
    next.update(info);
    next.update(Uint8Array.of(block));
    last = next.finish();
    bytes.set(last.subarray(0, length - at), at);
  }
  return bytes;
}
