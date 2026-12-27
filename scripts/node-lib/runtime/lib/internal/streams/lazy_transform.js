// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file makes a hash a stream at the first use as one, which needs all of `stream`. A program that names a member
// of streams, or has `stream` anyway, holds Node's file (`library-file.ts`).
module.exports = function LazyTransform(options) {
  this._options = options;
};
