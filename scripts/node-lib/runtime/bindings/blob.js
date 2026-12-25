// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has no store for the bytes of a `Blob`.
absent(module.exports, [
  "concat",
  "createBlob",
  "createBlobFromFilePath",
  "getDataObject",
  "revokeObjectURL",
  "storeDataObject",
]);
