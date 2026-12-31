// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What both directions of a connection know: its streams, what each end allows, and what waits to be sent. */
import { Allowance } from "./allowance.js";
import { ByteWriter } from "./bytes.js";
import type { OutgoingHeader } from "./header-writer.js";
import { MessageRules } from "./message-rules.js";
import { CODE, FLAG, FRAME, SETTING, LAST_STREAM, USUAL_FRAME, type Frame } from "./protocol.js";
import { ReceiveWindow } from "./receive-window.js";
import { CLOSING, NO_BODY, READY, RESERVED, Stream } from "./stream.js";

/** What a program wants to send of a stream now: so many bytes, or after the last ones trailers or nothing. */
export interface BodyPart {
  readonly size: number;
  readonly isLast: boolean;
  readonly hasTrailers: boolean;
}

/** Who hears what comes. Where a function answers whether to go on, false ends all of it. */
export interface Reader {
  /** Whether nobody reads any more. */
  isGone(): boolean;
  /** Headers begin; false refuses the stream, null ends all. */
  beginHeaders(streamId: number, kind: number): boolean | null;
  /** False refuses the stream. */
  header(streamId: number, name: string, value: string, isSensitive: boolean): boolean;
  data(streamId: number, bytes: Uint8Array): void;
  frame(frame: Frame): boolean;
  invalidFrame(error: number): boolean;
  streamClosed(streamId: number, code: number): void;
  /** The other end does not speak this protocol. */
  settingsMissing(): void;
}

/** Who sends what goes out, and has the bodies. */
export interface Writer {
  send(bytes: Uint8Array): void;
  /** The next of a body, at most `room` bytes; undefined while there is nothing, null where the stream is gone. */
  body(streamId: number, room: number): BodyPart | undefined | null;
  /** Sends so many bytes of what `body` has offered. */
  sendBody(streamId: number, size: number): void;
  /** How long a frame shall be with its padding, `length` or more but not more than `most`. */
  pad(length: number, most: number): number;
  frameSent(type: number): void;
  frameNotSent(type: number, streamId: number, error: number): void;
}

export interface Settings {
  /** By their number in {@link SETTING}. */
  [setting: number]: number;
}

const NO_LIMIT = 0xffffffff;
const usualSettings = (): Settings => ({
  [SETTING.HEADER_TABLE_SIZE]: 4096,
  [SETTING.ENABLE_PUSH]: 1,
  [SETTING.MAX_CONCURRENT_STREAMS]: NO_LIMIT,
  [SETTING.INITIAL_WINDOW_SIZE]: 65535,
  [SETTING.MAX_FRAME_SIZE]: USUAL_FRAME,
  [SETTING.MAX_HEADER_LIST_SIZE]: NO_LIMIT,
  [SETTING.ENABLE_CONNECT_PROTOCOL]: 0,
});

/** A frame that waits to be sent. */
export interface Outgoing {
  readonly type: number;
  readonly flags: number;
  readonly streamId: number;
  /** What is in it, unless it carries headers. */
  readonly payload?: Uint8Array;
  readonly headers?: readonly OutgoingHeader[];
  readonly promisedId?: number;
  /** Whether a body follows the headers. */
  readonly hasBody?: boolean;
  /** Whether it begins a request; one that is reset before it goes out has the reason here. */
  readonly isRequest?: boolean;
  cancelCode?: number;
  readonly code?: number;
  /** Of a reset: whether it goes out also where the stream is no longer known. */
  readonly isForUnknown?: boolean;
  readonly lastStreamId?: number;
  /** Whether nothing follows it. */
  readonly isFinal?: boolean;
}

export const payloadOf = (...numbers: number[]): Uint8Array => {
  const output = new ByteWriter();
  for (const number of numbers) output.uint32(number);
  return output.take();
};

/** Small breaches of the rules that nghttp2 forgives. */
const GLITCHES = 10000;
const GLITCHES_PER_SECOND = 330;

export class Connection {
  readonly isServer: boolean;
  readonly reader: Reader;
  readonly writer: Writer;
  readonly allowsEdgeSpace: boolean;
  readonly streams = new Map<number, Stream>();
  readonly local = usualSettings();
  readonly remote = usualSettings();
  /** What this end has asked for and the other has not confirmed, the oldest first. */
  readonly unconfirmed: [number, number][][] = [];
  /** Its own limits as it last asked for them. */
  readonly asked = usualSettings();
  readonly window = new ReceiveWindow(65535);
  room = 65535;

  nextStreamId: number;
  lastSentId = 0;
  lastReceivedId = 0;
  lastProcessedId = 0;
  /** The last stream of the other end that this one said it would serve. */
  localLastId = LAST_STREAM;
  remoteLastId = LAST_STREAM;
  /** How many streams each end has begun, and how many are promised to this one. */
  ownCount = 0;
  peerCount = 0;
  promisedCount = 0;

  /** GOAWAY: whether this end has asked to send one, sent one, sends nothing after it, did so, or got one. */
  hasAskedGoaway = false;
  hasSentGoaway = false;
  isEnding = false;
  hasEnded = false;
  hasGoaway = false;

  readonly urgent: Outgoing[] = [];
  readonly regular: Outgoing[] = [];
  /** Headers that begin a stream; they wait while the other end has as many as it allows. */
  readonly opening: Outgoing[] = [];
  /** How many answers to frames of the other end wait. */
  answerCount = 0;
  readonly #glitches = new Allowance(GLITCHES, GLITCHES_PER_SECOND);

  constructor(isServer: boolean, reader: Reader, writer: Writer, allowsEdgeSpace: boolean) {
    this.isServer = isServer;
    this.reader = reader;
    this.writer = writer;
    this.allowsEdgeSpace = allowsEdgeSpace;
    this.nextStreamId = isServer ? 2 : 1;
  }

  /** Whether this end begins the streams with such a number. */
  isOwn(streamId: number): boolean {
    return streamId !== 0 && (streamId % 2 === 0) === this.isServer;
  }

  isNewFromPeer(streamId: number): boolean {
    return streamId !== 0 && !this.isOwn(streamId) && this.lastReceivedId < streamId;
  }

  /** Whether nobody has begun the stream yet. */
  isIdle(streamId: number): boolean {
    return this.isOwn(streamId) ? this.lastSentId < streamId : this.isNewFromPeer(streamId);
  }

  wantsRead(): boolean {
    if (this.hasEnded) return false;
    return this.ownCount + this.peerCount > 0 || !(this.hasSentGoaway || this.hasGoaway);
  }

  wantsWrite(): boolean {
    if (this.hasEnded) return false;
    if (this.urgent.length > 0 || this.regular.length > 0) return true;
    return (this.opening.length > 0 && !this.hasMostStreams()) || (this.room > 0 && this.nextBody() !== undefined);
  }

  isClosing(): boolean {
    return this.isEnding || (!this.wantsRead() && !this.wantsWrite());
  }

  /** Whether the other end takes no further stream now. */
  hasMostStreams(): boolean {
    return this.remote[SETTING.MAX_CONCURRENT_STREAMS]! <= this.ownCount;
  }

  /** The stream that writes next: the oldest whose data can go out. */
  nextBody(): Stream | undefined {
    for (const stream of this.streams.values()) if (stream.body === READY) return stream;
    return undefined;
  }

  open(id: number, phase: number): Stream {
    const stream = new Stream(
      id,
      phase,
      this.local[SETTING.INITIAL_WINDOW_SIZE]!,
      this.remote[SETTING.INITIAL_WINDOW_SIZE]!,
      new MessageRules(this.allowsEdgeSpace),
    );
    this.streams.set(id, stream);
    if (phase === RESERVED) {
      if (this.isOwn(id)) stream.isReadEnded = true;
      else {
        stream.isWriteEnded = true;
        this.promisedCount++;
      }
    } else if (this.isOwn(id)) this.ownCount++;
    else this.peerCount++;
    return stream;
  }

  close(id: number, code: number): void {
    const stream = this.streams.get(id);
    if (stream === undefined) return;
    this.reader.streamClosed(id, code);
    stream.body = NO_BODY;
    if (!this.streams.delete(id)) return;
    if (this.isOwn(id)) {
      if (!stream.isPromised) this.ownCount--;
    } else if (stream.isPromised) this.promisedCount--;
    else this.peerCount--;
  }

  closeIfEnded(stream: Stream): void {
    if (stream.isReadEnded && stream.isWriteEnded) this.close(stream.id, CODE.NO_ERROR);
  }

  /** The other end has said its last word on the stream. */
  endReading(stream: Stream): void {
    stream.isReadEnded = true;
    this.closeIfEnded(stream);
  }

  /** After a GOAWAY nobody serves the later streams of the end that is not `isOwn`, or of this one. */
  closeAfter(lastId: number, isOwn: boolean): void {
    for (const id of [...this.streams.keys()])
      if (id > lastId && this.isOwn(id) === isOwn) this.close(id, CODE.REFUSED_STREAM);
  }

  /** Ends a stream; `isForUnknown` also one that this end does not know any more. */
  reset(streamId: number, code: number, isForUnknown = true): void {
    const stream = this.streams.get(streamId);
    if (stream?.phase === CLOSING) return;
    if (this.isOwn(streamId) ? streamId >= this.nextStreamId : this.lastReceivedId < streamId) return;
    const request = this.isServer ? undefined : this.opening.find((waiting) => waiting.streamId === streamId);
    if (request !== undefined) {
      request.cancelCode ??= code;
      return;
    }
    if (stream === undefined && !isForUnknown) return;
    if (stream !== undefined) stream.phase = CLOSING;
    const payload = payloadOf(code);
    this.regular.push({ type: FRAME.RST_STREAM, flags: 0, streamId, payload, code, isForUnknown });
  }

  /** False where the number is none that this end can name. */
  goaway(lastStreamId: number, code: number, data?: Uint8Array, isFinal = false): boolean {
    if (this.isOwn(lastStreamId) || (data !== undefined && data.length + 8 > USUAL_FRAME)) return false;
    const last = Math.min(lastStreamId, this.localLastId);
    const output = new ByteWriter();
    output.uint32(last);
    output.uint32(code);
    if (data !== undefined) output.bytes(data);
    const payload = output.take();
    this.regular.push({ type: FRAME.GOAWAY, flags: 0, streamId: 0, payload, lastStreamId: last, isFinal });
    this.hasAskedGoaway = true;
    return true;
  }

  /** Sends what waits, says why, and reads nothing more. */
  terminate(code: number, reason = ""): void {
    if (this.isEnding) return;
    const text = new ByteWriter();
    text.text(reason);
    this.goaway(this.lastProcessedId, code, text.take(), true);
    this.isEnding = true;
  }

  glitch(): void {
    if (!this.isEnding && !this.#glitches.take()) this.terminate(CODE.ENHANCE_YOUR_CALM);
  }

  /** Lets the other end send `count` bytes more, on a stream or, with 0, on the connection. */
  #allowMore(streamId: number, window: ReceiveWindow, count: number): void {
    if (count === 0) return;
    window.isUpdateQueued = true;
    this.regular.push({ type: FRAME.WINDOW_UPDATE, flags: 0, streamId, payload: payloadOf(count) });
  }

  consume(count: number): void {
    this.#allowMore(0, this.window, this.window.consume(count));
  }

  consumeOf(stream: Stream, count: number): void {
    this.#allowMore(stream.id, stream.window, stream.window.consume(count));
  }

  resizeWindow(size: number): void {
    this.#allowMore(0, this.window, this.window.resize(size));
  }

  answer(type: number, payload: Uint8Array): void {
    this.urgent.push({ type, flags: FLAG.ACK, streamId: 0, payload });
    this.answerCount++;
  }
}
