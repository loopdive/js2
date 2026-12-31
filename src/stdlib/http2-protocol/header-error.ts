// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A block of headers that breaks the rules of HPACK: the two ends no longer have the same table. */
export class HeaderError extends Error {}
