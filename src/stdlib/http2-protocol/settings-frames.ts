// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** SETTINGS frames: what the other end allows, and when it has taken what this one asked for. */
import { uint32At } from "./bytes.js";
import type { Connection } from "./connection.js";
import type { HeaderReader } from "./header-reader.js";
import type { HeaderWriter } from "./header-writer.js";
import {
  CODE,
  ERROR,
  FLAG,
  FRAME,
  LARGEST_FRAME,
  LARGEST_WINDOW,
  MOST_ANSWERS,
  SETTING,
  SETTING_SIZE,
  USUAL_FRAME,
  type Frame,
} from "./protocol.js";
import { Failure, type Verdicts } from "./verdicts.js";

export class SettingsFrames {
  readonly #connection: Connection;
  readonly #verdicts: Verdicts;
  readonly #reader: HeaderReader;
  readonly #writer: HeaderWriter;
  /** How many entries a frame may have. */
  readonly #most: number;
  #isFirst = true;
  /** What the other end said first of NO_RFC7540_PRIORITIES; it has to stay so. */
  #ignoresPriorities: number | undefined;

  constructor(connection: Connection, verdicts: Verdicts, reader: HeaderReader, writer: HeaderWriter, most: number) {
    this.#connection = connection;
    this.#verdicts = verdicts;
    this.#reader = reader;
    this.#writer = writer;
    this.#most = most;
  }

  read(frame: Frame, payload: Uint8Array) {
    const connection = this.#connection;
    if ((frame.flags & FLAG.ACK) !== 0) return this.#confirm(frame);
    if (connection.answerCount >= MOST_ANSWERS) throw new Failure(ERROR.FLOODED);
    const settings: [number, number][] = [];
    for (let at = 0; at < payload.length; at += SETTING_SIZE)
      settings.push([(payload[at]! << 8) | payload[at + 1]!, uint32At(payload, at + 2)]);
    if (settings.length > this.#most)
      return connection.terminate(CODE.ENHANCE_YOUR_CALM, "SETTINGS: too many setting entries");
    if (this.#isFirst) {
      this.#isFirst = false;
      connection.remote[SETTING.MAX_CONCURRENT_STREAMS] = 0xffffffff;
    }
    for (const [setting, value] of settings) {
      const refusal = this.#apply(setting, value);
      if (refusal !== undefined) return this.#verdicts.refuseFrame(...refusal);
    }
    this.#ignoresPriorities ??= 0;
    if (!connection.isClosing()) connection.answer(FRAME.SETTINGS, new Uint8Array(0));
    this.#verdicts.tell(frame, { settings });
  }

  /** The error and its reason, if the other end may not ask for that. */
  #apply(setting: number, value: number): [number, string?] | undefined {
    const connection = this.#connection;
    const { remote, isServer } = connection;
    switch (setting) {
      case SETTING.HEADER_TABLE_SIZE:
        this.#writer.setLimit(value);
        break;
      case SETTING.ENABLE_PUSH:
        if (value > 1) return [ERROR.PROTO, "SETTINGS: invalid SETTINGS_ENBLE_PUSH"];
        if (!isServer && value !== 0) return [ERROR.PROTO, "SETTINGS: server attempted to enable push"];
        break;
      case SETTING.INITIAL_WINDOW_SIZE: {
        if (value > LARGEST_WINDOW) return [ERROR.FLOW_CONTROL, "SETTINGS: too large SETTINGS_INITIAL_WINDOW_SIZE"];
        const more = value - remote[setting]!;
        for (const stream of connection.streams.values()) {
          if (stream.room + more > LARGEST_WINDOW) return [ERROR.FLOW_CONTROL];
          stream.giveRoom(more);
        }
        break;
      }
      case SETTING.MAX_FRAME_SIZE:
        if (value < USUAL_FRAME || value > LARGEST_FRAME)
          return [ERROR.PROTO, "SETTINGS: invalid SETTINGS_MAX_FRAME_SIZE"];
        break;
      case SETTING.ENABLE_CONNECT_PROTOCOL:
        if (value > 1) return [ERROR.PROTO, "SETTINGS: invalid SETTINGS_ENABLE_CONNECT_PROTOCOL"];
        if (!isServer && value < remote[setting]!)
          return [ERROR.PROTO, "SETTINGS: server attempted to disable SETTINGS_ENABLE_CONNECT_PROTOCOL"];
        break;
      case SETTING.NO_RFC7540_PRIORITIES:
        if (value > 1) return [ERROR.PROTO, "SETTINGS: invalid SETTINGS_NO_RFC7540_PRIORITIES"];
        this.#ignoresPriorities ??= value;
        if (this.#ignoresPriorities !== value)
          return [ERROR.PROTO, "SETTINGS: SETTINGS_NO_RFC7540_PRIORITIES cannot be changed"];
    }
    if (setting in remote) remote[setting] = value;
    return undefined;
  }

  /** The other end has taken what this one asked for: from now on it holds. */
  #confirm(frame: Frame) {
    const connection = this.#connection;
    const { local, streams, unconfirmed } = connection;
    const settings = unconfirmed.shift();
    if (settings === undefined) return this.#verdicts.refuseFrame(ERROR.PROTO, "SETTINGS: unexpected ACK");
    const windowBefore = local[SETTING.INITIAL_WINDOW_SIZE]!;
    for (const [setting, value] of settings) {
      if (setting === SETTING.HEADER_TABLE_SIZE) this.#reader.setLimit(value);
      if (setting in local) local[setting] = value;
    }
    const change = local[SETTING.INITIAL_WINDOW_SIZE]! - windowBefore;
    if (change !== 0) {
      for (const stream of streams.values()) {
        const error = stream.window.shift(change);
        if (error !== 0) return this.#verdicts.refuseFrame(error);
        connection.consumeOf(stream, 0);
      }
    }
    this.#verdicts.tell(frame);
  }
}
