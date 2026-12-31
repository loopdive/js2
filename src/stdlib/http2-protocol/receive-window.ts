// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ERROR, LARGEST_WINDOW } from "./protocol.js";

/** How many bytes of a stream or of the whole connection this end still takes, and when it lets the other send more. */
export class ReceiveWindow {
  /** What the other end may send at once. */
  size: number;
  /** What came since this end last let it send more, and how much of that the program has read. */
  received = 0;
  #consumed = 0;
  /** By how much the program made the window smaller, which the other end cannot know. */
  #reduction = 0;
  /** Whether a frame that opens it waits to be sent. */
  isUpdateQueued = false;

  constructor(size: number) {
    this.size = size;
  }

  get left(): number {
    return this.size - this.received;
  }

  /** Whether the other end was allowed to send so many bytes. */
  receive(count: number): boolean {
    if (this.received > Math.min(this.size, LARGEST_WINDOW) - count) return false;
    this.received += count;
    return true;
  }

  /** The program has read so many bytes; answers how many more the other end may send now, as soon as that is half. */
  consume(count: number): number {
    this.#consumed += count;
    if (this.isUpdateQueued) return 0;
    const free = Math.min(this.#consumed, this.received);
    if (free <= 0 || this.size <= 0 || free < Math.trunc(this.size / 2)) return 0;
    this.received -= free;
    this.#consumed -= free;
    return free;
  }

  /** Makes it that large; answers how many more bytes the other end may send, or an error. */
  resize(size: number): number {
    const change = size - this.size;
    this.size = size;
    if (change < 0) {
      this.received += change;
      this.#reduction -= change;
      return 0;
    }
    const taken = Math.min(this.#reduction, change);
    this.#reduction -= taken;
    this.received += taken;
    return change - taken;
  }

  /** The setting for all streams has changed by so much. */
  shift(change: number): number {
    this.size += change;
    return this.size > LARGEST_WINDOW || this.left > LARGEST_WINDOW ? ERROR.FLOW_CONTROL : 0;
  }
}
