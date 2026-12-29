// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A program that creates a Blob holds Node's file. Duplex alone only asks whether a value is a Blob.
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
