// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Waits for the sockets of a WASI command (`uv__io_poll` of libuv). js2 lets a program rest until its next timer; with
 * a socket to wait for, the rest is here: one call of the host for the sockets and that time.
 */
const { library } = requireBuiltin;
const { watchHandles, setImmediate, setInterval } = library.internalBinding("timers");
const { poll_oneoff, WORDS, WAITS, MOST_WAITS, loadWord, storeNumber } = library.internalBinding("wasi");

const KIND = { clock: 0, read: 1, write: 2 };
const [SUBSCRIPTION_SIZE, EVENT_SIZE] = [48, 32];
const EVENTS = WAITS + MOST_WAITS * SUBSCRIPTION_SIZE;
/** One place is for the clock. */
const MOST = MOST_WAITS - 1;
const MONOTONIC = 1;
const NANOSECONDS = 1e6;
/** The longest time a timer has, in milliseconds. */
const LONGEST = 2 ** 31 - 1;
/** How long one call waits where there are more sockets than it takes, in milliseconds. */
const PART = 10;

/**
 * What the program waits for. The host has the first ones as subscriptions, each at the place it has here: they stay in
 * the memory from call to call, so that the program does nothing for a socket that is quiet.
 */
let waits = [];
let turn;
/** Counts as a timer while a handle of Node is active: js2 lets a program go on only for its timers. */
let keeper;
function keep(hasActiveHandles) {
  keeper ??= setInterval(() => {}, LONGEST);
  if (hasActiveHandles) keeper.ref();
  else keeper.unref();
}

function subscribe(place, kind) {
  const at = WAITS + place * SUBSCRIPTION_SIZE;
  storeNumber(at, place, 8);
  storeNumber(at + 8, kind, 8);
  return at + 16;
}

/** A socket something may wait for in one direction, and what is called then. */
class Wait {
  #place = -1;
  constructor(descriptor, kind, onReady) {
    this.descriptor = descriptor;
    this.kind = kind;
    this.onReady = onReady;
  }
  isWanted() {
    return this.#place >= 0;
  }
  want(isWanted) {
    if (isWanted === this.isWanted()) return;
    if (isWanted) return this.put(waits.length);
    // The last one takes the place that is free now.
    const last = waits.pop();
    if (last !== this) last.put(this.#place);
    this.#place = -1;
  }
  put(place) {
    waits[place] = this;
    this.#place = place;
    if (place < MOST) storeNumber(subscribe(place, this.kind), this.descriptor);
  }
}

/** Puts those that had no place in front; the others have the next turn. */
function rotate() {
  waits = [...waits.slice(MOST), ...waits.slice(0, MOST)];
  waits.forEach((wait, place) => wait.put(place));
}

/** Waits at most `rest` milliseconds: those of `waits` that something can be done for now. */
function poll(rest) {
  const count = Math.min(waits.length, MOST);
  const clock = subscribe(count, KIND.clock);
  storeNumber(clock, MONOTONIC, 8);
  storeNumber(clock + 8, Math.ceil(Math.min(Math.max(rest, 0), LONGEST) * NANOSECONDS), 8);
  storeNumber(clock + 16, 0, 8);
  storeNumber(clock + 24, 0, 8);
  if (poll_oneoff(WAITS, EVENTS, count + 1, WORDS) !== 0)
    throw new Error("the host cannot wait for the sockets of the program");
  const ready = [];
  for (let index = 0; index < loadWord(WORDS); index++) {
    const place = loadWord(EVENTS + index * EVENT_SIZE);
    if (place < count) ready.push(waits[place]);
  }
  return ready;
}

function takeTurn() {
  turn = undefined;
  const isFull = waits.length > MOST;
  if (isFull) rotate();
  // The keeper and whatever else keeps the program going have an end.
  const next = __js2wasm_agent_next_timeout();
  const ready = poll(isFull ? Math.min(next, PART) : next);
  // What is called changes the places.
  for (let index = 0; index < ready.length; index++) if (ready[index].isWanted()) ready[index].onReady();
  schedule();
}

/** Waits for some of `watched` while the rest of the program stands still. */
function waitOnlyFor(watched, rest) {
  const others = waits;
  const place = (list) => {
    waits = list;
    list.forEach((wait, index) => wait.put(index));
  };
  place(watched);
  try {
    return poll(rest);
  } finally {
    place(others);
  }
}

/** The next turn comes behind what is due by then, while anything else keeps the program going. */
function schedule() {
  turn ??= setImmediate(takeTurn).unref();
}

class Watch {
  #read;
  #write;
  #isEnded = false;
  constructor(descriptor, onRead, onWrite) {
    this.#read = new Wait(descriptor, KIND.read, onRead);
    this.#write = new Wait(descriptor, KIND.write, onWrite);
  }
  /** Waits from now on until the socket has something to read, or takes something, unless it has ended. */
  wait(reads, writes) {
    if (this.#isEnded) return;
    this.#read.want(reads);
    this.#write.want(writes);
    schedule();
  }
  end() {
    this.wait(false, false);
    this.#isEnded = true;
  }
}

function watch(descriptor, onRead, onWrite) {
  if (keeper === undefined) watchHandles(keep);
  return new Watch(descriptor, onRead, onWrite);
}

module.exports = { watch, waitOnlyFor, KIND, Wait };
