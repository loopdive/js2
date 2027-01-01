// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The program's global, in a part of its own: js2 then adds its library for it.
module.exports.structuredClone = (value, options) => structuredClone(value, options);
