// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has no store for the bytes of a `Blob` (`bindings/blob.js`), so a program can make none. Node's file needs the
// parser of URLs, `TextDecoder` and the timers, which every program with a `Duplex` would hold to ask for a `Blob`.
module.exports.isBlob = () => false;
absent(module.exports, [
  "Blob",
  "TransferableBlob",
  "createBlob",
  "createBlobFromFilePath",
  "createBlobReaderIterable",
  "createBlobReaderStream",
  "resolveObjectURL",
]);
