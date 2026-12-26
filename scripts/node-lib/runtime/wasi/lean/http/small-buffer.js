// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The bytes that a program gets which names nothing of Node's `Buffer`: those of js2's standard input.
const { Buffer, encode } = internalBinding("wasi");

const encoded = (text, encoding) => Buffer.from(encode(text, encoding));

module.exports = { encoded };
