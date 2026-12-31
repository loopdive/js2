// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the other end sends, cut into frames; each goes to the part that knows its type. As nghttp2 judges it. */
import type { Allowance } from "./allowance.js";
import { ByteQueue } from "./byte-queue.js";
import { textOf, uint32At } from "./bytes.js";
import type { Connection } from "./connection.js";
import { ControlFrames } from "./control-frames.js";
import { DataFrames } from "./data-frames.js";
import { HeaderFrames } from "./header-frames.js";
import type { HeaderReader } from "./header-reader.js";
import type { HeaderWriter } from "./header-writer.js";
import {
  CODE,
  ERROR,
  FLAG,
  FRAME,
  FRAME_HEADER,
  FRAME_NAMES,
  LARGEST_FRAME,
  LARGEST_WINDOW,
  LAST_STREAM,
  PREFACE,
  PRIORITY_SIZE,
  SETTING,
  SETTING_SIZE,
  type Frame,
} from "./protocol.js";
import { SettingsFrames } from "./settings-frames.js";
import { Failure, Verdicts } from "./verdicts.js";

export interface ReceiverLimits {
  /** How many entries a SETTINGS frame has at most, and how many streams the other end may promise. */
  readonly mostSettings: number;
  readonly mostPromised: number;
  readonly resets: Allowance;
}

/** The flags that each type of frame knows. */
const KNOWN_FLAGS: Record<number, number> = {
  [FRAME.DATA]: FLAG.END_STREAM | FLAG.PADDED,
  [FRAME.HEADERS]: FLAG.END_STREAM | FLAG.END_HEADERS | FLAG.PADDED | FLAG.PRIORITY,
  [FRAME.SETTINGS]: FLAG.ACK,
  [FRAME.PUSH_PROMISE]: FLAG.END_HEADERS | FLAG.PADDED,
  [FRAME.PING]: FLAG.ACK,
};

export class Receiver {
  readonly #connection: Connection;
  readonly #verdicts: Verdicts;
  readonly #data: DataFrames;
  readonly #headers: HeaderFrames;
  readonly #settings: SettingsFrames;
  readonly #control: ControlFrames;
  readonly #queue = new ByteQueue();
  #needsPreface: boolean;
  #hasSettings = false;
  /** The frame whose payload is on its way. */
  #frame: Frame | undefined;

  constructor(connection: Connection, reader: HeaderReader, writer: HeaderWriter, limits: ReceiverLimits) {
    const verdicts = new Verdicts(connection);
    this.#connection = connection;
    this.#verdicts = verdicts;
    this.#data = new DataFrames(connection, verdicts);
    this.#headers = new HeaderFrames(connection, verdicts, reader, limits.mostPromised);
    this.#settings = new SettingsFrames(connection, verdicts, reader, writer, limits.mostSettings);
    this.#control = new ControlFrames(connection, verdicts, limits.resets);
    this.#needsPreface = connection.isServer;
  }

  /** 0, or the number of an error after which nothing can be read. */
  receive(bytes: Uint8Array): number {
    const connection = this.#connection;
    // Asked only here: what comes together with the last word of the other end is read too.
    if (!connection.wantsRead()) return 0;
    this.#queue.add(bytes);
    try {
      while (!connection.isEnding && this.#step());
      if (connection.isEnding) this.#queue.clear();
      return 0;
    } catch (error) {
      if (error instanceof Failure) return error.code;
      throw error;
    }
  }

  /** Reads the next part; false where it is not there yet. */
  #step(): boolean {
    const queue = this.#queue;
    if (this.#needsPreface) return this.#readPreface();
    const frame = this.#frame;
    if (frame === undefined) {
      if (queue.size < FRAME_HEADER) return false;
      this.#readHeader(queue.take(FRAME_HEADER));
      return true;
    }
    if (frame.type === FRAME.DATA) {
      const isOver = this.#data.read(frame, queue);
      if (isOver === true) this.#frame = undefined;
      return isOver !== undefined;
    }
    if (queue.size < frame.length) return false;
    this.#frame = undefined;
    this.#readFrame(frame, queue.take(frame.length));
    return true;
  }

  #readPreface(): boolean {
    const queue = this.#queue;
    if (queue.size < PREFACE.length) {
      // What is wrong already need not wait for the rest.
      const start = queue.take(queue.size);
      if (!PREFACE.startsWith(textOf(start))) throw new Failure(ERROR.BAD_CLIENT_MAGIC);
      queue.add(start);
      return false;
    }
    if (textOf(queue.take(PREFACE.length)) !== PREFACE) throw new Failure(ERROR.BAD_CLIENT_MAGIC);
    this.#needsPreface = false;
    return true;
  }

  #readHeader(header: Uint8Array) {
    const connection = this.#connection;
    const type = header[3]!;
    const length = uint32At(header, 0) >>> 8;
    const streamId = uint32At(header, 5) & LAST_STREAM;
    const flags = header[4]! & (KNOWN_FLAGS[type] ?? 0);
    const frame = { type, flags, streamId, length };
    if (!this.#hasSettings) {
      if (type !== FRAME.SETTINGS || flags !== 0) {
        connection.reader.settingsMissing();
        return connection.terminate(CODE.PROTOCOL_ERROR, "SETTINGS expected");
      }
      this.#hasSettings = true;
    }
    if (this.#headers.openStream !== undefined) return this.#readContinuationHeader(frame, header[4]!);
    if (length > Math.min(connection.local[SETTING.MAX_FRAME_SIZE]!, LARGEST_FRAME))
      return connection.terminate(CODE.FRAME_SIZE_ERROR, "too large frame size");
    if (type === FRAME.CONTINUATION) return connection.terminate(CODE.PROTOCOL_ERROR, "CONTINUATION: unexpected");
    if (!isSizeRight(frame)) return connection.terminate(CODE.FRAME_SIZE_ERROR);
    if (connection.reader.isGone()) throw new Failure(ERROR.CALLBACK_FAILURE);
    this.#frame = frame;
    if (type === FRAME.DATA) this.#data.begin(frame);
  }

  #readContinuationHeader(frame: Frame, flags: number) {
    const connection = this.#connection;
    if (frame.type !== FRAME.CONTINUATION || frame.streamId !== this.#headers.openStream)
      return connection.terminate(CODE.PROTOCOL_ERROR, "unexpected non-CONTINUATION frame or stream_id is invalid");
    if (frame.length > connection.local[SETTING.MAX_FRAME_SIZE]!) return connection.terminate(CODE.FRAME_SIZE_ERROR);
    if (!this.#headers.mayContinue()) throw new Failure(ERROR.TOO_MANY_CONTINUATIONS);
    this.#frame = { ...frame, flags: flags & FLAG.END_HEADERS };
  }

  #readFrame(frame: Frame, payload: Uint8Array) {
    const { streamId } = frame;
    const control = this.#control;
    switch (frame.type) {
      case FRAME.HEADERS:
      case FRAME.PUSH_PROMISE:
        return this.#headers.begin(frame, payload);
      case FRAME.CONTINUATION:
        return this.#headers.continue(frame, payload);
      case FRAME.PRIORITY:
        return control.priority(frame, payload);
      case FRAME.RST_STREAM:
        return control.reset(frame, uint32At(payload, 0));
      case FRAME.WINDOW_UPDATE:
        return control.windowUpdate(frame, uint32At(payload, 0) & LARGEST_WINDOW);
      case FRAME.SETTINGS:
      case FRAME.PING:
      case FRAME.GOAWAY:
        if (streamId !== 0)
          return this.#verdicts.refuseFrame(ERROR.PROTO, `${FRAME_NAMES[frame.type]}: stream_id != 0`);
        if (frame.type === FRAME.GOAWAY) return control.goaway(frame, payload);
        if (frame.type === FRAME.PING) return control.ping(frame, payload);
        return this.#settings.read(frame, payload);
      case FRAME.ALTSVC:
        if (!this.#connection.isServer) return control.alternative(frame, payload);
        break;
      case FRAME.ORIGIN:
        if (!this.#connection.isServer && streamId === 0) return control.origins(frame, payload);
    }
    this.#connection.glitch();
  }
}

/** Whether a frame of that type may be that long. */
function isSizeRight({ type, flags, length }: Frame): boolean {
  switch (type) {
    case FRAME.HEADERS:
      return (flags & FLAG.PRIORITY) === 0 || length >= PRIORITY_SIZE;
    case FRAME.PRIORITY:
      return length === PRIORITY_SIZE;
    case FRAME.RST_STREAM:
    case FRAME.WINDOW_UPDATE:
      return length === 4;
    case FRAME.SETTINGS:
      return (flags & FLAG.ACK) !== 0 ? length === 0 : length % SETTING_SIZE === 0;
    case FRAME.PUSH_PROMISE:
      return length >= 4;
    case FRAME.PING:
      return length === 8;
    case FRAME.GOAWAY:
      return length >= 8;
    default:
      return true;
  }
}
