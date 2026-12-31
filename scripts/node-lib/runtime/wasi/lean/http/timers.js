// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// What `net/readiness.js` asks of the timers in a program without Node's: js2's own, and whether a server is active.
// Spelled like this js2 sees which of its libraries the program needs.
const setImmediate = globalThis.setImmediate;
const setInterval = globalThis.setInterval;
const setTimeout = globalThis.setTimeout;

let onHandles;
let isActive = false;

function watchHandles(callback) {
  onHandles = callback;
  callback(isActive);
}
function setActive(value) {
  if (value === isActive) return;
  isActive = value;
  onHandles?.(value);
}

module.exports = { setActive, setImmediate, setInterval, setTimeout, watchHandles };
