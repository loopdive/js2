// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The small frames that steer a stream or the connection. */
import type { Allowance } from "./allowance.js";
import { textOf, uint32At } from "./bytes.js";
import type { Connection } from "./connection.js";
import { CODE, ERROR, FLAG, FRAME, LARGEST_WINDOW, LAST_STREAM, MOST_ANSWERS, type Frame } from "./protocol.js";
import { CLOSING, RESERVED } from "./stream.js";
import { Failure, type Verdicts } from "./verdicts.js";

export class ControlFrames {
  readonly #connection: Connection;
  readonly #verdicts: Verdicts;
  /** How many streams the other end may reset. */
  readonly #resets: Allowance;

  constructor(connection: Connection, verdicts: Verdicts, resets: Allowance) {
    this.#connection = connection;
    this.#verdicts = verdicts;
    this.#resets = resets;
  }

  priority(frame: Frame, payload: Uint8Array) {
    this.#connection.glitch();
    if (frame.streamId === 0) return this.#verdicts.refuseFrame(ERROR.PROTO, "PRIORITY: stream_id == 0");
    if ((uint32At(payload, 0) & LAST_STREAM) === frame.streamId)
      return this.#connection.terminate(CODE.PROTOCOL_ERROR, "depend on itself");
    this.#verdicts.tell(Object.assign(frame, priorityOf(payload)));
  }

  reset(frame: Frame, code: number) {
    const connection = this.#connection;
    const { streamId } = frame;
    if (streamId === 0) return this.#verdicts.refuseFrame(ERROR.PROTO, "RST_STREAM: stream_id == 0");
    if (connection.isIdle(streamId)) return this.#verdicts.refuseFrame(ERROR.PROTO, "RST_STREAM: stream in idle");
    const stream = connection.streams.get(streamId);
    if (stream !== undefined) stream.isReadEnded = true;
    this.#verdicts.tell(frame);
    connection.close(streamId, code);
    if (!connection.isServer || connection.hasAskedGoaway || this.#resets.take()) return;
    connection.goaway(connection.lastReceivedId, CODE.INTERNAL_ERROR);
  }

  /** The other end takes more, of a stream or of all together. */
  windowUpdate(frame: Frame, more: number) {
    const connection = this.#connection;
    const { streamId } = frame;
    if (streamId === 0) {
      if (more === 0) return this.#verdicts.refuseFrame(ERROR.PROTO, "WINDOW_UPDATE: window_size_increment == 0");
      if (connection.room + more > LARGEST_WINDOW) return this.#verdicts.refuseFrame(ERROR.FLOW_CONTROL);
      connection.room += more;
      return this.#verdicts.tell(frame);
    }
    if (connection.isIdle(streamId)) return this.#verdicts.refuseFrame(ERROR.PROTO, "WINDOW_UPDATE to idle stream");
    const stream = connection.streams.get(streamId);
    if (stream === undefined) return;
    if (stream.phase === RESERVED && !connection.isOwn(streamId))
      return this.#verdicts.refuseFrame(ERROR.PROTO, "WINDOW_UPADATE to reserved stream");
    if (more === 0) return this.#verdicts.refuseFrame(ERROR.PROTO, "WINDOW_UPDATE: window_size_increment == 0");
    if (stream.room + more > LARGEST_WINDOW)
      return this.#verdicts.refuseFrame(ERROR.FLOW_CONTROL, "WINDOW_UPDATE: window size overflow");
    stream.giveRoom(more);
    this.#verdicts.tell(frame);
  }

  ping(frame: Frame, payload: Uint8Array) {
    const connection = this.#connection;
    if ((frame.flags & FLAG.ACK) === 0 && !connection.isClosing()) {
      if (connection.answerCount >= MOST_ANSWERS) throw new Failure(ERROR.FLOODED);
      connection.answer(FRAME.PING, payload.slice());
    }
    this.#verdicts.tell(Object.assign(frame, { data: payload }));
  }

  goaway(frame: Frame, payload: Uint8Array) {
    const connection = this.#connection;
    const lastStreamId = uint32At(payload, 0) & LAST_STREAM;
    if ((lastStreamId > 0 && !connection.isOwn(lastStreamId)) || connection.remoteLastId < lastStreamId)
      return this.#verdicts.refuseFrame(ERROR.PROTO, "GOAWAY: invalid last_stream_id");
    connection.hasGoaway = true;
    connection.remoteLastId = lastStreamId;
    this.#verdicts.tell(Object.assign(frame, { lastStreamId, code: uint32At(payload, 4), data: payload.subarray(8) }));
    connection.closeAfter(lastStreamId, true);
  }

  alternative(frame: Frame, payload: Uint8Array) {
    const connection = this.#connection;
    const { streamId } = frame;
    const end = 2 + ((payload[0]! << 8) | payload[1]!);
    if (end > payload.length) return connection.terminate(CODE.FRAME_SIZE_ERROR);
    const origin = textOf(payload.subarray(2, end));
    const value = textOf(payload.subarray(end));
    if ((streamId === 0) !== (origin !== "") || value === "") return this.#verdicts.tellInvalid(ERROR.PROTO);
    const stream = connection.streams.get(streamId);
    if (streamId === 0 || (stream !== undefined && stream.phase !== CLOSING))
      this.#verdicts.tell(Object.assign(frame, { origin, value }));
  }

  origins(frame: Frame, payload: Uint8Array) {
    const origins: string[] = [];
    for (let at = 0; at < payload.length; ) {
      const end = at + 2 + ((payload[at]! << 8) | (payload[at + 1] ?? 0));
      // One that is cut off is passed over with all the others.
      if (end > payload.length) return this.#connection.glitch();
      if (end > at + 2) origins.push(textOf(payload.subarray(at + 2, end)));
      at = end;
    }
    this.#verdicts.tell(Object.assign(frame, { origins }));
  }
}

const priorityOf = (payload: Uint8Array) => ({
  dependsOn: uint32At(payload, 0) & LAST_STREAM,
  isExclusive: (payload[0]! & 0x80) !== 0,
  weight: payload[4]! + 1,
});
