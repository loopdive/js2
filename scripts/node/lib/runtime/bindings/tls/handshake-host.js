// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the protocol tells the program and asks it (`tls-protocol/settings`), as Node's files know it. */
const { library } = requireBuiltin;
const { publicKeyOf, readable } = library.internalBinding("crypto/certificates");
const { readCertificate } = library.internalBinding("certificates/certificate");
const { digestNamed } = library.internalBinding("crypto/digests");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { hashOf } = library.internalBinding("cryptography/hmac");
const { owner_symbol } = library.internalBinding("symbols");
const { getLibuvNow } = library.internalBinding("timers");
const { protocolList } = library.internalBinding("tls-protocol/extensions");
const { EXTENSION } = library.internalBinding("tls-protocol/numbers");
const { readSession, writeSession } = library.internalBinding("tls-protocol/sessions");
const { isSignedSo } = library.internalBinding("tls/schemes");

const bufferOf = (bytes) => requireBuiltin("buffer").Buffer.from(bytes);
/** Node takes no longer one. */
const LONGEST_SESSION = 10 * 1024;

/** The session that `writeSession` wrote, or undefined for anything else. */
function sessionIn(view) {
  try {
    return readSession(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  } catch {
    return undefined;
  }
}

class HandshakeHost {
  // What the program wants to hear.
  asksForSessions = false;
  asksForCertificate = false;
  asksForProtocol = false;
  tellsKeys = false;
  #handle;
  #settings;
  /** What a server calls the group of its connections. */
  #sessionContext;
  #isHelloSeen = false;
  #isCertificateChosen = false;
  #found;

  constructor(handle, settings, sessionContext) {
    this.#handle = handle;
    this.#settings = settings;
    this.#sessionContext = sessionContext;
  }

  now() {
    return Date.now();
  }
  #tell(name, ...args) {
    this.#handle.addEvent(() => this.#handle.callProgram(name, ...args));
  }
  started() {
    this.#tell("onhandshakestart", Math.floor(getLibuvNow()));
  }
  finished() {
    this.#tell("onhandshakedone");
  }
  data(bytes) {
    this.#handle.addEvent(() => this.#handle.giveAll(bytes));
  }
  end() {
    this.#handle.addEvent(() => this.#handle.giveEnd());
  }
  keylog(line) {
    if (this.tellsKeys) this.#tell("onkeylog", bufferOf(`${line}\n`));
  }
  statusCame(status) {
    this.#tell("onocspresponse", status === undefined ? null : bufferOf(status));
  }
  sessionMade(session) {
    if (!this.asksForSessions) return;
    const bytes = writeSession(session);
    if (bytes.length > LONGEST_SESSION) return;
    this.#handle.isHeld = this.#handle.isServer;
    this.#handle.addEvent(() => {
      this.#handle.heardSession = session;
      this.#handle.callProgram("onnewsession", bufferOf(session.id), bufferOf(bytes));
    });
  }
  chainCame(chain) {
    return this.#handle.judge(chain);
  }
  verify(bytes, version, scheme, text, signature) {
    const isSigned = () => isSignedSo(publicKeyOf(readCertificate(bytes)), version, scheme, text, signature);
    return readable(isSigned) === true;
  }

  // For a server, which waits for the answers.

  /** Asks the program later, when nothing else runs. */
  #ask(name, question) {
    this.#handle.complete(() => {
      if (this.#handle.connection !== undefined) this.#handle.callProgram(name, question);
    });
  }
  helloCame({ sessionId, extensions }, serverName) {
    if (serverName) this.#handle[owner_symbol].servername = serverName;
    const settings = this.#settings;
    settings.sessionContext = hashOf(digestNamed("sha256").make, bufferOf(`${this.#sessionContext}\0${serverName ?? ""}`)); // prettier-ignore
    // Who asked for a certificate must know for whom a session was.
    if (settings.asksForCertificate && this.#sessionContext === "") settings.usesTickets = false;
    if (!this.asksForSessions) return () => true;
    const tlsTicket = (extensions.get(EXTENSION.ticket)?.length ?? 0) > 0;
    this.#ask("onclienthello", { sessionId: bufferOf(sessionId), tlsTicket });
    return () => this.#isHelloSeen;
  }
  loadSession(view) {
    this.#found = view == null ? undefined : sessionIn(view);
  }
  helloSeen() {
    this.#isHelloSeen = true;
  }
  sessionOf() {
    return this.#found;
  }
  certificateNeeded() {
    if (!this.asksForCertificate) return () => true;
    const { isStatusWanted, serverName } = this.#handle.connection.state;
    this.#ask("oncertcb", { servername: serverName ?? "", OCSPRequest: isStatusWanted });
    return () => this.#isCertificateChosen;
  }
  certificateChosen() {
    this.#isCertificateChosen = true;
  }
  chooseProtocol(offered) {
    if (this.asksForProtocol) {
      const list = protocolList(offered)[1].subarray(2);
      const place = this.#handle.callProgram("ALPNCallback", bufferOf(list));
      return place === undefined ? undefined : list.slice(place + 1, place + 1 + list[place]);
    }
    const { protocols } = this.#settings;
    if (protocols.length === 0) return null;
    return protocols.find((own) => offered.some((one) => equalBytes(own, one)));
  }
}

module.exports = { HandshakeHost, sessionIn };
