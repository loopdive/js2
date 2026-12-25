// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's EventEmitter, the part that programs with a server use.
const NONE = [];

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

/** The entries of an event that happens now; those for one time are taken off. */
function takeEntries(emitter, name) {
  const entries = entriesOf(emitter, name);
  for (let index = 0; index < entries.length; index++)
    if (entries[index].isOnce) emitter.removeListener(name, entries[index].listener);
  return entries;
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
  const entries = takeEntries(this, name);
  for (let index = 0; index < entries.length; index++) entries[index].listener.apply(this, args);
  return entries.length > 0;
};

/** The event `error`, which ends the program where nobody listens. */
function emitError(emitter, error) {
  if (!emitter.emit("error", error)) throw error;
}

module.exports = { Emitter, emitError, takeEntries };
