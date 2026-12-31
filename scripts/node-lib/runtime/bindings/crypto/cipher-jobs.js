// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `crypto.subtle.encrypt` and `decrypt` with secret keys (`src/crypto/crypto_aes.cc`, `crypto_chacha20_poly1305.cc`). */
const { library } = requireBuiltin;
const { bytesOf } = library.internalBinding("crypto/bytes");
const { blockCipher } = library.internalBinding("crypto/cipher-kinds");
const { cipherNamed } = library.internalBinding("crypto/cipher-list");
const { CipherBase, turnKey } = library.internalBinding("crypto/ciphers");
const { Counter } = library.internalBinding("cryptography/cipher-modes");
const { Job } = library.internalBinding("crypto/jobs");
const kWebCryptoCipherEncrypt = 0;
const BLOCK = 16;

/** In the order of `kKeyVariantAES_CTR_128` and those after it, three lengths of keys for each. */
const MODES = ["ctr", "cbc", "gcm", "wrap", "ocb"];
const failed = () => new Error("Cipher job failed");

function joined(...parts) {
  const { Buffer } = requireBuiltin("buffer");
  return new Uint8Array(Buffer.concat(parts)).buffer;
}

/** The tag comes behind the message. */
function sealed(name, encrypts, key, data, start, tagLength, additional) {
  const cipher = new CipherBase(encrypts, name, key, start, tagLength);
  const end = encrypts ? data.length : data.length - tagLength;
  if (end < 0) throw failed();
  if (!encrypts) cipher.setAuthTag(data.subarray(end));
  if (additional !== undefined) cipher.setAAD(additional, end);
  const parts = [cipher.update(data.subarray(0, end)), cipher.final()];
  if (encrypts) parts.push(cipher.getAuthTag());
  return joined(...parts);
}

/** Only the last `bits` of the counter count, and no number of them may come twice. */
function counted(key, data, counter, bits) {
  if (Math.ceil(data.length / BLOCK) > 2 ** bits) throw failed();
  const turned = new Uint8Array(data);
  new Counter(blockCipher("aes", key), bytesOf(counter), bits).turn(turned);
  return turned.buffer;
}

function wrapped(name, encrypts, key, data) {
  const turned = turnKey(cipherNamed(name), key, encrypts, undefined, data);
  if (turned === undefined) throw failed();
  return turned.buffer;
}

function chained(name, encrypts, key, data, start) {
  const cipher = new CipherBase(encrypts, name, key, start, -1);
  return joined(cipher.update(data), cipher.final());
}

class AESCipherJob extends Job {
  constructor(jobMode, use, handle, data, variant, start, length, additional) {
    const mode = MODES[Math.floor(variant / 3)];
    const name = `aes-${128 + 64 * (variant % 3)}-${mode}`;
    const encrypts = use === kWebCryptoCipherEncrypt;
    super(jobMode, () => {
      const [key, bytes] = [bytesOf(handle), bytesOf(data)];
      if (mode === "ctr") return counted(key, bytes, start, length);
      if (mode === "wrap") return wrapped(name, encrypts, key, bytes);
      if (mode === "cbc") return chained(name, encrypts, key, bytes, start);
      return sealed(name, encrypts, key, bytes, start, length, additional);
    });
  }
}

class ChaCha20Poly1305CipherJob extends Job {
  constructor(jobMode, use, handle, data, start, additional) {
    const encrypts = use === kWebCryptoCipherEncrypt;
    super(jobMode, () => sealed("chacha20-poly1305", encrypts, bytesOf(handle), bytesOf(data), start, 16, additional));
  }
}

module.exports = { AESCipherJob, ChaCha20Poly1305CipherJob };
