// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `process.hrtime` finds its answer here; the module that exports it takes the buffer when it loads.
const hrtimeBuffer = new Uint32Array(3);
const NANOSECONDS = 1e6;
Object.assign(module.exports, {
  hrtimeBuffer,
  hrtime() {
    const now = performance.now();
    const seconds = Math.floor(now / 1000);
    hrtimeBuffer[0] = 0;
    hrtimeBuffer[1] = seconds;
    hrtimeBuffer[2] = Math.floor((now - seconds * 1000) * NANOSECONDS);
  },
  hrtimeBigInt() {
    new BigUint64Array(hrtimeBuffer.buffer, 0, 1)[0] = BigInt(Math.floor(performance.now() * NANOSECONDS));
  },
  uptime: () => performance.now() / 1000,
});
absent(module.exports, ["_rawDebug", "setEmitWarningSync"]);
