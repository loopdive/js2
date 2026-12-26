// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** js2 only exchanges the frame, so that reading it puts it back. */
module.exports.getContinuationPreservedEmbedderData = () => {
  const frame = __js2wasm_async_context(undefined);
  __js2wasm_async_context(frame);
  return frame;
};
module.exports.setContinuationPreservedEmbedderData = (frame) => {
  __js2wasm_async_context(frame);
};
