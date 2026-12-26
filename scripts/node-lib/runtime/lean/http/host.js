// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Where connections come from. This one is for a host that asks: it takes the servers from here and calls `accept` of
// them, and of their connections `receive`, `receiveEnd` and `take`, within `enter` (`jobs.js`).

/** The servers that listen. */
const listening = [];

const begin = (server) => void listening.push(server);
const end = (server) => void listening.splice(listening.indexOf(server), 1);
/** `connection` has something to take, or is closed. */
const changed = () => {};

module.exports = { begin, changed, end, listening };
