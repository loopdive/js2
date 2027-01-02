// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#11062) The specifiers under which a file imports what it requires: members by their names, and as the default the
 * whole. Its `import` and `import()` of the same name can mean another file, and have another default.
 */
const PREFIXES = { members: "cjs:required:", whole: "cjs:whole:" } as const;

export type RequiredPart = keyof typeof PREFIXES;

const PARTS = Object.keys(PREFIXES) as RequiredPart[];

export const requiredSpecifier = (specifier: string, part: RequiredPart): string => PREFIXES[part] + specifier;

/** The name that the program wrote, and which part of the module a `require` of it gives; an `import` has no part. */
export function writtenSpecifier(specifier: string): { name: string; part: RequiredPart | undefined } {
  const part = PARTS.find((each) => specifier.startsWith(PREFIXES[each]));
  return { name: part ? specifier.slice(PREFIXES[part].length) : specifier, part };
}
