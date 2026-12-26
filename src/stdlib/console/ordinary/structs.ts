// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9664) `../structs.ts` for the ordinary pipeline, which hands no such function over. */
export const viewed = (value: object): object => value;
export const withoutStructs = (value: unknown): unknown => value;
export const forJson = withoutStructs;
