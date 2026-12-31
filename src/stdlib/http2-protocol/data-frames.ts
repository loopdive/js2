// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** DATA frames: their body goes to the owner as it comes in, before the frame is whole. */
import type { ByteQueue } from "../bytes/byte-queue.js";
import type { Connection } from "./connection.js";
import { CODE, ERROR, FLAG, type Frame } from "./protocol.js";
import { CLOSING, OPENED, RESERVED } from "./stream.js";
import type { Verdicts } from "./verdicts.js";

export class DataFrames {
  readonly #connection: Connection;
  readonly #verdicts: Verdicts;
  /** How much is left of the body and of the padding, which is -1 before its size is read. */
  #bodyLeft = 0;
  #paddingLeft = 0;
  /** Whether the stream takes the body. */
  #isBodyWanted = false;

  constructor(connection: Connection, verdicts: Verdicts) {
    this.#connection = connection;
    this.#verdicts = verdicts;
  }

  begin(frame: Frame) {
    const connection = this.#connection;
    const { streamId, flags, length } = frame;
    const reason = this.#refusal(streamId);
    const stream = connection.streams.get(streamId);
    if (reason !== undefined) {
      const isClosed = stream?.isReadEnded === true;
      connection.terminate(isClosed ? CODE.STREAM_CLOSED : CODE.PROTOCOL_ERROR, reason);
      return;
    }
    if (!connection.window.receive(length) || stream?.window.receive(length) === false)
      return connection.terminate(CODE.FLOW_CONTROL_ERROR);
    this.#isBodyWanted = stream !== undefined && stream.phase !== CLOSING;
    this.#paddingLeft = -1;
    this.#bodyLeft = length;
    if ((flags & FLAG.PADDED) === 0) this.#paddingLeft = 0;
    else if (length === 0) return connection.terminate(CODE.PROTOCOL_ERROR, "DATA: insufficient padding space");
    if (this.#isBodyWanted && length === 0 && (flags & FLAG.END_STREAM) === 0) connection.glitch();
  }

  #refusal(streamId: number): string | undefined {
    const connection = this.#connection;
    if (streamId === 0) return "DATA: stream_id == 0";
    if (connection.isIdle(streamId)) return "DATA: stream in idle";
    const stream = connection.streams.get(streamId);
    if (stream === undefined || stream.phase === CLOSING) return undefined;
    if (stream.isReadEnded) return "DATA: stream in half-closed(remote)";
    if (connection.isOwn(streamId) && stream.phase !== OPENED) return "DATA: stream not opened";
    return stream.phase === RESERVED ? "DATA: stream in reserved" : undefined;
  }

  /** Whether the frame is over; undefined where its next bytes are not there yet. */
  read(frame: Frame, queue: ByteQueue): boolean | undefined {
    const { streamId } = frame;
    if (this.#paddingLeft < 0) {
      if (queue.size === 0) return undefined;
      const padding = queue.take(1)[0]!;
      this.#bodyLeft -= 1 + padding;
      this.#paddingLeft = padding;
      if (this.#bodyLeft < 0) {
        this.#connection.terminate(CODE.PROTOCOL_ERROR, "DATA: invalid padding");
        return true;
      }
      this.#consume(streamId, 1);
    }
    if (this.#bodyLeft > 0) {
      if (queue.size === 0) return undefined;
      const bytes = queue.some(this.#bodyLeft);
      this.#bodyLeft -= bytes.length;
      this.#takeBody(streamId, bytes);
      return false;
    }
    if (this.#paddingLeft > 0) {
      if (queue.size === 0) return undefined;
      const { length } = queue.some(this.#paddingLeft);
      this.#paddingLeft -= length;
      this.#consume(streamId, length);
      return false;
    }
    if (this.#isBodyWanted) this.#end(frame);
    return true;
  }

  #consume(streamId: number, count: number) {
    this.#connection.consume(count);
    const stream = this.#connection.streams.get(streamId);
    if (stream !== undefined) this.#connection.consumeOf(stream, count);
  }

  #takeBody(streamId: number, bytes: Uint8Array) {
    const connection = this.#connection;
    const stream = connection.streams.get(streamId);
    if (stream === undefined) this.#isBodyWanted = false;
    if (!this.#isBodyWanted) return connection.consume(bytes.length);
    if (stream!.rules.data(bytes.length)) return connection.reader.data(streamId, bytes);
    connection.consume(bytes.length);
    this.#verdicts.refuseStream(streamId, ERROR.PROTO);
    connection.glitch();
    this.#isBodyWanted = false;
  }

  #end(frame: Frame) {
    const connection = this.#connection;
    const stream = connection.streams.get(frame.streamId);
    if (stream === undefined || stream.phase === CLOSING) return;
    const isLast = (frame.flags & FLAG.END_STREAM) !== 0;
    if (isLast && !stream.rules.end()) {
      this.#verdicts.refuseStream(stream.id, ERROR.HTTP_MESSAGING);
      connection.glitch();
      stream.isReadEnded = true;
      return;
    }
    this.#verdicts.tell(frame);
    if (isLast) connection.endReading(stream);
  }
}
