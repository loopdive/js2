// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One end of a connection that speaks HTTP/2 (RFC 9113), in the place of nghttp2: what its owner can ask of it. */
import { Allowance } from "./allowance.js";
import { ByteWriter } from "./bytes.js";
import { Connection, type Reader, type Settings, type Writer } from "./connection.js";
import { HeaderReader } from "./header-reader.js";
import { HeaderWriter, type OutgoingHeader } from "./header-writer.js";
import { ERROR, FLAG, FRAME, LAST_STREAM, PREFACE, SETTING, USUAL_FRAME } from "./protocol.js";
import { Receiver } from "./receiver.js";
import { Sender } from "./sender.js";
import { NO_BODY, READY, RESERVED, WAITS_FOR_DATA, type Stream } from "./stream.js";

export interface SessionOptions {
  readonly isServer: boolean;
  /** The table of headers of this end takes so many bytes at most. */
  readonly largestTable?: number;
  readonly mostPromised?: number;
  readonly mostHeaderBytes?: number;
  /** How many streams the other end takes until it says so itself. */
  readonly mostStreams?: number;
  readonly mostSettings?: number;
  readonly allowsEdgeSpace?: boolean;
  /** How many streams the other end may reset at once, and how many more each second. */
  readonly resets?: readonly [number, number];
}

/** How far a stream is, as nghttp2 numbers it. */
const STATE = { IDLE: 1, OPEN: 2, RESERVED_LOCAL: 3, RESERVED_REMOTE: 4, HALF_CLOSED_LOCAL: 5, HALF_CLOSED_REMOTE: 6 };
function stateOf({ isPromised, isReadEnded, isWriteEnded }: Stream): number {
  if (isPromised) return isReadEnded ? STATE.RESERVED_LOCAL : STATE.RESERVED_REMOTE;
  if (isReadEnded) return STATE.HALF_CLOSED_REMOTE;
  return isWriteEnded ? STATE.HALF_CLOSED_LOCAL : STATE.OPEN;
}

/** The payload of a SETTINGS frame. */
export function packSettings(settings: readonly (readonly [number, number])[]): Uint8Array {
  const output = new ByteWriter();
  for (const [setting, value] of settings) {
    output.uint16(setting);
    output.uint32(value);
  }
  return output.take();
}

export class Http2Session {
  readonly #connection: Connection;
  readonly #receiver: Receiver;
  readonly #sender: Sender;
  readonly #reader = new HeaderReader();
  readonly #writer: HeaderWriter;

  constructor(reader: Reader, writer: Writer, options: SessionOptions) {
    const { isServer, largestTable, mostPromised = 200, mostHeaderBytes = 65536, mostStreams = 100 } = options;
    const { mostSettings = 32, allowsEdgeSpace = false, resets = [1000, 33] } = options;
    const connection = new Connection(isServer, reader, writer, allowsEdgeSpace);
    connection.remote[SETTING.MAX_CONCURRENT_STREAMS] = mostStreams;
    this.#connection = connection;
    this.#writer = new HeaderWriter(largestTable);
    this.#sender = new Sender(connection, this.#writer, mostHeaderBytes);
    const limits = { mostSettings, mostPromised, resets: new Allowance(...resets) };
    this.#receiver = new Receiver(connection, this.#reader, this.#writer, limits);
  }

  /** 0, or the number of an error after which the connection is of no use. */
  receive(bytes: Uint8Array): number {
    return this.#receiver.receive(bytes);
  }

  /** Gives the owner all that can be sent now. */
  send(): void {
    const connection = this.#connection;
    if (!this.#hasBegun && !connection.isServer) {
      const preface = new ByteWriter();
      preface.text(PREFACE);
      connection.writer.send(preface.take());
    }
    this.#hasBegun = true;
    this.#sender.run();
  }
  #hasBegun = false;

  wantsRead(): boolean {
    return this.#connection.wantsRead();
  }
  wantsWrite(): boolean {
    return this.#connection.wantsWrite();
  }

  /** The number of the new stream, or of an error. */
  request(headers: readonly OutgoingHeader[], hasBody: boolean): number {
    const streamId = this.#newStreamId();
    if (streamId < 0) return streamId;
    const flags = hasBody ? 0 : FLAG.END_STREAM;
    this.#connection.opening.push({ type: FRAME.HEADERS, flags, streamId, headers, hasBody, isRequest: true });
    return streamId;
  }
  #newStreamId(): number {
    const connection = this.#connection;
    const streamId = connection.nextStreamId;
    if (streamId > LAST_STREAM) return ERROR.STREAM_ID_NOT_AVAILABLE;
    connection.nextStreamId += 2;
    return streamId;
  }
  promise(streamId: number, headers: readonly OutgoingHeader[]): number {
    const connection = this.#connection;
    if (!connection.isServer) return ERROR.PROTO;
    if (connection.isOwn(streamId)) return ERROR.INVALID_ARGUMENT;
    const promisedId = this.#newStreamId();
    if (promisedId < 0) return promisedId;
    if (!connection.streams.has(streamId)) return ERROR.STREAM_CLOSED;
    connection.open(promisedId, RESERVED);
    connection.regular.push({ type: FRAME.PUSH_PROMISE, flags: 0, streamId, headers, promisedId });
    return promisedId;
  }
  /** Headers on a stream that is there: an answer with or without a body, a part of one, or trailers. */
  headers(streamId: number, headers: readonly OutgoingHeader[], endsStream: boolean, hasBody: boolean): number {
    const { streams, opening, regular } = this.#connection;
    const queue = streams.get(streamId)?.phase === RESERVED ? opening : regular;
    const flags = endsStream ? FLAG.END_STREAM : 0;
    queue.push({ type: FRAME.HEADERS, flags, streamId, headers, hasBody });
    return 0;
  }
  /** Sends what the owner has for a stream whose headers are out, or its end. */
  startBody(streamId: number): number {
    const stream = this.#connection.streams.get(streamId);
    if (stream === undefined) return ERROR.STREAM_CLOSED;
    if (stream.body !== NO_BODY) return ERROR.DATA_EXIST;
    stream.body = READY;
    return 0;
  }
  /** The owner has something for a body that waited. */
  resume(streamId: number): void {
    const stream = this.#connection.streams.get(streamId);
    if (stream?.body === WAITS_FOR_DATA) stream.body = READY;
  }
  reset(streamId: number, code: number): void {
    this.#connection.reset(streamId, code, false);
  }

  ping(payload: Uint8Array): void {
    this.#connection.urgent.push({ type: FRAME.PING, flags: 0, streamId: 0, payload });
  }
  settings(settings: readonly (readonly [number, number])[]): void {
    const connection = this.#connection;
    connection.urgent.push({ type: FRAME.SETTINGS, flags: 0, streamId: 0, payload: packSettings(settings) });
    connection.unconfirmed.push(settings.map(([setting, value]) => [setting, value]));
    for (const [setting, value] of settings) connection.asked[setting] = value;
  }
  /** Whether a frame waits for it now. */
  goaway(lastStreamId: number, code: number, data?: Uint8Array): boolean {
    const connection = this.#connection;
    return !connection.isEnding && connection.goaway(lastStreamId, code, data);
  }
  terminate(code: number): void {
    this.#connection.terminate(code);
  }
  alternative(streamId: number, origin: string, value: string): void {
    const output = new ByteWriter();
    output.uint16(origin.length);
    output.text(origin);
    output.text(value);
    this.#connection.regular.push({ type: FRAME.ALTSVC, flags: 0, streamId, payload: output.take() });
  }
  /** False where they do not fit in one frame. */
  origins(origins: readonly string[]): boolean {
    const output = new ByteWriter();
    for (const origin of origins) {
      output.uint16(origin.length);
      output.text(origin);
    }
    if (output.size > USUAL_FRAME) return false;
    this.#connection.regular.push({ type: FRAME.ORIGIN, flags: 0, streamId: 0, payload: output.take() });
    return true;
  }

  /** The program has read so many bytes, of the whole connection or of one stream. */
  consume(count: number): void {
    this.#connection.consume(count);
  }
  consumeOf(streamId: number, count: number): void {
    const stream = this.#connection.streams.get(streamId);
    if (stream !== undefined) this.#connection.consumeOf(stream, count);
  }
  resizeWindow(size: number): number {
    if (size < 0) return ERROR.INVALID_ARGUMENT;
    this.#connection.resizeWindow(size);
    return 0;
  }

  setNextStreamId(streamId: number): boolean {
    const connection = this.#connection;
    if (streamId <= 0 || streamId < connection.nextStreamId || !connection.isOwn(streamId)) return false;
    connection.nextStreamId = streamId;
    return true;
  }
  get nextStreamId(): number {
    return this.#connection.nextStreamId;
  }
  get lastProcessedId(): number {
    return this.#connection.lastProcessedId;
  }

  get localSettings(): Settings {
    return this.#connection.local;
  }
  get remoteSettings(): Settings {
    return this.#connection.remote;
  }

  /** The numbers that Node's `session.state` tells, in its order. */
  state(): number[] {
    const { window, room, nextStreamId, lastProcessedId, urgent, regular, opening } = this.#connection;
    return [
      window.size,
      Math.max(window.received, 0),
      nextStreamId,
      window.left,
      lastProcessedId,
      room,
      urgent.length + regular.length + opening.length,
      this.#writer.tableSize,
      this.#reader.tableSize,
    ];
  }
  /** The numbers that Node's `stream.state` tells, in its order. */
  streamState(streamId: number): number[] {
    const stream = this.#connection.streams.get(streamId);
    if (stream === undefined) return [STATE.IDLE, 0, 0, 0, 0, 0];
    const { isReadEnded, isWriteEnded, window } = stream;
    return [stateOf(stream), 16, 0, Number(isWriteEnded), Number(isReadEnded), window.left];
  }
}
