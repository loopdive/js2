// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** js2 answers the frame only for another one, which is the current one until it is put back. */
module.exports.getContinuationPreservedEmbedderData = () => {
  const frame = __js2wasm_async_context(undefined);
  __js2wasm_async_context(frame);
  return frame;
};
module.exports.setContinuationPreservedEmbedderData = (frame) => {
  __js2wasm_async_context(frame);
};
