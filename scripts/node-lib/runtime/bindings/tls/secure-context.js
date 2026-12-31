// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What connections of TLS have in common (`src/crypto/crypto_context.cc`): versions, suites, certificates, whom to trust. */
const { library } = requireBuiltin;
const { readRevocationList } = library.internalBinding("certificates/revocation");
const { bytesOf, failure, lacking, opensslFailure, tlsFailure } = library.internalBinding("crypto/bytes");
const { TrustStore, keyChecks, verify } = library.internalBinding("crypto/certificate-trust");
const { certificatesIn, publicKeyOf } = library.internalBinding("crypto/certificates");
const { readKey } = library.internalBinding("crypto/key-documents");
const { kKeyFormatPEM } = library.internalBinding("crypto/key-encodings");
const { base64Of, fromBase64 } = library.internalBinding("crypto/key-texts");
const { DerReader } = library.internalBinding("cryptography/der");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { bitsOf } = library.internalBinding("cryptography/number-bytes");
const { readPem } = library.internalBinding("cryptography/pem");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { keyOf } = library.internalBinding("certificates/names");
const { TLS12, TLS13 } = library.internalBinding("tls-protocol/numbers");
const { NEWER, OLDER, ...chosen } = library.internalBinding("tls/chosen-by-text");
const { rootStore } = library.internalBinding("tls/roots");
const { SCHEMES, credentialOf } = library.internalBinding("tls/schemes");

const OPTION = { noTickets: 0x4000, prefersOwn: 0x400000, noTls12: 0x8000000, noTls13: 0x20000000 };
/** The versions that the name of a method allows; those without a second number stop at TLS 1.2. */
const METHODS = {
  SSLv23: [0, TLS12],
  TLS: [0, TLS13],
  TLSv1: [0x301, 0x301],
  TLSv1_1: [0x302, 0x302],
  TLSv1_2: [TLS12, TLS12],
};
/** By the level of security: so many bits of work everything must withstand. */
const LEAST_STRENGTH = [0, 80, 112, 128, 192, 256];
const USUAL_LEVEL = 2;
/** In seconds, as OpenSSL has it. */
const USUAL_LIFETIME = 7200;

function versionsOf(method) {
  const invalid = (text) => failure(new TypeError(text), "ERR_TLS_INVALID_PROTOCOL_METHOD");
  const family = /^(\w+?)(_client|_server)?_method$/.exec(method)?.[1];
  if (family === "SSLv2" || family === "SSLv3") throw invalid(`${family} methods disabled`);
  if (!Object.hasOwn(METHODS, family ?? "")) throw invalid(`Unknown method: ${method}`);
  return METHODS[family];
}
const textOf = (view) => base64Of(new Uint8Array(bytesOf(view)), "latin1");
const isSame = (one, other) => equalBytes(one.bytes, other.bytes);
const strengthOfGroup = ({ bits }) => Math.min(256, bits >> 1);

class SecureContext {
  #oldest = 0;
  #newest = TLS13;
  #options = 0;
  #level = USUAL_LEVEL;
  #newer = NEWER;
  #older = OLDER;
  #groups = chosen.groupsNamed("auto");
  #schemes = SCHEMES;
  /** By the type of the key: the own certificate, those that the program gave with it, and the key. */
  #slots = new Map();
  #current;
  #store = new TrustStore();
  /** Whether nothing was added to the store that all contexts share. */
  #isStoreShared = false;
  #authorities = [];
  #revocations = [];
  #allowsPartial = false;
  #hasOwnTrust = false;
  #ticketKeys = fillRandomly(new Uint8Array(48));
  #lifetime = USUAL_LIFETIME;
  sessionContext = "";

  init(method, oldest, newest) {
    [this.#oldest, this.#newest] = method == null ? [oldest, newest || TLS13] : versionsOf(method);
  }
  getMinProto() {
    return this.#oldest;
  }
  getMaxProto() {
    return this.#newest;
  }
  setMinProto(version) {
    this.#oldest = version;
    return true;
  }
  setMaxProto(version) {
    this.#newest = version;
    return true;
  }
  setOptions(bits) {
    this.#options |= bits;
  }
  setCipherSuites(text) {
    this.#newer = chosen.newerSuites(text);
  }
  setCiphers(text) {
    const { suites, level = this.#level } = chosen.olderSuites(text);
    this.#older = suites;
    this.#level = level;
  }
  setSigalgs(text) {
    this.#schemes = chosen.schemesNamed(text);
  }
  setECDHCurve(text) {
    this.#groups = chosen.groupsNamed(text);
  }
  /** js2 has no suite that uses them. Answers a warning. */
  setDHParam(given) {
    const text = given === true ? undefined : readPem(textOf(given), (label) => label === "DH PARAMETERS");
    if (text === undefined) return undefined;
    const bits = bitsOf(DerReader.outer(fromBase64(text.base64)).integer());
    if (bits < 1024) throw failure(new TypeError("DH parameter is less than 1024 bits"), "ERR_INVALID_ARG_VALUE");
    return bits < 2048 ? "DH parameter is less than 2048 bits" : undefined;
  }

  // What this side shows.

  /** The first certificate in the text is the own one, the others are those above it. */
  setCert(text) {
    const [own, ...above] = certificatesIn(text);
    if (own === undefined) throw opensslFailure("0480006C", "PEM routines", "no start line", "PEM_");
    const least = LEAST_STRENGTH[this.#level];
    const isRoot = keyOf(own.subject) === keyOf(own.issuer);
    if (keyChecks.strengthOfKey(own) < least) throw tlsFailure(399, "ee key too small");
    if (!isRoot && keyChecks.strengthOfSignature(own) < least) throw tlsFailure(398, "ca md too weak");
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
  /** The certificate, and those above it: that the program gave, or that it trusts. */
  #shownOf(slot) {
    if (slot.above.length === 0) slot.trusted ??= verify([slot.own], { ...this.trust, isForServer: true }).chain;
    return (slot.trusted ?? [slot.own, ...slot.above]).map(({ bytes }) => bytes);
  }
  /** The certificate that the program gave last; undefined without any. */
  get certificate() {
    return this.#current?.own;
  }
  /** Whether it says nothing about certificates. */
  get isEmpty() {
    return this.certificate === undefined && !this.#hasOwnTrust && this.#revocations.length === 0;
  }
  get issuer() {
    const own = this.certificate;
    if (own === undefined) return undefined;
    const isIssuer = (one) => keyChecks.fits(own, one);
    return [...this.#current.above.filter(({ subject }) => keyOf(subject) === keyOf(own.issuer)), ...this.#store.issuersNamed(keyOf(own.issuer))].find(isIssuer); // prettier-ignore
  }
  getCertificate() {
    return bufferOf(this.certificate);
  }
  getIssuer() {
    return bufferOf(this.issuer);
  }

  // Whom it trusts.

  #ownStore() {
    this.#slots.forEach((slot) => (slot.trusted = undefined));
    if (this.#isStoreShared) this.#store = new TrustStore(this.#store);
    this.#isStoreShared = false;
    return this.#store;
  }
  addCACert(text) {
    for (const certificate of certificatesIn(text)) {
      const store = this.#ownStore();
      if (!store.issuersNamed(keyOf(certificate.subject)).some((one) => isSame(one, certificate)))
        store.add(certificate);
      this.#authorities.push(certificate.subjectBytes);
    }
    this.useOwnCA();
  }
  /** From now on this context trusts only whom the program named, even if that is nobody. */
  useOwnCA() {
    this.#hasOwnTrust = true;
  }
  addRootCerts() {
    this.#ownStore();
    this.#store = rootStore();
    this.#isStoreShared = true;
    this.#revocations = [];
  }
  addCRL(text) {
    try {
      const { base64 } = readPem(textOf(text), (label) => label === "X509 CRL");
      this.#revocations = [...this.#revocations, readRevocationList(fromBase64(base64))];
    } catch {
      throw failure(new Error("Failed to parse CRL"), "ERR_CRYPTO_OPERATION_FAILED");
    }
  }
  setAllowPartialTrustChain() {
    this.#allowsPartial = true;
  }

  // Sessions.

  setSessionIdContext(text) {
    this.sessionContext = text;
  }
  setSessionTimeout(seconds) {
    this.#lifetime = seconds;
  }
  setTicketKeys(keys) {
    this.#ticketKeys = new Uint8Array(bytesOf(keys));
  }
  getTicketKeys() {
    return requireBuiltin("buffer").Buffer.from(this.#ticketKeys);
  }

  setCertificateCompression() {
    lacking("certificateCompression");
  }
  loadPKCS12() {
    lacking("pfx");
  }
  close() {}
  /** For a part of Node in C++, which js2 has not. */
  get _external() {
    if (!(#store in this)) throw new TypeError("Illegal invocation");
    return undefined;
  }

  // For the connections.

  /** How to look at the certificates of the other side. */
  get trust() {
    return {
      store: this.#store,
      revocations: this.#revocations,
      allowsPartial: this.#allowsPartial,
      leastStrength: LEAST_STRENGTH[this.#level],
    };
  }
  /** What stands for this side in a connection. */
  get identity() {
    const slots = [...this.#slots.values()].filter(({ own, pair }) => own !== undefined && pair !== undefined);
    return {
      credentials: slots.map((slot) => credentialOf(slot.pair, () => this.#shownOf(slot))),
      authorities: this.#authorities,
    };
  }
  /** The settings of a new connection, as far as the context has them. */
  settings() {
    const least = LEAST_STRENGTH[this.#level];
    const has = (option) => (this.#options & option) !== 0;
    const isStrong = ({ strength }) => strength >= least;
    return {
      oldest: Math.max(this.#oldest, has(OPTION.noTls12) ? TLS13 : TLS12),
      newest: Math.min(this.#newest, has(OPTION.noTls13) ? TLS12 : TLS13),
      suites: [...this.#newer, ...this.#older].filter(({ cipher }) => 8 * cipher.keySize >= least),
      groups: this.#groups.filter((group) => strengthOfGroup(group) >= least).map(({ number }) => number),
      schemes: this.#schemes.filter(isStrong).map(({ number }) => number),
      prefersOwn: has(OPTION.prefersOwn),
      usesTickets: !has(OPTION.noTickets),
      ticketKeys: this.#ticketKeys,
      sessionLifetime: this.#lifetime,
      ...this.identity,
    };
  }
  /** What another context, which the program chose for the name of the server, changes in `settings` and `trust`. */
  replaceIn(settings, trust) {
    if (this.certificate !== undefined) Object.assign(settings, this.identity);
    if (this.certificate !== undefined || this.#hasOwnTrust) {
      settings.authorities = this.#authorities;
      return this.trust;
    }
    return { ...trust, revocations: [...trust.revocations, ...this.#revocations] };
  }
}

absent(SecureContext.prototype, ["enableTicketKeyCallback"]);

const bufferOf = (certificate) =>
  certificate === undefined ? null : requireBuiltin("buffer").Buffer.from(certificate.bytes);

module.exports = { SecureContext };
