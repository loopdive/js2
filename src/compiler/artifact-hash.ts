// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";

/** The SHA-256 of `bytes` as hex digits. */
export const artifactHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
