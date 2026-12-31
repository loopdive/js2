// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What stands around deflated data: nothing, the header and check of zlib (RFC 1950), or those of gzip (RFC 1952). */
import { adler32, crc32 } from "./checksums.js";

export type Container = "raw" | "zlib" | "gzip";

/** The check over the message, and what it is for an empty one. */
export const CHECKS = { raw: () => 0, zlib: adler32, gzip: crc32 };
export const FIRST_CHECK = { raw: 0, zlib: 1, gzip: 0 };

/** The number of the method in both headers. */
export const DEFLATED = 8;
export const GZIP_MAGIC = [0x1f, 0x8b];
