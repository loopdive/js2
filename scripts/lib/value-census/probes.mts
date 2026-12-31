// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a claim of the analysis sees of a run of the program: a value at a place, and the run around it.
import type { ts } from "../../../src/ts-api.ts";

/**
 * A value of the run that a claim needs: that of the expression `at`, or of the name `read` where the statement `at`
 * begins or (`isAfter`) ends. `see` gives what is wrong with the value, if something is.
 */
export interface Probe {
  readonly at: ts.Node;
  readonly read?: { readonly name: string; readonly isAfter: boolean };
  see(value: unknown): string | undefined;
}

export interface Realm {
  /** What the language has at a path such as `Array.prototype.push`, taken before the program ran. */
  builtIn(path: string): unknown;
  /** The object that a lookup of a property starts in. */
  toObject(value: unknown): object;
  /** Whether the run has the code at a node: not that of a library, which stands in for the host. */
  runs(node: ts.Node): boolean;
  /** Whether a probe can get the value of the expression. */
  sees(node: ts.Expression): boolean;
  /**
   * The node of the file's text that the compiler's node stands for: the compiler splits `export function f` in two,
   * and gives the parts places of their own. Undefined for a node that only the compiler has.
   */
  original(node: ts.Node): ts.Node | undefined;
  /** The text of a node as the run has it. */
  textOf(node: ts.Node): string;
  /** How a line of the result names the place of a node. */
  placeOf(node: ts.Node): string;
}

/** The name of the function that the run hands each value to. */
export const SEE = "__census";
