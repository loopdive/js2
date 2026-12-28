// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// By its namespace: the bundle for browsers has an empty module here, and it never asks for a hash.
import * as nodeCrypto from "node:crypto";

/** The SHA-256 of `bytes` as hex digits. */
export const artifactHash = (bytes: Uint8Array): string => nodeCrypto.createHash("sha256").update(bytes).digest("hex");
