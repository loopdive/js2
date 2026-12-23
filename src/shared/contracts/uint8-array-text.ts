// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8332) The text forms of a Uint8Array's bytes (ES2026, §23.3): the alphabets, whose position is the selector the
 * realm's bodies read, and the `lastChunkHandling` modes of FromBase64, likewise. The first of each is the default of
 * an absent option; `hex` is no `alphabet` option, it is FromHex's and toHex's selector.
 */
export const BASE64_ALPHABETS = Object.freeze(["base64", "base64url"] as const);
export const UINT8_ARRAY_TEXT_ALPHABETS = Object.freeze([...BASE64_ALPHABETS, "hex"] as const);
export type Uint8ArrayTextAlphabet = (typeof UINT8_ARRAY_TEXT_ALPHABETS)[number];
export const LAST_CHUNK_HANDLINGS = Object.freeze(["loose", "strict", "stop-before-partial"] as const);
export type LastChunkHandling = (typeof LAST_CHUNK_HANDLINGS)[number];
