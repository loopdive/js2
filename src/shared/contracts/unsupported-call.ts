// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9094) A call that a source rewrite writes where the program needs something the compiler does not give. The Prepared
 * path refuses it always, so a function that holds it is one the build cannot compile (`unlowerableBodies`). It is an
 * `import()` of a scheme no host knows: also a Node that runs the rewritten text never goes on with a value.
 */
const UNSUPPORTED = "js2-unsupported:";

export const unsupportedCall = (what: string): string => `import(${JSON.stringify(UNSUPPORTED + what)})`;

/** What the call stands for whose import has the specifier `specifier`, if it is such a call. */
export const unsupportedUse = (specifier: string): string | undefined =>
  specifier.startsWith(UNSUPPORTED) ? specifier.slice(UNSUPPORTED.length) : undefined;
