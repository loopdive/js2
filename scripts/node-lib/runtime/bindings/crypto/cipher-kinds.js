// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** How each cipher of `cipher-list.js` begins, given its key, the direction, the start and what its mode asks for. */
const { library } = requireBuiltin;
const { Aes } = library.internalBinding("cryptography/aes");
const { TripleDes } = library.internalBinding("cryptography/triple-des");
const { Chain, CodeBook, Counter, FeedbackMode } = library.internalBinding("cryptography/cipher-modes");
const { Ccm, Gcm } = library.internalBinding("cryptography/sealed-messages");
const { ChaCha20, ChaCha20Poly1305 } = library.internalBinding("cryptography/chacha");
const { Ocb } = library.internalBinding("cryptography/ocb");

/** What turns single blocks with a key. */
const blockCipher = (family, key) => (family === "aes" ? new Aes(key) : new TripleDes(key));

const feedback = (kind) => (cipher, encrypts, start) => new FeedbackMode(cipher, encrypts, start, kind);
const MODES = {
  ecb: (cipher, encrypts) => new CodeBook(cipher, encrypts),
  cbc: (cipher, encrypts, start) => new Chain(cipher, encrypts, start),
  ctr: (cipher, _encrypts, start) => new Counter(cipher, start),
  ofb: feedback("stream"),
  cfb: feedback("block"),
  cfb8: feedback("byte"),
  gcm: (cipher, encrypts, start) => new Gcm(cipher, encrypts, start),
  ccm: (cipher, encrypts, start, tagLength, length) => new Ccm(cipher, encrypts, start, tagLength, length),
  ocb: (cipher, encrypts, start, tagLength) => new Ocb(cipher, encrypts, start, tagLength),
};

/** `length` is the one of the message, which only CCM has to know. */
function beginCipher({ kind, family }, key, encrypts, start, tagLength, length) {
  if (kind === "chacha20") return new ChaCha20(key, start);
  if (kind === "chacha20-poly1305") return new ChaCha20Poly1305(key, encrypts, start);
  return MODES[kind](blockCipher(family, key), encrypts, start, tagLength, length);
}

module.exports = { beginCipher, blockCipher };
