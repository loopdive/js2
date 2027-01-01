// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's C++ publishes to channels of its own, which this links; js2 has none.
module.exports.linkNativeChannel = () => {};
module.exports.subscribers = new Uint32Array(0);
absent(module.exports, ["notifyChannelActive", "notifyChannelInactive"]);
