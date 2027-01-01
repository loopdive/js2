// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the numbers `kKeyVariantAES_*` stand for: the first member's place in this list. */
const KINDS = Object.entries({ CTR: "ctr", CBC: "cbc", GCM: "gcm", KW: "wrap", OCB: "ocb" });
const AES_VARIANTS = KINDS.flatMap(([mode, kind]) =>
  [128, 192, 256].map((bits) => ({ constant: `kKeyVariantAES_${mode}_${bits}`, kind, name: `aes-${bits}-${kind}` })),
);
const [kWebCryptoCipherEncrypt, kWebCryptoCipherDecrypt] = [0, 1];

module.exports = { AES_VARIANTS, kWebCryptoCipherEncrypt, kWebCryptoCipherDecrypt };
