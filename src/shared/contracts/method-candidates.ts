// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The hint of a method call (`prototypeMethod`) names each source function that the call can reach: one id or several. */

const SEPARATOR = "\n";

export const joinMethodCandidates = (ids: readonly string[]): string => ids.join(SEPARATOR);
export const methodCandidates = (hint: string): readonly string[] => hint.split(SEPARATOR);
