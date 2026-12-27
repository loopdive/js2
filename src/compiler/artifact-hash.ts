// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { hashOf } from "../stdlib/cryptography/hmac.js";
import { sha256 } from "../stdlib/cryptography/sha256.js";

/** The SHA-256 of `bytes` as hex digits. Not that of Node.js, because the playground's compiler runs in a browser. */
export const artifactHash = (bytes: Uint8Array): string =>
  Array.from(hashOf(sha256, bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
