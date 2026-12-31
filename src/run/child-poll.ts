// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10741) `poll_oneoff` for a command that waits for the streams of its children and for descriptors of the host at once. */
import type { SystemCall } from "./child-streams.js";

export interface PolledStreams {
  /** Whether a call on it would not have to wait; undefined for a descriptor that is none of these. */
  isReady(descriptor: number, isRead: boolean): boolean | undefined;
  /** Takes what came, and waits until `isEnough` or the time `end` of `performance.now()`. */
  hear(isEnough: () => boolean, end: number): void;
}

/** The text of this function is also code of a child, so it uses nothing from outside. */
export function pollWithStreams(
  streams: PolledStreams,
  memory: () => WebAssembly.Memory,
  host: SystemCall,
): SystemCall {
  const [CLOCK, READ] = [0, 1];
  const [NOT_SUPPORTED, INVALID, FAULT] = [58, 28, 21];
  const MOST = 4096;
  const [SUBSCRIPTION_SIZE, EVENT_SIZE] = [48, 32];
  /** The longest time between two looks at the host, in milliseconds. */
  const LONGEST_PART = 10;

  interface Subscription {
    readonly bytes: Uint8Array;
    readonly kind: number;
    readonly descriptor: number;
    /** For a clock. */
    readonly end: number;
    readonly isAbsolute: boolean;
  }
  const subscriptionIn = (area: Uint8Array, index: number): Subscription => {
    const bytes = area.slice(index * SUBSCRIPTION_SIZE, (index + 1) * SUBSCRIPTION_SIZE);
    const view = new DataView(bytes.buffer);
    return {
      bytes,
      kind: bytes[8]!,
      descriptor: view.getUint32(16, true),
      end: performance.now() + Number(view.getBigUint64(24, true)) / 1e6,
      isAbsolute: bytes[8] === CLOCK && (bytes[40]! & 1) !== 0,
    };
  };
  /** Asks the host for `others`, without a wait worth mentioning. Its events are at `events` then; answers how many, or an error below 0. */
  const askHost = (area: Uint8Array, others: readonly Subscription[], events: number, size: number): number => {
    const kept = area.slice();
    // There is room for the clock, as at least one stream of a child is in the area.
    const now = new Uint8Array(SUBSCRIPTION_SIZE);
    now[16] = 1;
    // One millisecond: with less, the WASI of Node answers with the clock although a descriptor is ready.
    new DataView(now.buffer).setUint32(24, 1e6, true);
    [now, ...others.map(({ bytes }) => bytes)].forEach((bytes, index) => area.set(bytes, index * SUBSCRIPTION_SIZE));
    const error = host(area.byteOffset, events, others.length + 1, size);
    area.set(kept);
    if (error !== 0) return -error;
    const [bytes, view] = [new Uint8Array(area.buffer), new DataView(area.buffer)];
    let found = 0;
    for (let index = 0; index < view.getUint32(size, true); index++) {
      const from = events + index * EVENT_SIZE;
      if (bytes[from + 10] !== CLOCK) bytes.copyWithin(events + found++ * EVENT_SIZE, from, from + EVENT_SIZE);
    }
    return found;
  };

  return (...operands) => {
    const [subscriptions, events, count, size] = operands.map((one) => one >>> 0) as [number, number, number, number];
    const { buffer } = memory();
    if (
      subscriptions + count * SUBSCRIPTION_SIZE > buffer.byteLength ||
      events + count * EVENT_SIZE > buffer.byteLength ||
      size + 4 > buffer.byteLength
    )
      return FAULT;
    const area = new Uint8Array(buffer, subscriptions, count * SUBSCRIPTION_SIZE);
    const view = new DataView(buffer);
    const isReady = ({ kind, descriptor }: Pick<Subscription, "kind" | "descriptor">) =>
      kind === CLOCK ? undefined : streams.isReady(descriptor, kind === READ);
    let hasOwn = false;
    for (let at = subscriptions; at < subscriptions + area.length && !hasOwn; at += SUBSCRIPTION_SIZE)
      hasOwn = isReady({ kind: view.getUint8(at + 8), descriptor: view.getUint32(at + 16, true) }) !== undefined;
    if (!hasOwn) return host(...operands);
    if (count > MOST) return INVALID;
    const all = Array.from({ length: count }, (_, index) => subscriptionIn(area, index));
    const own = all.filter((one) => isReady(one) !== undefined);
    if (all.some(({ isAbsolute }) => isAbsolute)) return NOT_SUPPORTED;
    const clocks = all.filter(({ kind }) => kind === CLOCK);
    const others = all.filter((one) => one.kind !== CLOCK && !own.includes(one));
    const [start, end] = [performance.now(), Math.min(...clocks.map((one) => one.end))];
    const isAnyReady = () => own.some(isReady);
    let found = 0;
    do {
      if (others.length > 0) found = askHost(area, others, events, size);
      if (found < 0) return -found;
      // What comes to the host during a wait is seen after it: so the longer nothing came, the longer that wait.
      const now = performance.now();
      const part = others.length > 0 ? Math.min(LONGEST_PART, 0.2 + (now - start) / 4) : Infinity;
      streams.hear(() => found > 0 || isAnyReady(), Math.min(end, now + part));
    } while (found === 0 && !isAnyReady() && performance.now() < end);

    const due = clocks.filter((one) => one.end <= performance.now());
    for (const { bytes, kind } of [...own.filter(isReady), ...due]) {
      const event = new Uint8Array(buffer, events + found++ * EVENT_SIZE, EVENT_SIZE).fill(0);
      event.set(bytes.subarray(0, 8));
      event[10] = kind;
    }
    view.setUint32(size, found, true);
    return 0;
  };
}
