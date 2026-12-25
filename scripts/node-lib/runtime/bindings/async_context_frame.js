// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
let current;
module.exports.getContinuationPreservedEmbedderData = () => current;
const unavailable = {};
absent(unavailable, ["a context that outlives an `await`"]);
/**
 * V8 gives the reactions of a promise the frame its `then` ran in; js2 does not, so a program would read the store of
 * no frame there. A program without `AsyncLocalStorage` only ever sets `undefined`.
 */
module.exports.setContinuationPreservedEmbedderData = (frame) => {
  if (frame !== undefined) unavailable["a context that outlives an `await`"]();
  current = frame;
};
