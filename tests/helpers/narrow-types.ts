// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the types say that are narrower than what `typeof` tells apart. */
export const NARROW_TYPES: Readonly<Partial<Record<string, (value: unknown) => boolean>>> = {
  int32: (value) => Object.is(value, (value as number) | 0),
  whole: (value) => typeof value === "number" && !(value % 1),
  character: (value) => typeof value === "string" && value.length < 2,
};
