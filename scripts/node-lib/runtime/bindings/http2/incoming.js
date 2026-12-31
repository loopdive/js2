// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What of the other end's frames reaches the program (`Http2Session::On…` and `Handle…Frame`): the protocol's reader. */
const { library } = requireBuiltin;
const { constants } = library.internalBinding("http2/constants");
const { callbacks } = library.internalBinding("http2/callbacks");
const { isFurther } = library.internalBinding("http2/settings");
const { Http2Stream } = library.internalBinding("http2/stream");
const { ERROR, FRAME, SETTING } = library.internalBinding("http2-protocol/protocol");
const { NGHTTP2_FLAG_ACK, NGHTTP2_FLAG_END_STREAM, MAX_MAX_FRAME_SIZE } = constants;

/** The bytes of a session's `fields`; the bits are of the first. The two limits have four bytes each. */
const FIELD = {
  kBitfield: 0,
  kSessionPriorityListenerCount: 1,
  kSessionFrameErrorListenerCount: 2,
  kSessionMaxInvalidFrames: 4,
  kSessionMaxRejectedStreams: 8,
  kSessionUint8FieldCount: 12,
};
const BIT = {
  kSessionHasRemoteSettingsListeners: 0,
  kSessionRemoteSettingsIsUpToDate: 1,
  kSessionHasPingListeners: 2,
  kSessionHasAltsvcListeners: 3,
};
const MOST_INVALID_FRAMES = 1000;
const MOST_REJECTED_STREAMS = 100;
/** The errors after which the program cannot go on with the session. */
const FATAL = new Set([ERROR.STREAM_CLOSED, ERROR.FLOW_CONTROL, ERROR.PROTO]);
const FIRST_FATAL = -900;

const bufferOf = (bytes) => requireBuiltin("buffer").Buffer.from(bytes);

module.exports.FIELD = FIELD;
module.exports.BIT = BIT;
module.exports.Incoming = class Incoming {
  #session;
  fields = new Uint8Array(FIELD.kSessionUint8FieldCount);
  #limits = new DataView(this.fields.buffer);
  #invalidFrames = 0;
  #rejectedStreams = 0;
  /** The further settings that the program wants to hear of, and what the other end said of them. */
  #wantedSettings;
  furtherSettings = new Map();
  /** Whether the socket closed while its bytes were read. */
  isAborted = false;
  /** Why the program hears of an error with a name. */
  errorName = null;

  constructor(session, wantedSettings) {
    this.#session = session;
    this.#wantedSettings = wantedSettings;
    this.#limits.setUint32(FIELD.kSessionMaxInvalidFrames, MOST_INVALID_FRAMES, true);
    this.#limits.setUint32(FIELD.kSessionMaxRejectedStreams, MOST_REJECTED_STREAMS, true);
  }
  #has(bit) {
    return (this.fields[FIELD.kBitfield] & (1 << bit)) !== 0;
  }
  /** False where this is one frame too many of those that are of no use. */
  #allowsInvalid() {
    if (this.#invalidFrames++ <= this.#limits.getUint32(FIELD.kSessionMaxInvalidFrames, true)) return true;
    this.errorName = "ERR_HTTP2_TOO_MANY_INVALID_FRAMES";
    return false;
  }

  isGone() {
    this.isAborted ||= this.#session.isSocketGone();
    return this.isAborted;
  }
  settingsMissing() {
    this.#session.call(callbacks.onError, ERROR.PROTO);
  }
  invalidFrame(error) {
    if (!this.#allowsInvalid()) return false;
    if (error < FIRST_FATAL || FATAL.has(error)) this.#session.call(callbacks.onError, error);
    return true;
  }

  beginHeaders(streamId, kind) {
    const session = this.#session;
    if (session.isEnding) {
      if (!session.streams.has(streamId)) session.protocol.reset(streamId, constants.NGHTTP2_REFUSED_STREAM);
      return false;
    }
    const stream = session.streams.get(streamId);
    if (stream !== undefined) {
      if (!stream.isDestroyed) stream.startHeaders(kind);
      return true;
    }
    if (session.canAddStream()) {
      new Http2Stream(session, streamId, kind);
      this.#rejectedStreams = 0;
      return true;
    }
    if (this.#rejectedStreams++ > this.#limits.getUint32(FIELD.kSessionMaxRejectedStreams, true)) return null;
    session.protocol.reset(streamId, constants.NGHTTP2_ENHANCE_YOUR_CALM);
    return false;
  }
  header(streamId, name, value, isSensitive) {
    const session = this.#session;
    const stream = session.streams.get(streamId);
    if (stream === undefined) return false;
    const mostBytes = Math.min(session.protocol.localSettings[SETTING.MAX_HEADER_LIST_SIZE], MAX_MAX_FRAME_SIZE);
    if (stream.isDestroyed || stream.addHeader(name, value, isSensitive, session.mostHeaders, mostBytes)) return true;
    stream.rstStream(constants.NGHTTP2_ENHANCE_YOUR_CALM);
    return false;
  }
  data(streamId, bytes) {
    const session = this.#session;
    if (session.isEnding) return;
    session.protocol.consume(bytes.length);
    const stream = session.streams.get(streamId);
    if (stream !== undefined && !stream.isDestroyed) stream.receive(bytes);
  }
  streamClosed(streamId, code) {
    const stream = this.#session.streams.get(streamId);
    if (stream === undefined || stream.isDestroyed) return;
    stream.close(code);
    if (!stream.call(callbacks.onStreamClose, code, stream.isReset)) stream.destroy();
  }

  frame(frame) {
    const session = this.#session;
    if (session.isEnding) return true;
    const { type, streamId, flags } = frame;
    switch (type) {
      case FRAME.DATA:
        return this.#endData(frame);
      case FRAME.HEADERS:
      case FRAME.PUSH_PROMISE:
        this.#headers(frame.promisedId || streamId, flags);
        break;
      case FRAME.RST_STREAM: {
        const stream = session.streams.get(streamId);
        if (stream !== undefined) stream.isReset = true;
        break;
      }
      case FRAME.SETTINGS:
        this.#settings(frame);
        break;
      case FRAME.PRIORITY:
        if (this.fields[FIELD.kSessionPriorityListenerCount] > 0)
          session.call(callbacks.onPriority, streamId, frame.dependsOn, frame.weight, frame.isExclusive);
        break;
      case FRAME.GOAWAY: {
        const { code, lastStreamId, data } = frame;
        session.call(callbacks.onGoaway, code, lastStreamId, data.length > 0 ? bufferOf(data) : undefined);
        break;
      }
      case FRAME.PING:
        this.#ping(frame);
        break;
      case FRAME.ALTSVC:
        if (this.#has(BIT.kSessionHasAltsvcListeners))
          session.call(callbacks.onAlternative, streamId, frame.origin, frame.value);
        break;
      case FRAME.ORIGIN:
        session.call(callbacks.onOrigins, frame.origins);
    }
    return true;
  }
  #endData({ streamId, flags, length }) {
    const stream = this.#session.streams.get(streamId);
    if (stream !== undefined && !stream.isDestroyed && (flags & NGHTTP2_FLAG_END_STREAM) !== 0) stream.receiveEnd();
    else if (length === 0) return this.#allowsInvalid();
    return true;
  }
  #headers(streamId, flags) {
    const session = this.#session;
    const stream = session.streams.get(streamId);
    if (stream === undefined || stream.isDestroyed) return;
    const headers = stream.takeHeaders();
    const listing = headers.flatMap(({ name, value }) => [name, value]);
    const sensitive = headers.filter(({ isSensitive }) => isSensitive).map(({ name }) => name);
    session.call(callbacks.onHeaders, stream, streamId, stream.headersKind, flags, listing, sensitive);
  }
  #settings({ flags, settings }) {
    const session = this.#session;
    if ((flags & NGHTTP2_FLAG_ACK) !== 0) {
      session.confirmations.answer();
      return;
    }
    this.fields[FIELD.kBitfield] &= ~(1 << BIT.kSessionRemoteSettingsIsUpToDate);
    for (const [setting, value] of settings) {
      if (isFurther(setting) && this.#wantedSettings.includes(setting)) this.furtherSettings.set(setting, value);
    }
    if (this.#has(BIT.kSessionHasRemoteSettingsListeners)) session.call(callbacks.onSettings);
  }
  #ping({ flags, data }) {
    const session = this.#session;
    const isAnswer = (flags & NGHTTP2_FLAG_ACK) !== 0;
    // One that nobody asked for comes from an end that is broken or means harm.
    if (isAnswer && !session.pings.answer(bufferOf(data))) session.call(callbacks.onError, ERROR.PROTO);
    if (!isAnswer && this.#has(BIT.kSessionHasPingListeners)) session.call(callbacks.onPing, bufferOf(data));
  }
};
