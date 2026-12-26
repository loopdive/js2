// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8917) The timers of the global object, as node has them. A timer waits by `Atomics.waitAsync` (#8846): the program's
 * own jobs run first, then the timers in the order of their deadlines, each followed by the jobs it queued.
 */

declare const __js2wasm_agent_time: () => number;

interface AgentWaiters {
  waitAsync(place: Int32Array, index: number, value: number, timeout: number): { value: Promise<string> };
  notify(place: Int32Array, index: number): number;
}

const { waitAsync, notify } = Atomics as unknown as AgentWaiters;
const { apply } = Reflect;
const LONGEST_DELAY = 2 ** 31 - 1;
/** The delay of `setImmediate`: due before any other timer that starts now, and after the jobs, which need no time. */
const AT_ONCE = 2 ** -10;

/** The number of active timers that keep the program running: without one it ends, whatever other timers it has. */
let awaited = 0;
/** What js2's part of Node does around them (`scripts/node-lib/runtime/wasi/process/ending.js`). */
interface TimerWatcher {
  /** The timer of the watcher is the last one that keeps the program running. */
  onAlone(): void;
  /** Nothing caught the error that the callback of a timer threw. */
  onError(error: unknown): void;
}
let watcher: TimerWatcher | undefined;
/** The other active timers. They wait only as long as one that counts does: a wait would keep the program running. */
const unawaited: Timeout[] = [];

function countAwaited(change: number): void {
  const before = awaited;
  awaited += change;
  if (awaited === 0) for (const timer of unawaited) timer.pause();
  else if (before === 0) for (const timer of unawaited) timer.resume();
  else if (awaited === 1 && change < 0) watcher?.onAlone();
}

/** What `setTimeout` answers. */
class Timeout {
  private readonly place = new Int32Array(new SharedArrayBuffer(4));
  private isActive = false;
  private isAwaited = true;
  private isCleared = false;
  private deadline = 0;
  /** The number of the wait that counts: a refresh in the callback of an interval starts the next one itself. */
  private waits = 0;

  constructor(
    private readonly callback: Function,
    private readonly args: unknown[],
    private readonly delay: number,
    private readonly repeats: boolean,
  ) {
    this.refresh();
  }

  private wait(timeout: number): void {
    const own = ++this.waits;
    waitAsync(this.place, 0, 0, timeout).value.then((end) => {
      if (end !== "timed-out") return;
      if (!this.repeats) this.stop();
      try {
        apply(this.callback, this, this.args);
      } catch (error) {
        if (watcher === undefined) throw error;
        watcher.onError(error);
      } finally {
        if (this.isActive && this.waits === own) this.begin();
      }
    });
  }

  private begin(): void {
    this.deadline = __js2wasm_agent_time() + this.delay;
    if (awaited > 0) this.wait(this.delay);
  }

  pause(): void {
    notify(this.place, 0);
  }

  resume(): void {
    this.wait(Math.max(this.deadline - __js2wasm_agent_time(), 1));
  }

  refresh(): this {
    if (this.isCleared) return this;
    this.stop();
    this.isActive = true;
    if (this.isAwaited) countAwaited(1);
    else unawaited.push(this);
    this.begin();
    return this;
  }

  /** For good: a cleared timer cannot be refreshed. */
  close(): this {
    this.isCleared = true;
    this.stop();
    return this;
  }

  private stop(): void {
    if (!this.isActive) return;
    this.isActive = false;
    if (this.isAwaited) countAwaited(-1);
    else this.leaveUnawaited();
    notify(this.place, 0);
  }

  private leaveUnawaited(): void {
    unawaited.splice(unawaited.indexOf(this), 1);
  }

  ref(): this {
    if (this.isActive && !this.isAwaited) {
      countAwaited(1);
      this.leaveUnawaited();
    }
    this.isAwaited = true;
    return this;
  }

  unref(): this {
    if (this.isActive && this.isAwaited) {
      unawaited.push(this);
      countAwaited(-1);
    }
    this.isAwaited = false;
    return this;
  }

  hasRef(): boolean {
    return this.isAwaited;
  }

  /** Whether no other timer keeps the program running. */
  isAlone(): boolean {
    return awaited === 1 && this.isActive && this.isAwaited;
  }

  watch(by: TimerWatcher): void {
    watcher = by;
  }
}

/** The delay `setTimeout` and `setInterval` take from an argument. */
function millisecondsOf(delay: unknown): number {
  const milliseconds = Number(delay);
  return milliseconds >= 1 && milliseconds <= LONGEST_DELAY ? Math.trunc(milliseconds) : 1;
}

function start(callback: unknown, delay: number, args: unknown[], repeats: boolean): Timeout {
  if (typeof callback !== "function") throw new TypeError('The "callback" argument must be of type function.');
  return new Timeout(callback, args, delay, repeats);
}

function clear(timer: unknown): void {
  if (timer instanceof Timeout) timer.close();
}

// Each global by its spelled key: a key that only the running program knows keeps code for every built-in it may name.
globalThis.setTimeout = function setTimeout(callback: unknown, delay: unknown, ...args: unknown[]) {
  return start(callback, millisecondsOf(delay), args, false);
} as never;
globalThis.setInterval = function setInterval(callback: unknown, delay: unknown, ...args: unknown[]) {
  return start(callback, millisecondsOf(delay), args, true);
} as never;
globalThis.clearTimeout = function clearTimeout(timer: unknown) {
  clear(timer);
};
globalThis.clearInterval = function clearInterval(timer: unknown) {
  clear(timer);
};
globalThis.setImmediate = function setImmediate(callback: unknown, ...args: unknown[]) {
  return start(callback, AT_ONCE, args, false);
} as never;
globalThis.clearImmediate = function clearImmediate(timer: unknown) {
  clear(timer);
} as never;

export {};
