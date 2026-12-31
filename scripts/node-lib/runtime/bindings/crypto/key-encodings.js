// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The numbers that Node's files and the binding name the forms of a key with (`src/crypto/crypto_keys.h`). */
const numbered = (...names) => Object.fromEntries(names.map((name, index) => [name, index]));

module.exports = {
  numbered,
  ...numbered("kKeyTypeSecret", "kKeyTypePublic", "kKeyTypePrivate"),
  ...numbered("kKeyFormatDER", "kKeyFormatPEM", "kKeyFormatJWK", "kKeyFormatRawPublic", "kKeyFormatRawPrivate"),
  kKeyFormatRawSeed: 5,
  kKeyFormatStore: 6,
  ...numbered("kKeyEncodingPKCS1", "kKeyEncodingPKCS8", "kKeyEncodingSPKI", "kKeyEncodingSEC1"),
};
