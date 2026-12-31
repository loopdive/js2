// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * A stream whose bytes go through TLS on their way to another one (`src/crypto/crypto_tls.cc`). Everything is one
 * round: what waits is sealed, what came is opened, the program hears of it, what is sealed goes out. What the program
 * does meanwhile starts no round within the round, but another one after it.
 */
const { library } = requireBuiltin;
const { StreamBase } = library.internalBinding("net/stream-base");
const { call, currentFrame, enterProgram, fromLoop } = library.internalBinding("callback_scope");
const { tlsFailure } = library.internalBinding("crypto/bytes");
const { together } = library.internalBinding("cryptography/blocks");
const { WriteWrap, kLastWriteErr, streamBaseState } = library.internalBinding("stream_wrap");
const { TlsFailure } = library.internalBinding("tls-protocol/failures");
const { UV_ECANCELED, UV_EOF, UV_EPROTO } = library.internalBinding("uv");

/** The failure as Node's program sees it; one that the other side told of has the number of its alert. */
function errorOf(failure) {
  if (!(failure instanceof TlsFailure)) return failure;
  const error = tlsFailure(failure.reasonNumber, failure.message);
  if (failure.isFromPeer) error.message += `:SSL alert number ${failure.alert}`;
  return error;
}
const viewOf = ({ buffer, byteOffset, byteLength }) => new Uint8Array(buffer, byteOffset, byteLength);

class TlsStream extends StreamBase {
  /** The connection of `tls-protocol/connection`; undefined once the program is done with it. */
  connection;
  /** While the program looks at a new session, nothing goes out. */
  isHeld = false;
  #below;
  #frame = currentFrame();
  /** What the program will hear of this round. */
  #events = [];
  #isInRound = false;
  /** Whether the protocol works, which may ask the program something. */
  #isWorking = false;
  #needsRound = false;
  /** What the program wrote before the handshake was done. */
  #unsealed = [];
  /** The write whose end the program waits for, and whether all of it is sealed. */
  #request;
  #isRequestSealed = false;
  /** The size of what is on its way below. */
  #sending = 0;
  /** Whether those who had the stream below before still write to it. */
  #isBelowBusy;
  #isShut = false;
  /** The end that the program asked for while the protocol worked, or while it looked at a session. */
  #lateShutdown;
  #hasEnded = false;

  constructor(below, isBelowBusy) {
    super();
    this.#below = below;
    this.#isBelowBusy = isBelowBusy;
    this.fd = below.fd;
    below.consume(this);
  }
  isGone() {
    return this.connection === undefined || this.#below.isGone();
  }
  get writeQueueSize() {
    return this.#sending + (this.connection?.outputSize ?? 0);
  }

  // What the program hears.

  callProgram(name, ...args) {
    return call(this.#frame, this[name], this, ...args);
  }
  tell(count, bytes) {
    let answer;
    enterProgram(this.#frame, () => (answer = super.tell(count, bytes)));
    return answer;
  }
  /** Tells the program with `event` when the protocol has come to a stop in this round. */
  addEvent(event) {
    this.#events.push(event);
  }
  giveAll(bytes) {
    for (let at = 0; at < bytes.length && !this.isGone(); ) {
      const part = bytes.subarray(at, at + this.longestRead);
      at += part.length;
      this.giveBytes(part);
    }
  }
  giveEnd() {
    if (this.#hasEnded) return;
    this.#hasEnded = true;
    this.give(UV_EOF);
  }

  // The rounds.

  /** The first round of a side that waits for nobody. */
  begin() {
    if (this.connection?.hasStarted === false) this.#round(() => this.connection.start());
  }
  /** Goes on, after something has come or the program has answered. */
  goOn() {
    this.#needsRound = true;
    if (this.#isInRound) return;
    while (this.#needsRound && this.connection !== undefined) this.#round(() => this.connection.advance());
  }
  #round(work) {
    this.#isInRound = true;
    this.#needsRound = false;
    try {
      this.#seal();
      const failure = this.#hasEnded ? undefined : this.#failureOf(work);
      this.#tellAll();
      this.#seal();
      this.#flush();
      this.#shutLate();
      if (failure !== undefined && this.connection !== undefined) this.callProgram("onerror", errorOf(failure));
    } finally {
      this.#isInRound = false;
    }
  }
  /** The program's queues run once it has heard of everything. */
  #tellAll() {
    const events = this.#events.splice(0);
    if (events.length === 0) return;
    enterProgram(this.#frame, () => {
      for (const event of events) if (this.connection !== undefined) event();
    });
  }
  #failureOf(work) {
    this.#isWorking = true;
    try {
      work();
      return undefined;
    } catch (failure) {
      return failure;
    } finally {
      this.#isWorking = false;
    }
  }
  #seal() {
    if (this.#unsealed.length === 0 || !this.connection?.canSend) return;
    const [first, ...more] = this.#unsealed.splice(0);
    this.connection.send(more.length === 0 ? first : together([first, ...more]));
  }
  #flush() {
    const { connection } = this;
    if (connection === undefined || this.#sending > 0 || this.isHeld || this.#isBelowBusy) return;
    if (this.#request !== undefined && connection.state.isDone) this.#isRequestSealed = true;
    if (connection.outputSize === 0) {
      if (this.#unsealed.length === 0) this.#settleWrite(0);
      return;
    }
    this.#sending = connection.outputSize;
    this.#sendBelow(connection.takeOutput(), (status) => this.#afterFlush(status));
  }
  #afterFlush(status) {
    if (status !== 0) {
      if (!this.#isShut) this.#settleWrite(status);
      return;
    }
    this.#sending = 0;
    this.#seal();
    this.#flush();
  }
  #sendBelow(chunks, sent) {
    const answer = this.#below.send(chunks);
    if (typeof answer === "number") return sent(answer);
    if (streamBaseState[kLastWriteErr] !== 0) return sent(streamBaseState[kLastWriteErr]);
    answer.oncomplete = (status) => fromLoop(() => sent(status));
    if (answer.writeStatus !== null) answer.oncomplete(answer.writeStatus);
  }

  // What the program wants.

  send(chunks) {
    const bytes = chunks.map(viewOf).filter(({ length }) => length > 0);
    const size = bytes.reduce((sum, { length }) => sum + length, 0);
    const { connection } = this;
    if (connection === undefined || connection.isOver) {
      const request = Object.assign(new WriteWrap(), connection === undefined && { error: "Write after DestroySSL" });
      this.noteWrite(size, false, UV_EPROTO);
      return request;
    }
    const request = new WriteWrap();
    this.bytesWritten += size;
    this.begin();
    if (size === 0 && !this.#isInRound) this.goOn();
    if (size === 0 && (this.connection === undefined || (this.connection.canSend && this.writeQueueSize === 0))) {
      // The stream below may have to do something all the same.
      this.#sendBelow(chunks, (status) => this.#settle(request, status));
    } else {
      this.#request = request;
      this.#unsealed.push(...bytes);
      this.#seal();
      this.#flush();
    }
    // Last, as the stream below notes its own there.
    this.noteWrite(size, true);
    return request;
  }
  /** Always later, as the program has the request only once `send` has answered. */
  #settle(request, status) {
    this.complete(() => this.settle(request, status));
  }
  #settleWrite(status, text) {
    if (!this.#isRequestSealed) return;
    const request = this.#request;
    this.#request = undefined;
    this.#isRequestSealed = false;
    if (text !== undefined) request.error = text;
    this.#settle(request, status);
  }
  shutdown(request) {
    if (this.#isWorking || this.isHeld) {
      this.#lateShutdown = request;
      return 0;
    }
    this.connection?.close();
    this.#isShut = true;
    this.#flush();
    return this.#below.shutdown(request);
  }
  #shutLate() {
    const request = this.#lateShutdown;
    if (request === undefined || !this.connection?.canSend || this.isHeld) return;
    this.#lateShutdown = undefined;
    const error = this.shutdown(request);
    if (error !== 0) this.settle(request, error);
  }
  readStart() {
    return this.#hasEnded ? 0 : this.#below.readStart();
  }
  readStop() {
    return this.#below.readStop();
  }
  writesIssuedByPrevListenerDone() {
    this.#isBelowBusy = false;
    this.#flush();
  }
  destroySSL() {
    if (this.connection === undefined) return;
    this.#isRequestSealed = this.#request !== undefined;
    this.#settleWrite(UV_ECANCELED, "Canceled because of SSL destruction");
    if (this.#lateShutdown !== undefined) this.#settle(this.#lateShutdown, UV_ECANCELED);
    this.#lateShutdown = undefined;
    this.connection = undefined;
    this.#below.unconsume(this);
  }

  // What comes from the stream below.

  onRead(count, bytes) {
    if (this.#hasEnded || this.connection === undefined) return;
    fromLoop(() => {
      if (count > 0) this.connection.receive(bytes);
      this.begin();
      this.goOn();
      if (count === UV_EOF) this.giveEnd();
      else if (count < 0) this.give(count);
    });
  }
  /** The same for bytes that came before this stream was there. */
  receive(buffer) {
    this.onRead(buffer.length, viewOf(buffer));
  }
}

module.exports = { TlsStream };
