// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What is wrong with the data, in the words of zlib. */
export class DataError extends Error {}

/** The data names a dictionary that nobody gave, or another one. */
export class DictionaryNeeded extends Error {}
