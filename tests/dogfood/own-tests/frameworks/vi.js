// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Vitest's `vi` and Jest's `jest`: the suites' shared spies and stubs, and a clock that whole programs see.
import { vi as shared } from "./registry.ts";

const real = { setTimeout: globalThis.setTimeout, Date: globalThis.Date };
const pause = (milliseconds) => new Promise((resolve) => real.setTimeout.call(globalThis, resolve, milliseconds));

/** Timers and dates that move only when a test says so. */
class FakeClock {
  constructor({ now = real.Date.now(), toFake, shouldAdvanceTime = false } = {}) {
    this.now = Number(now);
    this.started = this.now;
    this.timers = new Map();
    this.nextId = 1;
    this.replaced = [];
    const fakes = this.fakes();
    for (const name of toFake ?? Object.keys(fakes)) if (name in fakes) this.replace(name, fakes[name]);
    if (shouldAdvanceTime) this.follow();
  }
  fakes() {
    const clock = this;
    const add = (callback, delay, args, interval) => {
      const id = clock.nextId++;
      clock.timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), callback, args, interval });
      const timer = { ref: () => timer, unref: () => timer, hasRef: () => true, [Symbol.toPrimitive]: () => id };
      return timer;
    };
    const clear = (timer) => void (timer != null && clock.timers.delete(Number(timer)));
    class FakeDate extends real.Date {
      constructor(...parts) {
        if (parts.length === 0) super(clock.now);
        else super(...parts);
      }
      static now() {
        return clock.now;
      }
      static [Symbol.hasInstance](value) {
        return value instanceof real.Date;
      }
    }
    return {
      setTimeout: (callback, delay, ...args) => add(callback, delay, args),
      clearTimeout: clear,
      setInterval: (callback, delay, ...args) => add(callback, delay, args, Math.max(1, Number(delay) || 0)),
      clearInterval: clear,
      setImmediate: (callback, ...args) => add(callback, 0, args),
      clearImmediate: clear,
      Date: FakeDate,
      performance: { now: () => clock.now - clock.started, timeOrigin: clock.started },
    };
  }
  replace(name, value) {
    const own = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, enumerable: true, writable: true, value });
    this.replaced.push(() => (own ? Object.defineProperty(globalThis, name, own) : delete globalThis[name]));
  }
  restore() {
    while (this.replaced.length > 0) this.replaced.pop()();
    this.timers.clear();
  }
  /** Moves with the real time too. */
  async follow() {
    const step = 20;
    while (this.replaced.length > 0) {
      await pause(step);
      this.advance(step);
    }
  }
  next(until = Infinity) {
    let first;
    for (const [id, timer] of this.timers)
      if (timer.at <= until && (first === undefined || timer.at < first.timer.at)) first = { id, timer };
    return first;
  }
  run({ id, timer }) {
    this.now = Math.max(this.now, timer.at);
    if (timer.interval) timer.at += timer.interval;
    else this.timers.delete(id);
    timer.callback(...timer.args);
  }
  /** Runs what is due until then, in order, also what is added on the way. */
  advance(milliseconds) {
    const target = this.now + milliseconds;
    for (let due = this.next(target); due; due = this.next(target)) this.run(due);
    this.now = Math.max(this.now, target);
  }
  async advanceAsync(milliseconds) {
    const target = this.now + milliseconds;
    await pause(0);
    for (let due = this.next(target); due; due = this.next(target)) {
      this.run(due);
      await pause(0);
    }
    this.now = Math.max(this.now, target);
    await pause(0);
  }
}

let clock;
const running = () => {
  if (clock === undefined) throw new Error("the timers are not faked: call useFakeTimers first");
  return clock;
};
const LIMIT = 10_000;
/** The times of all timers there are, for the functions that run each of them once. */
const lastPending = () => Math.max(0, ...[...running().timers.values()].map((timer) => timer.at - clock.now));

const created = [];
const remember = (mock) => {
  created.push(mock);
  return mock;
};
const unavailable = (name) => () => {
  throw new Error(`${name}: this setup only replaces modules by mock(name, factory) at the top of a file`);
};

/** The modules of each test file since its last reset. `mocks.mjs` writes the arguments of the functions that use it. */
const registries = new Map();

export const vi = {
  ...shared,
  fn: (implementation) => remember(shared.fn(implementation)),
  spyOn: (object, key) => remember(shared.spyOn(object, key)),
  isMockFunction: (value) => typeof value === "function" && value.mock !== undefined,
  mocked: (value) => value,
  hoisted: (make) => make(),
  clearAllMocks: () => created.forEach((mock) => mock.mockClear()),
  resetAllMocks: () => created.forEach((mock) => mock.mockReset()),
  restoreAllMocks: () => created.splice(0).forEach((mock) => mock.mockRestore()),

  mock: unavailable("mock"),
  doMock: unavailable("doMock"),
  unmock: unavailable("unmock"),
  importActual: unavailable("importActual"),
  resetModules(...given) {
    const [modules] = given;
    if (given.length > 0 && !modules) throw new Error("resetModules: this setup cannot load the modules anew");
    if (modules) registries.set(modules, modules.instance({}));
    return vi;
  },
  importAfterReset: async (load, modules, name) => (registries.has(modules) ? registries.get(modules)[name]() : load()),

  useFakeTimers(options) {
    clock?.restore();
    clock = new FakeClock(options);
    return vi;
  },
  useRealTimers() {
    clock?.restore();
    clock = undefined;
    return vi;
  },
  isFakeTimers: () => clock !== undefined,
  setSystemTime: (time) => void (running().now = Number(time)),
  getMockedSystemTime: () => (clock ? new Date(clock.now) : null),
  getRealSystemTime: () => real.Date.now(),
  getTimerCount: () => running().timers.size,
  clearAllTimers: () => running().timers.clear(),
  advanceTimersByTime: (milliseconds) => (running().advance(milliseconds), vi),
  advanceTimersByTimeAsync: (milliseconds) =>
    running()
      .advanceAsync(milliseconds)
      .then(() => vi),
  advanceTimersToNextTimer() {
    const due = running().next();
    if (due) clock.run(due);
    return vi;
  },
  runAllTimers() {
    for (let count = 0; running().timers.size > 0; count++) {
      if (count === LIMIT) throw new Error(`${LIMIT} timers ran, and there are still more`);
      clock.run(clock.next());
    }
    return vi;
  },
  async runAllTimersAsync() {
    await pause(0);
    for (let count = 0; running().timers.size > 0; count++) {
      if (count === LIMIT) throw new Error(`${LIMIT} timers ran, and there are still more`);
      clock.run(clock.next());
      await pause(0);
    }
    return vi;
  },
  runOnlyPendingTimers: () => vi.advanceTimersByTime(lastPending()),
  runOnlyPendingTimersAsync: () => vi.advanceTimersByTimeAsync(lastPending()),

  /** Repeats it until it does not throw. */
  async waitFor(attempt, options) {
    const { timeout = 1000, interval = 50 } = typeof options === "number" ? { timeout: options } : (options ?? {});
    const end = real.Date.now() + timeout;
    for (;;) {
      try {
        return await attempt();
      } catch (error) {
        if (real.Date.now() > end) throw error;
      }
      if (clock) await clock.advanceAsync(interval);
      await pause(interval);
    }
  },
};
