// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What goes from a session to its socket (`Http2Session::SendPendingData` and what belongs to it): the protocol's writer. */
const { library } = requireBuiltin;
const { constants } = library.internalBinding("http2/constants");
const { callbacks } = library.internalBinding("http2/callbacks");
const { ERROR, FRAME, FRAME_HEADER, codeOf } = library.internalBinding("http2-protocol/protocol");
const { fromLoop } = library.internalBinding("callback_scope");
const { completeForSystem } = library.internalBinding("timers");

/** With padding, the lengths of whole frames are multiples of this. */
const ALIGNMENT = 8;
/** The program need not hear of a frame that is late for its stream or session. */
const LATE = new Set([ERROR.SESSION_CLOSING, ERROR.STREAM_CLOSED, ERROR.STREAM_CLOSING]);

module.exports.Outgoing = class Outgoing {
  #session;
  #padding;
  #isScheduled = false;
  #isInScope = false;
  #isSending = false;
  /** The stream whose body goes out now; the program can destroy it while it is asked for that. */
  #bodyStream;
  /** Whether the socket has something that it could not take at once. */
  isWriting = false;
  /** What the protocol gives, with the requests that end when it is on its way. */
  #parts = [];
  partCount = 0;
  pendingResets = new Set();
  /** How many of the program's own GOAWAY frames wait; after any other the protocol has ended the connection. */
  goawayCount = 0;
  hasEndedItself = false;

  constructor(session, padding) {
    this.#session = session;
    this.#padding = padding;
  }

  // The protocol's side.

  send(bytes) {
    this.#parts.push({ bytes });
  }
  body(streamId, room) {
    this.#bodyStream = this.#session.streams.get(streamId);
    return this.#bodyStream === undefined ? null : this.#bodyStream.body(room);
  }
  sendBody(_streamId, size) {
    this.#parts.push(...this.#bodyStream.takeBody(size));
  }
  pad(length, most) {
    if (this.#padding === constants.PADDING_STRATEGY_NONE) return length;
    if (this.#padding === constants.PADDING_STRATEGY_MAX) return most;
    const over = (length + FRAME_HEADER) % ALIGNMENT;
    return over === 0 ? length : Math.min(length + ALIGNMENT - over, most);
  }
  frameSent(type) {
    if (type !== FRAME.GOAWAY) return;
    if (this.goawayCount > 0) this.goawayCount--;
    else if (!this.#session.isEnding) this.hasEndedItself = true;
  }
  frameNotSent(type, streamId, error) {
    const stream = this.#session.streams.get(streamId);
    if (LATE.has(error)) {
      if (stream !== undefined && !stream.isDestroyed) stream.dropHeaders();
      if (type !== FRAME.GOAWAY) return;
    }
    this.#session.call(callbacks.onFrameError, streamId, type, codeOf(error));
  }

  // The session's side.

  get isInScope() {
    return this.#isInScope;
  }
  /** Runs `part`, which can leave the protocol something to send; that goes out in the next turn, all at once. */
  inScope(part) {
    if (this.#isInScope || this.#isScheduled) return part();
    this.#isInScope = true;
    try {
      return part();
    } finally {
      this.#isInScope = false;
      if (!this.#isScheduled) this.schedule();
    }
  }
  schedule() {
    if (!this.#session.protocol.wantsWrite()) return;
    this.#isScheduled = true;
    completeForSystem(() => {
      if (this.#isScheduled) this.flush();
    });
  }
  /** Sends all that can go now; false where something else is on its way. */
  flush() {
    const session = this.#session;
    if (session.isDestroyed) return true;
    this.#isScheduled = false;
    if (this.#isSending || session.isReceiving) return false;
    this.#isSending = true;
    try {
      session.protocol.send();
    } catch (error) {
      this.#isSending = false;
      throw error;
    }
    const buffers = this.#parts.map(({ bytes }) => bytes);
    if (buffers.length === 0) {
      this.#settle();
      return true;
    }
    this.partCount += buffers.length;
    this.isWriting = true;
    const request = session.socket.send(buffers);
    if (typeof request === "object") request.oncomplete = () => fromLoop(() => this.#afterWrite());
    else {
      this.isWriting = false;
      this.#settle();
      session.tellIfGraceful();
    }
    session.stopReadingIfNeeded();
    if (!this.hasEndedItself && !session.hasLostStreams()) return true;
    this.hasEndedItself = false;
    if (!session.isEnding) session.call(callbacks.onError, ERROR.PROTO);
    return true;
  }
  #afterWrite() {
    const session = this.#session;
    session.tellIfGraceful();
    this.isWriting = false;
    this.#settle();
    session.startReading();
    if (session.isDestroyed) session.finish();
    else if (!this.#isScheduled) this.schedule();
  }
  #settle() {
    this.#isSending = false;
    for (const { stream, request } of this.#parts.splice(0)) if (request !== undefined) stream.end(request, 0);
    if (this.pendingResets.size === 0) return;
    const streamIds = [...this.pendingResets];
    this.pendingResets.clear();
    this.flush();
    for (const streamId of streamIds) this.#session.streams.get(streamId)?.flushReset();
  }
};
