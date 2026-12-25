// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The streams of sockets and pipes, of which js2 opens none. The fields say where such a stream leaves its answers.
Object.assign(module.exports, {
  kReadBytesOrError: 0,
  kArrayBufferOffset: 1,
  kBytesWritten: 2,
  kLastWriteWasAsync: 3,
  kLastWriteErr: 4,
});
module.exports.streamBaseState = new Int32Array(5);
absent(module.exports, ["LibuvStreamWrap", "ShutdownWrap", "WriteWrap"]);
