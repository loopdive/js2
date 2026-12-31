// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The functions of Node's file that hear of what comes (`setCallbackFunctions`).
const NAMES = [
  "onError",
  "onPriority",
  "onSettings",
  "onPing",
  "onHeaders",
  "onFrameError",
  "onGoaway",
  "onAlternative",
  "onOrigins",
  "onTrailers",
  "onStreamClose",
];
module.exports.callbacks = {};
module.exports.setCallbackFunctions = (...functions) => {
  NAMES.forEach((name, index) => (module.exports.callbacks[name] = functions[index]));
};
