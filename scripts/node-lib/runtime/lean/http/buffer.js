// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The bytes that a program gets: Node's `Buffer`.
const { Buffer } = require("buffer");

const encoded = (text, encoding) => Buffer.from(text, encoding);

module.exports = { encoded };
