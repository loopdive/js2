// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9600) The property names whose accesses share functions (`program/dynamic-shared-named-access.ts`). */
import { ts } from "../../ts-api.js";

/**
 * The accesses by one name from which on a program shares them. A call of the shared function costs a hot loop some
 * nanoseconds, so a small program keeps its accesses in place; in a bundle of 1 MB four of five accesses are by a name
 * used this often.
 */
const OFTEN = 8;

/** The names that at least {@link OFTEN} member accesses of the program spell. */
export function namesUsedOften(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const uses = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) uses.set(node.name.text, (uses.get(node.name.text) ?? 0) + 1);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return new Set([...uses].filter(([, count]) => count >= OFTEN).map(([name]) => name));
}
