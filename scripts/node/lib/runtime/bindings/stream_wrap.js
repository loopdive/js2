// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The streams of sockets and pipes (`net/connection.js`). The fields say where such a stream leaves its answers.
Object.assign(module.exports, {
  kReadBytesOrError: 0,
  kArrayBufferOffset: 1,
  kBytesWritten: 2,
  kLastWriteWasAsync: 3,
  kLastWriteErr: 4,
});
module.exports.streamBaseState = new Int32Array(5);
module.exports.ShutdownWrap = class ShutdownWrap {};
module.exports.WriteWrap = class WriteWrap {
  /** How the write ended, where that was before `oncomplete` was there. */
  writeStatus = null;
};
absent(module.exports, ["LibuvStreamWrap"]);
