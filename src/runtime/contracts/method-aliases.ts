// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** (#7350 B3b-0) Annex B.2.2.15-16 and B.2.3.3: the prototype methods that are another one under an older name. */
export const METHOD_ALIASES = {
  String: [
    ["trimLeft", "trimStart"],
    ["trimRight", "trimEnd"],
  ],
  Date: [["toGMTString", "toUTCString"]],
} as const;
/** (#9738) The name of the built-in that a read of an older `name` answers. */
const ALIASED_METHODS: ReadonlyMap<string, string> = new Map(Object.values(METHOD_ALIASES).flat());
export const builtinMethodName = (name: string): string => ALIASED_METHODS.get(name) ?? name;
