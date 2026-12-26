// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A built-in function as the realm catalog (`native-realm-catalog.ts`) and its family tables (`promise-members.ts`)
 * spell it: its property name, `length` and the abstract operations it performs.
 */
export type RealmMethod = readonly [name: string, length: number, requires: readonly string[]];

/** (#7350 B3b-0) The second names of methods, by the built-in's prototype (Annex B.2.2.15-16 and B.2.3.3). */
export const METHOD_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  String: { trimLeft: "trimStart", trimRight: "trimEnd" },
  Date: { toGMTString: "toUTCString" },
};
