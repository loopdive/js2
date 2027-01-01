// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** TLS over any stream (`src/crypto/crypto_tls.cc`): what Node's files ask of a connection and tell it. */
const { library } = requireBuiltin;
const { bytesOf, lacking, tlsFailure } = library.internalBinding("crypto/bytes");
const { legacyOf, nativeOf, readable } = library.internalBinding("crypto/certificates");
const { Connection } = library.internalBinding("tls-protocol/connection");
const { readProtocols } = library.internalBinding("tls-protocol/extensions");
const { groupOf } = library.internalBinding("tls-protocol/groups");
const { TLS13 } = library.internalBinding("tls-protocol/numbers");
const { writeSession } = library.internalBinding("tls-protocol/sessions");
const { WireReader, vector } = library.internalBinding("tls-protocol/wire");
const { HandshakeHost, sessionIn } = library.internalBinding("tls/handshake-host");
const { errorOf, legacyPeer, nativePeer, readChain, verdictOn } = library.internalBinding("tls/peer-certificates");
const { schemeOf } = library.internalBinding("tls/schemes");
const { SecureContext } = library.internalBinding("tls/secure-context");
const { TlsStream } = library.internalBinding("tls/stream");

const bufferOf = (bytes) => requireBuiltin("buffer").Buffer.from(bytes);
/** Undefined for nothing. */
const filledBuffer = (bytes) => (bytes.length === 0 ? undefined : bufferOf(bytes));
const nameOf = (version) => (version === TLS13 ? "TLSv1.3" : "TLSv1.2");
const [SHORTEST_RECORD, LONGEST_RECORD] = [512, 16384];

/** What the context does not say. */
const OWN_SETTINGS = {
  protocols: [],
  asksForCertificate: false,
  needsCertificate: false,
  asksForStatus: false,
  status: undefined,
  serverName: undefined,
  session: undefined,
  sessionContext: new Uint8Array(0),
};

class TLSWrap extends TlsStream {
  isServer;
  /** The session that the program heard of last, while the protocol may have a newer one. */
  heardSession;
  #context;
  #settings;
  #host;
  #trust;
  /** The other side's certificates, once someone asked for them. */
  #peer;

  constructor(below, context, isServer, isBelowBusy) {
    super(below, isBelowBusy);
    this.isServer = isServer;
    this.#context = context;
    this.#settings = { ...OWN_SETTINGS, ...context.settings() };
    this.#trust = context.trust;
    this.#host = new HandshakeHost(this, this.#settings, context.sessionContext);
    this.connection = new Connection(isServer, this.#settings, this.#host);
  }
  get #state() {
    return this.connection.state;
  }

  // Before the handshake.

  start() {
    this.begin();
  }
  setVerifyMode(asks, refuses) {
    if (!this.isServer) return;
    this.#settings.asksForCertificate = asks;
    this.#settings.needsCertificate = asks && refuses;
  }
  setServername(name) {
    this.#settings.serverName = name;
  }
  setALPNProtocols(list) {
    this.#settings.protocols = list.length === 0 ? [] : readProtocols(new WireReader(vector(2, bytesOf(list))));
  }
  setSession(view) {
    this.#settings.session = sessionIn(view);
  }
  requestOCSP() {
    this.#settings.asksForStatus = true;
  }
  enableSessionCallbacks() {
    this.#host.asksForSessions = true;
  }
  enableCertCb() {
    this.#host.asksForCertificate = true;
  }
  enableALPNCb() {
    this.#host.asksForProtocol = true;
  }
  enableKeylogCallback() {
    this.#host.tellsKeys = true;
  }
  /** js2 has no text for the messages. */
  enableTrace() {}
  enablePskCallback() {
    lacking("pskCallback");
  }

  // Answers to what the handshake asked.

  loadSession(view) {
    this.#host.loadSession(view);
  }
  clientHelloDone() {
    this.#host.helloSeen();
    this.goOn();
  }
  newSessionDone() {
    this.isHeld = false;
    this.goOn();
  }
  setOCSPResponse(view) {
    this.#settings.status = new Uint8Array(bytesOf(view)).slice();
  }
  /** `sni_context` is what the program chose for the name of the server. */
  certCbDone() {
    const { sni_context: context } = this;
    if (context instanceof SecureContext) this.#use(context);
    else if (typeof context === "object" && context !== null)
      return void this.callProgram("onerror", new TypeError("Invalid SNI context"));
    this.#host.certificateChosen();
    this.goOn();
  }
  /** What speaks against these certificates of the other side; undefined where one cannot be read. */
  judge(chain) {
    const certificates = readable(() => readChain(chain));
    if (certificates === undefined) return undefined;
    this.#peer = { chain, certificates };
    return verdictOn(certificates, { ...this.#trust, isForServer: !this.isServer });
  }
  setKeyCert(context) {
    if (!this.isServer) return;
    if (!(context instanceof SecureContext)) throw new TypeError("Must give a SecureContext as first argument");
    if (context.isEmpty) throw new Error("SetKeyCert");
    this.#use(context);
  }
  #use(context) {
    this.#trust = context.replaceIn(this.#settings, this.#trust);
    if (context.certificate !== undefined) this.#context = context;
  }

  // What came of it.

  getServername() {
    return (this.isServer ? this.#state.serverName : this.#settings.serverName) ?? false;
  }
  getALPNNegotiatedProtocol() {
    const { protocol } = this.#state;
    return protocol.length > 0 && bufferOf(protocol).toString("latin1");
  }
  getProtocol() {
    const { suite } = this.#state;
    return nameOf(suite === undefined ? this.#settings.newest : suite.version);
  }
  getCipher() {
    const { suite } = this.#state;
    if (suite === undefined) return undefined;
    const { name, standardName, version } = suite;
    return { name, standardName, version: nameOf(version) };
  }
  getSharedSigalgs() {
    return this.#state.sharedSchemes.map((number) => schemeOf(number).words[0]);
  }
  getEphemeralKeyInfo() {
    if (this.isServer) return null;
    const group = groupOf(this.#state.group);
    return group === undefined ? {} : { type: "ECDH", name: group.names[0], size: group.bits };
  }
  getFinished() {
    return filledBuffer(this.#state.ownFinished);
  }
  getPeerFinished() {
    return filledBuffer(this.#state.peerFinished);
  }
  exportKeyingMaterial(length, label, context) {
    return bufferOf(this.#state.exportKeys(length, label, context && new Uint8Array(bytesOf(context))));
  }
  setMaxSendFragment(size) {
    if (size < SHORTEST_RECORD || size > LONGEST_RECORD) return 0;
    this.#state.channel.longest = size;
    return 1;
  }
  renegotiate() {
    if (this.#state.suite?.version === TLS13) throw tlsFailure(266, "wrong ssl version");
    lacking("renegotiate");
  }

  isSessionReused() {
    return this.#state.isResumed;
  }
  getSession() {
    const now = () => (this.#state.suite === undefined ? this.#settings.session : this.#state.kept());
    const session = this.heardSession ?? now();
    return session && bufferOf(writeSession(session));
  }
  getTLSTicket() {
    const session = this.heardSession ?? this.#state.session ?? this.#settings.session;
    return session && filledBuffer(session.ticket);
  }

  // Certificates.

  get #chain() {
    const { chain } = this.#state;
    if (this.#peer?.chain !== chain) this.#peer = { chain, certificates: readChain(chain) };
    return this.#peer.certificates;
  }
  hasPeerCertificate() {
    return this.#state.chain.length > 0;
  }
  getPeerCertificate(isDetailed) {
    return legacyPeer(this.#chain, this.#trust.store, isDetailed);
  }
  getPeerX509Certificate() {
    return nativePeer(this.#chain, this.#trust.store);
  }
  get #own() {
    const [shown] = readChain(this.#state.shown.slice(0, 1));
    return shown ?? this.#context.certificate;
  }
  getCertificate() {
    return this.#own && legacyOf(this.#own);
  }
  getX509Certificate() {
    return this.#own && nativeOf(this.#own);
  }
  verifyError() {
    const { chain, verdict, isResumed, suite } = this.#state;
    // In TLS 1.3 a session proves enough, also one without a certificate.
    const isProven = chain.length > 0 || (isResumed && suite.version === TLS13);
    return errorOf(isProven ? verdict : "UNABLE_TO_GET_ISSUER_CERT");
  }
}

module.exports = { TLSWrap };
