// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9600) The property names whose accesses share functions (`program/dynamic-shared-named-access.ts`). */
import { ts } from "../../ts-api.js";

/**
 * The accesses by one name from which on a program shares its reads. A call of the shared function costs a hot loop some
 * nanoseconds, so a small program keeps its reads in place; in a bundle of 1 MB four of five accesses are by a name used
 * this often.
 */
const OFTEN = 8;

/** (#9778) The calls of one method from which on a program shares them: most algorithms take far longer than the call. */
const REPEATED = 2;

/** The methods that only look one entry up, so a call beside it shows in a hot loop: they share as reads do. */
const ENTRY_METHODS: ReadonlySet<string> = new Set(["add", "at", "delete", "has", "hasOwnProperty", "set"]);

/** The names whose accesses share functions: of a member read, and of a method that is called. */
export interface SharedNames {
  readonly reads: ReadonlySet<string>;
  readonly methods: ReadonlySet<string>;
}

/** The names that enough member accesses and method calls of the program spell. */
export function sharedNamesOf(sourceFiles: readonly ts.SourceFile[]): SharedNames {
  const [accesses, calls] = [new Map<string, number>(), new Map<string, number>()];
  const count = (uses: Map<string, number>, name: string): void => void uses.set(name, (uses.get(name) ?? 0) + 1);
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      count(accesses, node.name.text);
      if (ts.isCallExpression(node.parent) && node.parent.expression === node) count(calls, node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  const usedFrom = (uses: ReadonlyMap<string, number>, least: number): string[] =>
    [...uses].filter(([, used]) => used >= least).map(([name]) => name);
  const reads = new Set(usedFrom(accesses, OFTEN));
  const repeated = usedFrom(calls, REPEATED).filter((name) => reads.has(name) || !ENTRY_METHODS.has(name));
  return { reads, methods: new Set(repeated) };
}
