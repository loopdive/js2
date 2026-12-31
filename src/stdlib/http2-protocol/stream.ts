// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MessageRules } from "./message-rules.js";
import { ReceiveWindow } from "./receive-window.js";

/** How far a stream is: asked for, heard of, answered, promised, or about to end. */
export const INITIAL = 0;
export const OPENING = 1;
export const OPENED = 2;
export const RESERVED = 3;
export const CLOSING = 4;

/** Whether what the program writes to a stream can go out: not yet, for lack of data, or of room at the other end. */
export const NO_BODY = 0;
export const READY = 1;
export const WAITS_FOR_DATA = 2;
export const WAITS_FOR_ROOM = 3;

/** One request and its answer. */
export class Stream {
  readonly id: number;
  phase: number;
  /** Whether the other end sends nothing more, and whether this one does. */
  isReadEnded = false;
  isWriteEnded = false;
  /** Whether it is one that a server promised and has not begun. */
  isPromised: boolean;
  readonly window: ReceiveWindow;
  /** How much the other end still takes. */
  room: number;
  readonly rules: MessageRules;
  body = NO_BODY;

  constructor(id: number, phase: number, windowSize: number, room: number, rules: MessageRules) {
    this.id = id;
    this.phase = phase;
    this.isPromised = phase === RESERVED;
    this.window = new ReceiveWindow(windowSize);
    this.room = room;
    this.rules = rules;
  }

  /** The other end takes `more` bytes, or fewer where that is negative. */
  giveRoom(more: number): void {
    this.room += more;
    if (this.room > 0 && this.body === WAITS_FOR_ROOM) this.body = READY;
  }
}
