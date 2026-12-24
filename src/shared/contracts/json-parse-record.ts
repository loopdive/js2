// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9137) What the realm's JSON parser answers: the parsed value, or the parse record of it for the reviver's walk. */
export const JSON_RESULT = { value: 0, record: 1 } as const;

/**
 * The fields of a parse record: the value, the source text of a primitive, and the records of an array's or object's
 * `children` by key, null for a primitive.
 */
export const JSON_RECORD = { value: 0, children: 1, source: 2 } as const;
