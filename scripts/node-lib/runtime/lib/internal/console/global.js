// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file builds `console` from streams of `process`; js2 has a console of its own. Warnings are written with it.
module.exports.error = (message) => console.error(message);
