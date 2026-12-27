// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The hint of a method call (`prototypeMethod`) names each source function that the call can reach, one id or several, or a built-in
 * method (`builtinCandidate`). */

const SEPARATOR = "\n";

export const joinMethodCandidates = (ids: readonly string[]): string => ids.join(SEPARATOR);
export const methodCandidates = (hint: string): readonly string[] => hint.split(SEPARATOR);

/**
 * Ids for the methods of a source file, from the names they are stored by. A place in the file would be an id too, but
 * then a line added above changes every function that calls a method below it. Of two with one name, the later has a number.
 */
export function methodIds(fileName: string): (name: string) => string {
  const uses = new Map<string, number>();
  return (name) => {
    const earlier = uses.get(name) ?? 0;
    uses.set(name, earlier + 1);
    return `${fileName}:${name}${earlier ? `#${earlier}` : ""}`;
  };
}

const BUILTIN = "builtin|";

/** (#10031) The hint of a call whose callee is probably the built-in method `name`; the legalization of the call takes it. */
export const builtinCandidate = (name: string): string => BUILTIN + name;
export const builtinOfCandidate = (hint: string | undefined): string | undefined =>
  hint?.startsWith(BUILTIN) ? hint.slice(BUILTIN.length) : undefined;
