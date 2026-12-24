// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8917) The timers of the global object, as node has them. A timer waits by `Atomics.waitAsync` (#8846): the program's
 * own jobs run first, then the timers in the order of their deadlines, each followed by the jobs it queued.
 */

interface AgentWaiters {
  waitAsync(place: Int32Array, index: number, value: number, timeout: number): { value: Promise<string> };
  notify(place: Int32Array, index: number): number;
}

const { waitAsync, notify } = Atomics as unknown as AgentWaiters;
const LONGEST_DELAY = 2 ** 31 - 1;

/** The active timers that keep the program running: without one it ends, whatever other timers it has. */
let awaited = 0;

/** What `setTimeout` answers. */
class Timeout {
  private readonly place = new Int32Array(new SharedArrayBuffer(4));
  private isActive = false;
  private isAwaited = true;
  private isCleared = false;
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

  private wait(): void {
    const own = ++this.waits;
    waitAsync(this.place, 0, 0, this.delay).value.then((end) => {
      if (end !== "timed-out" || awaited === 0) return;
      if (!this.repeats) this.stop();
      this.callback.apply(this, this.args);
      if (this.isActive && this.waits === own) this.wait();
    });
  }

  refresh(): this {
    if (this.isCleared) return this;
    this.stop();
    this.isActive = true;
    if (this.isAwaited) awaited++;
    this.wait();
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
    if (this.isAwaited) awaited--;
    notify(this.place, 0);
  }

  private setAwaited(isAwaited: boolean): this {
    if (this.isActive && this.isAwaited !== isAwaited) awaited += isAwaited ? 1 : -1;
    this.isAwaited = isAwaited;
    return this;
  }

  ref(): this {
    return this.setAwaited(true);
  }

  unref(): this {
    return this.setAwaited(false);
  }

  hasRef(): boolean {
    return this.isAwaited;
  }
}

function start(callback: unknown, delay: unknown, args: unknown[], repeats: boolean): Timeout {
  if (typeof callback !== "function") throw new TypeError('The "callback" argument must be of type function.');
  const milliseconds = Number(delay);
  const isValid = milliseconds >= 1 && milliseconds <= LONGEST_DELAY;
  return new Timeout(callback, args, isValid ? Math.trunc(milliseconds) : 1, repeats);
}

function clear(timer: unknown): void {
  if (timer instanceof Timeout) timer.close();
}

function define(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, writable: true, enumerable: true, configurable: true });
}

define("setTimeout", function setTimeout(callback: unknown, delay: unknown, ...args: unknown[]) {
  return start(callback, delay, args, false);
});
define("setInterval", function setInterval(callback: unknown, delay: unknown, ...args: unknown[]) {
  return start(callback, delay, args, true);
});
define("clearTimeout", function clearTimeout(timer: unknown) {
  clear(timer);
});
define("clearInterval", function clearInterval(timer: unknown) {
  clear(timer);
});
