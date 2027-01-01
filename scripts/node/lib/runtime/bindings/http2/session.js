// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * One end of a connection (`Http2Session` of `src/node_http2.cc`): it stands between the socket, the protocol, which
 * is js2's own in the place of nghttp2, and Node's file.
 */
const { library } = requireBuiltin;
const { currentFrame, fromLoop, call } = library.internalBinding("callback_scope");
const { HandleWrap } = library.internalBinding("handle_wrap");
const { constants } = library.internalBinding("http2/constants");
const { callbacks } = library.internalBinding("http2/callbacks");
const { Incoming } = library.internalBinding("http2/incoming");
const { Outgoing } = library.internalBinding("http2/outgoing");
const { Questions } = library.internalBinding("http2/questions");
const settings = library.internalBinding("http2/settings");
const { Http2Stream, headersOf, STREAM_SIZE } = library.internalBinding("http2/stream");
const { Http2Session: Protocol } = library.internalBinding("http2-protocol/session");
const { SETTING } = library.internalBinding("http2-protocol/protocol");
const { completeForSystem } = library.internalBinding("timers");

/** What Node counts against `maxSessionMemory` for the session itself. */
const SESSION_SIZE = 1000;
const USUAL_MEGABYTES = 10;
const USUAL_HEADERS = 128;
const USUAL_QUESTIONS = 10;
/** `MAX_MAX_HEADER_LIST_SIZE` */
const MOST_HEADER_BYTES = 16777215;

const sessionState = new Float64Array(9);

class Http2Session extends HandleWrap {
  #frame = currentFrame();
  protocol;
  #incoming;
  outgoing;
  socket;
  streams = new Map();
  pings;
  confirmations;
  #furtherSettings = new Map();

  mostHeaders;
  #mostMemory;
  memory = SESSION_SIZE;
  /** Of that, what the program has not read; if it is too much, nothing more is taken from the socket. */
  #unread = 0;
  #isReadingStopped = false;
  isReceiving = false;

  /** Whether the program has ended it, and whether nothing goes out any more. */
  isEnding = false;
  isDestroyed = false;
  #isGraceful = false;
  /** An end that came while something was received waits until all of that is read. */
  #finishLater;

  constructor(type) {
    super();
    const isServer = type === constants.NGHTTP2_SESSION_SERVER;
    const { resets, resetsPerSecond, allowsEdgeSpace, ...options } = settings.takeOptions();
    this.mostHeaders = Math.max(options.mostHeaders ?? USUAL_HEADERS, isServer ? 4 : 1);
    this.#mostMemory = (options.megabytes ?? USUAL_MEGABYTES) * 1e6;
    this.pings = new Questions(options.mostPings ?? USUAL_QUESTIONS);
    this.confirmations = new Questions(options.mostUnconfirmed ?? USUAL_QUESTIONS);
    this.#incoming = new Incoming(this, settings.wantedSettings());
    this.outgoing = new Outgoing(this, options.padding ?? constants.PADDING_STRATEGY_NONE);
    this.protocol = new Protocol(this.#incoming, this.outgoing, {
      ...options,
      isServer,
      allowsEdgeSpace: allowsEdgeSpace === 1,
      resets: resets === undefined || resetsPerSecond === undefined ? undefined : [resets, resetsPerSecond],
    });
    /** Node's file sets listeners and limits here. */
    this.fields = this.#incoming.fields;
  }
  call(callback, ...args) {
    return call(this.#frame, callback, this, ...args);
  }

  // The socket.

  consume(socket) {
    this.socket = socket;
    socket.consume(this);
  }
  isSocketGone() {
    return this.socket === undefined || this.socket.isGone();
  }
  /** Bytes that came before this session had the socket. */
  receive(buffer) {
    if (buffer.byteLength > 0) this.#read(new Uint8Array(buffer));
  }
  onRead(count, bytes) {
    fromLoop(() => {
      if (count < 0) this.call(() => this.socket.tell(count));
      else this.#read(bytes);
    });
  }
  #read(bytes) {
    this.outgoing.inScope(() => {
      if (this.#incoming.isAborted || this.isSocketGone()) return;
      this.memory += bytes.length;
      this.#incoming.errorName = null;
      this.isReceiving = true;
      let error;
      try {
        error = this.protocol.receive(bytes);
      } finally {
        this.isReceiving = false;
        this.memory -= bytes.length;
      }
      this.#finishLater?.();
      if (!this.#incoming.isAborted) {
        if (error === 0) this.outgoing.flush();
        else this.call(callbacks.onError, error, this.#incoming.errorName);
      }
      this.stopReadingIfNeeded();
    });
  }
  /** Whether the program closes the session, and only what is left has to go out first. */
  #isFlushing() {
    if (!this.#isGraceful || this.protocol.wantsRead()) return false;
    return this.protocol.wantsWrite() || this.outgoing.isWriting;
  }
  stopReadingIfNeeded() {
    if (this.#isReadingStopped || this.isEnding) return;
    if (!this.#isFlushing() && this.#unread < this.#mostMemory) return;
    this.#isReadingStopped = true;
    this.socket.readStop();
  }
  startReading() {
    if (!this.#isReadingStopped || this.isEnding || this.outgoing.isWriting) return;
    if (this.#isFlushing() || this.#unread >= this.#mostMemory) return;
    this.#isReadingStopped = false;
    this.socket.readStart();
  }

  // The streams.

  hasMemory(size) {
    return this.memory + size <= this.#mostMemory;
  }
  canAddStream() {
    const most = this.protocol.localSettings[SETTING.MAX_CONCURRENT_STREAMS];
    return this.streams.size < most && this.hasMemory(STREAM_SIZE);
  }
  mostHeaderBytes() {
    return Math.min(this.protocol.localSettings[SETTING.MAX_HEADER_LIST_SIZE], MOST_HEADER_BYTES);
  }
  addStream(stream) {
    this.streams.set(stream.id(), stream);
    this.memory += STREAM_SIZE;
  }
  holdUnread(size) {
    this.#unread += size;
    this.memory += size;
  }
  releaseUnread(size) {
    this.holdUnread(-size);
    this.startReading();
  }
  /** Whether the protocol has ended the connection by itself, so that these will never end. */
  hasLostStreams() {
    if (this.hasPendingData()) return false;
    return [...this.streams.values()].some(({ isClosed, isDestroyed }) => !isClosed && !isDestroyed);
  }
  /** The new stream, or an error. */
  request(headers, options) {
    return this.outgoing.inScope(() => {
      const hasBody = !(options & constants.STREAM_OPTION_EMPTY_PAYLOAD);
      const id = this.protocol.request(headersOf(headers), hasBody);
      return id > 0 ? new Http2Stream(this, id, constants.NGHTTP2_HCAT_HEADERS, options) : id;
    });
  }

  // Its end.

  hasPendingData() {
    return this.protocol.wantsWrite() || this.protocol.wantsRead();
  }
  setGracefulClose() {
    this.#isGraceful = true;
  }
  tellIfGraceful() {
    if (this.#isGraceful && !this.outgoing.hasEndedItself && !this.hasPendingData())
      this.call(this.ongracefulclosecomplete);
  }
  destroy(code, isSocketClosed) {
    if (this.isEnding) return;
    this.isEnding = true;
    // The protocol cannot say goodbye while it reads.
    if (this.isReceiving) this.#finishLater = () => this.#end(code, isSocketClosed);
    else this.#end(code, isSocketClosed);
  }
  #end(code, isSocketClosed) {
    this.#finishLater = undefined;
    this.socket.readStop();
    if (isSocketClosed) this.socket.unconsume(this);
    else {
      this.protocol.terminate(code);
      this.outgoing.flush();
    }
    this.isDestroyed = true;
    if (!this.outgoing.isWriting) this.finish();
    for (const cancel of this.pings.cancel()) completeForSystem(cancel);
  }
  /** Nothing goes out any more. */
  finish() {
    if (this.ondone) this.call(this.ondone);
    // The other end may still end the connection.
    this.socket.readStart();
  }

  // Frames without a stream.

  goaway(code, lastStreamId, data) {
    if (this.isDestroyed) return;
    this.outgoing.inScope(() => {
      const last = lastStreamId > 0 ? lastStreamId : this.protocol.lastProcessedId;
      const bytes = data && new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (this.protocol.goaway(last, code, bytes)) this.outgoing.goawayCount++;
    });
  }
  ping(payload, callback) {
    const bytes = new Uint8Array(8);
    if (payload) bytes.set(new Uint8Array(payload.buffer, payload.byteOffset, bytes.length));
    else new Float64Array(bytes.buffer)[0] = requireBuiltin("internal/perf/utils").now();
    return this.pings.ask(callback, () => this.outgoing.inScope(() => this.protocol.ping(bytes)));
  }
  settings(callback) {
    const wanted = settings.takeSettings();
    return this.confirmations.ask(callback, () => {
      for (const [setting, value] of wanted) if (settings.isFurther(setting)) this.#furtherSettings.set(setting, value);
      this.outgoing.inScope(() => this.protocol.settings(wanted));
    });
  }
  altsvc(streamId, origin, value) {
    this.outgoing.inScope(() => this.protocol.alternative(streamId, origin, value));
  }
  /** Each of `origins` ends with a zero. */
  origin(origins) {
    this.outgoing.inScope(() => this.protocol.origins(origins.split("\0").slice(0, -1)));
  }

  // What the program asks.

  setNextStreamID(streamId) {
    return this.protocol.setNextStreamId(streamId);
  }
  setLocalWindowSize(size) {
    return this.protocol.resizeWindow(size);
  }
  updateChunksSent() {
    return (this.chunksSentSinceLastWrite = this.outgoing.partCount);
  }
  refreshState() {
    sessionState.set(this.protocol.state());
  }
  localSettings() {
    settings.showSettings(this.protocol.localSettings, this.#furtherSettings);
  }
  remoteSettings() {
    settings.showSettings(this.protocol.remoteSettings, this.#incoming.furtherSettings);
  }
}

module.exports = { Http2Session, sessionState };
