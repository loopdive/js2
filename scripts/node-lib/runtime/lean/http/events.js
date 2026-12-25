// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's EventEmitter, the part that programs with a server use.
const NONE = [];

/**
 * A class of emitters. js2 takes each listener of a class for a function that gets the values of all events of that
 * class. Next to errors and the bytes of a body, whose origin it does not know, it could not give the requests and
 * answers that a server hands to its listeners fixed fields: the server has a class of its own (#9510).
 */
function makeEmitter() {
  /** `isOnce`: is taken off before its first call. */
  function Entry(listener, isOnce) {
    this.listener = listener;
    this.isOnce = isOnce;
  }

  function Emitter() {
    this.entries = undefined;
  }

  function add(emitter, name, entry) {
    emitter.entries ??= new Map();
    // `emit` goes on with the list it began with.
    emitter.entries.set(name, [...entriesOf(emitter, name), entry]);
  }
  const entriesOf = (emitter, name) => emitter.entries?.get(name) ?? NONE;

  /** The listener of an entry whose event happens now; one for one time is taken off. */
  function taken(emitter, name, entry) {
    if (entry.isOnce) emitter.removeListener(name, entry.listener);
    return entry.listener;
  }

  Emitter.prototype.on = function (name, listener) {
    add(this, name, new Entry(listener, false));
    return this;
  };
  Emitter.prototype.addListener = function (name, listener) {
    return this.on(name, listener);
  };
  Emitter.prototype.once = function (name, listener) {
    add(this, name, new Entry(listener, true));
    return this;
  };
  Emitter.prototype.removeListener = function (name, listener) {
    const entries = entriesOf(this, name);
    let last = entries.length - 1;
    while (last >= 0 && entries[last].listener !== listener) last--;
    if (last >= 0)
      this.entries.set(
        name,
        entries.filter((_, index) => index !== last),
      );
    return this;
  };
  Emitter.prototype.off = function (name, listener) {
    return this.removeListener(name, listener);
  };
  Emitter.prototype.removeAllListeners = function (name) {
    if (name === undefined) this.entries = undefined;
    else this.entries?.delete(name);
    return this;
  };
  Emitter.prototype.listenerCount = function (name) {
    return entriesOf(this, name).length;
  };
  Emitter.prototype.listeners = function (name) {
    return entriesOf(this, name).map((entry) => entry.listener);
  };
  Emitter.prototype.emit = function (name, ...args) {
    const entries = entriesOf(this, name);
    for (let index = 0; index < entries.length; index++) taken(this, name, entries[index]).apply(this, args);
    return entries.length > 0;
  };
  /** `emit` for two arguments, without a list of them. */
  Emitter.prototype.emitTwo = function (name, first, second) {
    const entries = entriesOf(this, name);
    for (let index = 0; index < entries.length; index++) taken(this, name, entries[index]).call(this, first, second);
  };
  return Emitter;
}
const Emitter = makeEmitter();
const ServerEmitter = makeEmitter();

/** The event `error`, which ends the program where nobody listens. */
function emitError(emitter, error) {
  if (!emitter.emit("error", error)) throw error;
}

module.exports = { Emitter, ServerEmitter, emitError };
