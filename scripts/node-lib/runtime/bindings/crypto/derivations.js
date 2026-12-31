// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Keys from passwords and from other keys: PBKDF2 (RFC 8018), HKDF (RFC 5869) and scrypt (RFC 7914). */
const { library } = requireBuiltin;
const { requireDigest, digestNamed } = library.internalBinding("crypto/digests");
const { bytesOf, failure } = library.internalBinding("crypto/bytes");
const { left } = library.internalBinding("cryptography/block-hasher");
const { Hmac } = library.internalBinding("cryptography/hmac");
const { Job } = library.internalBinding("crypto/jobs");

const noBits = () => new Error("Deriving bits failed");

function pbkdf2(make, password, salt, iterations, length) {
  const key = new Uint8Array(length);
  const code = Hmac.of(make, password);
  const salted = code.copy();
  salted.update(salt);
  for (let at = 0, block = 1; at < length; at += code.size, block++) {
    const first = salted.copy();
    first.update(new Uint8Array([block >>> 24, block >>> 16, block >>> 8, block]));
    let last = first.finish();
    const sum = last.slice();
    for (let round = 1; round < iterations; round++) {
      const next = code.copy();
      next.update(last);
      last = next.finish();
      for (let index = 0; index < sum.length; index++) sum[index] ^= last[index];
    }
    key.set(sum.subarray(0, length - at), at);
  }
  return key;
}

function hkdf(make, secret, salt, info, length) {
  const key = new Uint8Array(length);
  const extracting = Hmac.of(make, salt);
  extracting.update(secret);
  const code = Hmac.of(make, extracting.finish());
  let last = new Uint8Array(0);
  for (let at = 0, block = 1; at < length; at += code.size, block++) {
    const next = code.copy();
    next.update(last);
    next.update(info);
    next.update(new Uint8Array([block]));
    last = next.finish();
    key.set(last.subarray(0, length - at), at);
  }
  return key;
}

/** Salsa20/8 on the 16 words `x`; `before` holds what comes in. */
function salsa(x, before) {
  before.set(x);
  for (let round = 0; round < 8; round++) {
    // The columns, then the rows.
    const [step, next] = round % 2 === 0 ? [5, 4] : [5, 1];
    for (let line = 0; line < 4; line++) {
      const a = line * step;
      const place = (count) => (next === 4 ? (a + 4 * count) & 15 : (a & 12) | ((a + count) & 3));
      const [b, c, d] = [place(1), place(2), place(3)];
      x[b] ^= left((x[a] + x[d]) | 0, 7);
      x[c] ^= left((x[b] + x[a]) | 0, 9);
      x[d] ^= left((x[c] + x[b]) | 0, 13);
      x[a] ^= left((x[d] + x[c]) | 0, 18);
    }
  }
  for (let index = 0; index < 16; index++) x[index] += before[index];
}

/** Mixes the `2 * r` blocks of `words`; `mixed` is as long. */
function blockMix(words, mixed, x, before) {
  const blocks = words.length / 16;
  x.set(words.subarray(words.length - 16));
  for (let block = 0; block < blocks; block++) {
    for (let index = 0; index < 16; index++) x[index] ^= words[16 * block + index];
    salsa(x, before);
    mixed.set(x, 16 * ((block >> 1) + (block % 2 === 0 ? 0 : blocks / 2)));
  }
  words.set(mixed);
}

function romMix(words, N) {
  const { length } = words;
  const table = new Uint32Array(N * length);
  const [mixed, x, before] = [new Uint32Array(length), new Uint32Array(16), new Uint32Array(16)];
  for (let index = 0; index < N; index++) {
    table.set(words, index * length);
    blockMix(words, mixed, x, before);
  }
  for (let round = 0; round < N; round++) {
    const from = (words[length - 16] & (N - 1)) * length;
    for (let index = 0; index < length; index++) words[index] ^= table[from + index];
    blockMix(words, mixed, x, before);
  }
}

function scrypt(password, salt, N, r, p, length) {
  const { make } = digestNamed("sha256");
  const bytes = pbkdf2(make, password, salt, 1, 128 * r * p);
  const view = new DataView(bytes.buffer);
  const words = new Uint32Array(32 * r);
  for (let part = 0; part < p; part++) {
    const from = 128 * r * part;
    for (let index = 0; index < words.length; index++) words[index] = view.getUint32(from + 4 * index, true);
    romMix(words, N);
    for (let index = 0; index < words.length; index++) view.setUint32(from + 4 * index, words[index], true);
  }
  return pbkdf2(make, password, bytes, 1, length);
}

/** The limits of OpenSSL's `EVP_PBE_scrypt`. */
function checkScrypt(N, r, p, maxmem) {
  const refusal = (reason) =>
    failure(new RangeError(`Invalid scrypt params${reason}`), "ERR_CRYPTO_INVALID_SCRYPT_PARAMS");
  if (N < 2 || (N & (N - 1)) !== 0) throw refusal("");
  const isOutOfRange = p > (2 ** 30 - 1) / r || (16 * r <= 31 && N >= 2 ** (16 * r));
  if (isOutOfRange || 128 * r * p + 32 * r * (N + 2) * 4 > maxmem)
    throw refusal(": error:030000AC:digital envelope routines::memory limit exceeded");
}

class PBKDF2Job extends Job {
  constructor(mode, password, salt, iterations, length, name) {
    const { make, isExtendable } = requireDigest(name);
    const [secret, salted] = [bytesOf(password), bytesOf(salt)];
    super(mode, () => {
      if (isExtendable) throw new Error("error:1C8000B7:Provider routines::xof digests not allowed");
      if (length === 0) throw noBits();
      return pbkdf2(make, secret, salted, iterations, length).buffer;
    });
  }
}

class HKDFJob extends Job {
  constructor(mode, name, key, salt, info, length) {
    const { make, isExtendable } = requireDigest(name);
    if (length > 255 * make().size) throw failure(new RangeError("Invalid key length"), "ERR_CRYPTO_INVALID_KEYLEN");
    const [secret, salted, context] = [bytesOf(key), bytesOf(salt), bytesOf(info)];
    super(mode, () => {
      if (isExtendable || length === 0) throw noBits();
      return hkdf(make, secret, salted, context, length).buffer;
    });
  }
}

class ScryptJob extends Job {
  constructor(mode, password, salt, N, r, p, maxmem, length) {
    checkScrypt(N, r, p, maxmem);
    const [secret, salted] = [bytesOf(password), bytesOf(salt)];
    super(mode, () => (length === 0 ? new ArrayBuffer(0) : scrypt(secret, salted, N, r, p, length).buffer));
  }
}

module.exports = { PBKDF2Job, HKDFJob, ScryptJob };
