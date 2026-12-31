// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The frames of this end on their way out, in the order and with the refusals of nghttp2. */
import { ByteWriter } from "./bytes.js";
import type { Connection, Outgoing } from "./connection.js";
import type { HeaderWriter } from "./header-writer.js";
import { CODE, ERROR, FLAG, FRAME, FRAME_HEADER, SETTING, USUAL_FRAME, frameHeader } from "./protocol.js";
import {
  CLOSING,
  NO_BODY,
  INITIAL,
  OPENED,
  OPENING,
  READY,
  RESERVED,
  WAITS_FOR_DATA,
  WAITS_FOR_ROOM,
  type Stream,
} from "./stream.js";

/** A frame has at most so many bytes of padding, the one that says how many included. */
const MOST_PADDING = 256;

export class Sender {
  readonly #connection: Connection;
  readonly #writer: HeaderWriter;
  readonly #mostHeaderBytes: number;

  constructor(connection: Connection, writer: HeaderWriter, mostHeaderBytes: number) {
    this.#connection = connection;
    this.#writer = writer;
    this.#mostHeaderBytes = mostHeaderBytes;
  }

  /** Sends all that may go out now. */
  run(): void {
    const connection = this.#connection;
    while (!connection.hasEnded) {
      const next =
        connection.urgent.shift() ??
        connection.regular.shift() ??
        (connection.hasMostStreams() ? undefined : connection.opening.shift());
      if (next !== undefined) this.#send(next);
      else {
        const stream = connection.room > 0 ? connection.nextBody() : undefined;
        if (stream === undefined) return;
        this.#sendBody(stream);
      }
    }
  }

  #send(item: Outgoing): void {
    const connection = this.#connection;
    const { writer } = connection;
    const { type, streamId } = item;
    if (item.isRequest) this.#openRequest(item);
    const error = this.#refusal(item);
    if (error === 0) {
      if (item.headers === undefined) this.#frame(type, item.flags, streamId, item.payload!);
      else this.#headers(item);
      writer.frameSent(type);
      this.#afterSending(item);
      return;
    }
    const isSilent = type === FRAME.WINDOW_UPDATE || (type === FRAME.RST_STREAM && error === ERROR.STREAM_CLOSED);
    if (!isSilent) writer.frameNotSent(type, streamId, error);
    if (item.isRequest) connection.close(streamId, item.cancelCode ?? CODE.REFUSED_STREAM);
    else if (item.promisedId !== undefined) connection.close(item.promisedId, CODE.INTERNAL_ERROR);
  }

  #openRequest({ streamId, headers }: Outgoing): void {
    const stream = this.#connection.open(streamId, INITIAL);
    stream.rules.method = headers!.find(({ name }) => name === ":method")?.value ?? "";
  }

  /** Why the frame cannot go out any more; 0 where it can. */
  #refusal(item: Outgoing): number {
    const connection = this.#connection;
    const { type, streamId } = item;
    const stream = connection.streams.get(streamId);
    if ((type === FRAME.SETTINGS || type === FRAME.PING) && (item.flags & FLAG.ACK) !== 0) connection.answerCount--;
    switch (type) {
      case FRAME.GOAWAY:
        return 0;
      case FRAME.SETTINGS:
        return (item.flags & FLAG.ACK) !== 0 && connection.isClosing() ? ERROR.SESSION_CLOSING : 0;
      case FRAME.PING:
        return connection.isEnding ? ERROR.SESSION_CLOSING : 0;
      case FRAME.HEADERS:
        return this.#headersRefusal(item, stream) || this.#sizeRefusal(item);
      case FRAME.PUSH_PROMISE:
        return this.#promiseRefusal(stream) || this.#sizeRefusal(item);
    }
    if (connection.isClosing()) return ERROR.SESSION_CLOSING;
    if (type === FRAME.RST_STREAM) return stream === undefined && !item.isForUnknown ? ERROR.STREAM_CLOSED : 0;
    if (streamId === 0) return 0;
    if (stream === undefined) return ERROR.STREAM_CLOSED;
    if (stream.phase === CLOSING) return ERROR.STREAM_CLOSING;
    const isUnbegun = stream.phase === RESERVED && connection.isOwn(streamId);
    return type === FRAME.WINDOW_UPDATE && isUnbegun ? ERROR.INVALID_STREAM_STATE : 0;
  }

  #sizeRefusal({ headers }: Outgoing): number {
    let size = 17;
    for (const { name, value } of headers!) size += 12 + name.length + value.length;
    return size > this.#mostHeaderBytes ? ERROR.FRAME_SIZE_ERROR : 0;
  }

  /** Why nothing more can be sent on the stream. */
  #streamRefusal(stream: Stream | undefined): number {
    if (stream === undefined) return ERROR.STREAM_CLOSED;
    if (this.#connection.isClosing()) return ERROR.SESSION_CLOSING;
    if (stream.isWriteEnded) return ERROR.STREAM_SHUT_WR;
    return stream.phase === CLOSING ? ERROR.STREAM_CLOSING : 0;
  }

  #headersRefusal({ isRequest, cancelCode }: Outgoing, stream: Stream | undefined): number {
    const connection = this.#connection;
    if (isRequest) {
      if (cancelCode !== undefined) return ERROR.STREAM_CLOSING;
      return connection.hasGoaway || connection.isClosing() ? ERROR.START_STREAM_NOT_ALLOWED : 0;
    }
    const error = this.#streamRefusal(stream);
    if (error !== 0) return error;
    if (stream!.phase === RESERVED) {
      if (!connection.isServer) return ERROR.PROTO;
      return connection.hasGoaway ? ERROR.START_STREAM_NOT_ALLOWED : 0;
    }
    if (stream!.phase === OPENED || connection.isOwn(stream!.id) || connection.isServer) return 0;
    return ERROR.INVALID_STREAM_STATE;
  }

  #promiseRefusal(stream: Stream | undefined): number {
    const connection = this.#connection;
    const error = this.#streamRefusal(stream);
    if (error !== 0) return error;
    if (connection.remote[SETTING.ENABLE_PUSH] === 0) return ERROR.PUSH_DISABLED;
    return connection.hasGoaway ? ERROR.START_STREAM_NOT_ALLOWED : 0;
  }

  #frame(type: number, flags: number, streamId: number, payload: Uint8Array): void {
    const bytes = new Uint8Array(FRAME_HEADER + payload.length);
    bytes.set(frameHeader(payload.length, type, flags, streamId));
    bytes.set(payload, FRAME_HEADER);
    this.#connection.writer.send(bytes);
  }

  /** With all their continuations, which nothing may come between. */
  #headers({ type, flags, streamId, promisedId, headers }: Outgoing): void {
    let block = this.#writer.write(headers!);
    if (promisedId !== undefined) {
      const output = new ByteWriter();
      output.uint32(promisedId);
      output.bytes(block);
      block = output.take();
    }
    const isWhole = block.length <= USUAL_FRAME;
    const first = block.subarray(0, USUAL_FRAME);
    this.#padded(type, flags | (isWhole ? FLAG.END_HEADERS : 0), streamId, first);
    for (let at = USUAL_FRAME; at < block.length; at += USUAL_FRAME) {
      const isLast = at + USUAL_FRAME >= block.length;
      const part = block.subarray(at, at + USUAL_FRAME);
      this.#frame(FRAME.CONTINUATION, isLast ? FLAG.END_HEADERS : 0, streamId, part);
    }
  }

  #padded(type: number, flags: number, streamId: number, payload: Uint8Array) {
    const { length } = payload;
    const padding = this.#connection.writer.pad(length, Math.min(length + MOST_PADDING, USUAL_FRAME)) - length;
    if (padding === 0) return this.#frame(type, flags, streamId, payload);
    const bytes = new Uint8Array(length + padding);
    bytes[0] = padding - 1;
    bytes.set(payload, 1);
    this.#frame(type, flags | FLAG.PADDED, streamId, bytes);
  }

  #afterSending(item: Outgoing) {
    const connection = this.#connection;
    const stream = connection.streams.get(item.streamId);
    switch (item.type) {
      case FRAME.HEADERS:
        if (stream !== undefined) this.#afterHeaders(item, stream);
        return;
      case FRAME.PUSH_PROMISE:
        connection.lastSentId = item.promisedId!;
        return;
      case FRAME.RST_STREAM:
        return connection.close(item.streamId, item.code!);
      case FRAME.GOAWAY:
        connection.localLastId = item.lastStreamId!;
        connection.hasEnded ||= item.isFinal === true;
        connection.hasSentGoaway = true;
        return connection.closeAfter(item.lastStreamId!, false);
      case FRAME.WINDOW_UPDATE:
        if (item.streamId === 0) {
          connection.window.isUpdateQueued = false;
          connection.consume(0);
        } else if (stream !== undefined) {
          stream.window.isUpdateQueued = false;
          if (!stream.isReadEnded) connection.consumeOf(stream, 0);
        }
    }
  }

  #afterHeaders({ flags, isRequest, hasBody }: Outgoing, stream: Stream): void {
    const connection = this.#connection;
    if (isRequest) {
      connection.lastSentId = stream.id;
      stream.phase = OPENING;
    } else {
      if (stream.phase === RESERVED) {
        stream.isPromised = false;
        connection.ownCount++;
      }
      if (connection.isServer) stream.phase = OPENED;
    }
    if ((flags & FLAG.END_STREAM) !== 0) stream.isWriteEnded = true;
    connection.closeIfEnded(stream);
    if (hasBody && connection.streams.has(stream.id)) stream.body = READY;
  }

  #sendBody(stream: Stream) {
    const connection = this.#connection;
    const { writer } = connection;
    if (this.#streamRefusal(stream) !== 0) {
      stream.body = NO_BODY;
      return;
    }
    const mostInFrame = Math.min(USUAL_FRAME, connection.remote[SETTING.MAX_FRAME_SIZE]!);
    const room = Math.min(mostInFrame, stream.room, connection.room);
    if (room <= 0) {
      stream.body = WAITS_FOR_ROOM;
      return;
    }
    const part = writer.body(stream.id, room);
    if (part === null) {
      stream.body = NO_BODY;
      return connection.reset(stream.id, CODE.INTERNAL_ERROR);
    }
    if (part === undefined) {
      stream.body = WAITS_FOR_DATA;
      return;
    }
    const { size, isLast, hasTrailers } = part;
    const endsStream = isLast && !hasTrailers;
    // An empty frame that says nothing need not go out.
    if (size > 0 || !hasTrailers) {
      const padding = writer.pad(size, Math.min(size + MOST_PADDING, room)) - size;
      const flags = (endsStream ? FLAG.END_STREAM : 0) | (padding > 0 ? FLAG.PADDED : 0);
      writer.send(frameHeader(size + padding, FRAME.DATA, flags, stream.id));
      if (padding > 0) writer.send(new Uint8Array([padding - 1]));
      if (size > 0) writer.sendBody(stream.id, size);
      if (padding > 1) writer.send(new Uint8Array(padding - 1));
      stream.room -= size + padding;
      connection.room -= size + padding;
      writer.frameSent(FRAME.DATA);
    }
    if (!isLast) return;
    stream.body = NO_BODY;
    if (!endsStream) return;
    stream.isWriteEnded = true;
    connection.closeIfEnded(stream);
  }
}
