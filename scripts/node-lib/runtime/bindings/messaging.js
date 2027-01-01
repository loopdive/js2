// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node runs this file of `lib/` before its loader, and C++ hands its class to the others.
Object.defineProperty(module.exports, "DOMException", {
  get: () => requireBuiltin("internal/per_context/domexception").DOMException,
});
module.exports.structuredClone = (value, options) =>
  requireBuiltin.library.internalBinding("messaging/clone").structuredClone(value, options);
absent(module.exports, [
  "MessageChannel",
  "MessagePort",
  "broadcastChannel",
  "drainMessagePort",
  "moveMessagePortToContext",
  "receiveMessageOnPort",
  "setDeserializerCreateObjectFunction",
  "stopMessagePort",
]);
