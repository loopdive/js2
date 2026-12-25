// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Waits for the sockets of a WASI command (`uv__io_poll` of libuv). js2 lets a program rest until its next timer; with
 * a socket to wait for, the rest is here: one call of the host for the sockets and that time.
 */
const { library } = requireBuiltin;
const { watchHandles } = library.internalBinding("timers");
const { calls, WORDS, BYTES, BYTES_SIZE, load, loadWord, storeNumber } = library.internalBinding("wasi");
// Spelled like this js2 sees which of its libraries the program needs.
const setImmediate = globalThis.setImmediate;
const setInterval = globalThis.setInterval;

const KIND = { clock: 0, read: 1, write: 2 };
const [SUBSCRIPTION_SIZE, EVENT_SIZE] = [48, 32];
const MOST = Math.floor(BYTES_SIZE / (SUBSCRIPTION_SIZE + EVENT_SIZE));
const EVENTS = BYTES + MOST * SUBSCRIPTION_SIZE;
const MONOTONIC = 1;
const NANOSECONDS = 1e6;
/** The longest time a timer has, in milliseconds. */
const LONGEST = 2 ** 31 - 1;
/** How long one call waits where there are more sockets than it takes, in milliseconds. */
const PART = 10;

const watched = new Set();
let turn;
/** Counts as a timer while a handle of Node is active: js2 lets a program go on only for its timers. */
let keeper;
function keep(hasActiveHandles) {
  keeper ??= setInterval(() => {}, LONGEST);
  if (hasActiveHandles) keeper.ref();
  else keeper.unref();
}

function subscribe(index, kind) {
  const at = BYTES + index * SUBSCRIPTION_SIZE;
  storeNumber(at, index, 8);
  storeNumber(at + 8, kind, 8);
  return at + 16;
}

/** The sockets something waits for, each with what is called. */
function subscriptions() {
  const waits = [];
  for (const watch of watched) {
    if (watch.reads) waits.push({ watch, kind: KIND.read });
    if (watch.writes) waits.push({ watch, kind: KIND.write });
  }
  return waits;
}

function poll() {
  turn = undefined;
  const all = subscriptions();
  // The others have the next turn; one place is for the clock.
  const waits = all.slice(0, MOST - 1);
  for (const { watch } of waits.length < all.length ? waits : []) {
    watched.delete(watch);
    watched.add(watch);
  }
  waits.forEach(({ watch, kind }, index) => storeNumber(subscribe(index, kind), watch.descriptor));
  // The keeper and whatever else keeps the program going have an end.
  const rest = Math.min(__js2wasm_agent_next_timeout(), waits.length < all.length ? PART : LONGEST);
  const clock = subscribe(waits.length, KIND.clock);
  storeNumber(clock, MONOTONIC, 8);
  storeNumber(clock + 8, Math.ceil(Math.max(rest, 0) * NANOSECONDS), 8);
  storeNumber(clock + 16, 0, 8);
  storeNumber(clock + 24, 0, 8);
  if (calls.poll_oneoff(BYTES, EVENTS, waits.length + 1, WORDS) !== 0)
    throw new Error("the host cannot wait for the sockets of the program");
  const ready = Array.from({ length: loadWord(WORDS) }, (_, index) => loadWord(EVENTS + index * EVENT_SIZE));
  for (const index of ready) {
    const { watch, kind } = waits[index] ?? {};
    if (kind === KIND.read && watch.reads) watch.onRead();
    if (kind === KIND.write && watch.writes) watch.onWrite();
  }
  schedule();
}

/** The next turn comes behind what is due by then, while anything else keeps the program going. */
function schedule() {
  turn ??= setImmediate(poll).unref();
}

class Watch {
  reads = false;
  writes = false;
  constructor(descriptor, onRead, onWrite) {
    Object.assign(this, { descriptor, onRead, onWrite });
  }
  /** Waits from now on until the socket has something to read, or takes something. */
  wait(reads, writes) {
    this.reads = reads;
    this.writes = writes;
    schedule();
  }
  end() {
    this.wait(false, false);
    watched.delete(this);
  }
}

module.exports.watch = (descriptor, onRead, onWrite) => {
  const watch = new Watch(descriptor, onRead, onWrite);
  watched.add(watch);
  if (keeper === undefined) watchHandles(keep);
  return watch;
};
