// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The certificates and keys by which this side proves who it is, one for each type of key. */
const { library } = requireBuiltin;
const { keyOf } = library.internalBinding("certificates/names");
const { opensslFailure, tlsFailure } = library.internalBinding("crypto/bytes");
const { keyChecks, verify } = library.internalBinding("crypto/certificate-trust");
const { certificatesIn, publicKeyOf } = library.internalBinding("crypto/certificates");
const { readKey } = library.internalBinding("crypto/key-documents");
const { kKeyFormatPEM } = library.internalBinding("crypto/key-encodings");
const { credentialOf } = library.internalBinding("tls/schemes");

class OwnCertificates {
  /** By the type of the key: the own certificate, those that the program gave with it, and the key. */
  #slots = new Map();
  #current;

  /** The first certificate in the text is the own one, the others are those above it. */
  setCert(text, leastStrength) {
    const [own, ...above] = certificatesIn(text);
    if (own === undefined) throw opensslFailure("0480006C", "PEM routines", "no start line", "PEM_");
    const isRoot = keyOf(own.subject) === keyOf(own.issuer);
    if (keyChecks.strengthOfKey(own) < leastStrength) throw tlsFailure(399, "ee key too small");
    if (!isRoot && keyChecks.strengthOfSignature(own) < leastStrength) throw tlsFailure(398, "ca md too weak");
    const key = publicKeyOf(own);
    const slot = this.#slotOf(key.type);
    if (slot.pair !== undefined && !key.equals(slot.pair)) slot.pair = undefined;
    Object.assign(slot, { own, above, key });
    this.#current = slot;
  }
  setKey(text, passphrase) {
    const pair = readKey([text, kKeyFormatPEM, undefined, passphrase ?? ""], true);
    const slot = this.#slotOf(pair.type);
    if (slot.key !== undefined && !slot.key.equals(pair))
      throw opensslFailure("05800074", "x509 certificate routines", "key values mismatch", "X509_");
    slot.pair = pair;
    this.#current = slot;
  }
  #slotOf(type) {
    if (!this.#slots.has(type)) this.#slots.set(type, {});
    return this.#slots.get(type);
  }

  /** The certificate that the program gave last; undefined without any. */
  get certificate() {
    return this.#current?.own;
  }
  /** Who issued it: one that came with it, or one of `store`. */
  issuerIn(store) {
    const own = this.certificate;
    if (own === undefined) return undefined;
    const name = keyOf(own.issuer);
    const given = this.#current.above.filter(({ subject }) => keyOf(subject) === name);
    return [...given, ...store.issuersNamed(name)].find((one) => keyChecks.fits(own, one));
  }

  /** What stands for this side in a connection; `trust` answers whom it trusts. */
  credentials(trust) {
    return [...this.#slots.values()]
      .filter(({ own, pair }) => own !== undefined && pair !== undefined)
      .map((slot) => credentialOf(slot.pair, () => this.#shownOf(slot, trust)));
  }
  /** The certificate, and those above it: that the program gave, or that it trusts. */
  #shownOf(slot, trust) {
    if (slot.above.length === 0) slot.trusted ??= verify([slot.own], { ...trust(), isForServer: true }).chain;
    return (slot.trusted ?? [slot.own, ...slot.above]).map(({ bytes }) => bytes);
  }
  /** The program trusts others now. */
  trustChanged() {
    for (const slot of this.#slots.values()) slot.trusted = undefined;
  }
}

module.exports = { OwnCertificates };
