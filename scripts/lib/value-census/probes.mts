// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a run of the program hands to the check of the analysis: a value at a place, and the run around it.
import type { ts } from "../../../src/ts-api.ts";

/**
 * Where the run hands a value over: that of the expression `at`, or of the name `read` where the statement `at` begins
 * or (`isAfter`) ends.
 */
interface Where {
  readonly at: ts.Node;
  readonly read?: { readonly name: string; readonly isAfter: boolean };
}

/** The claim holds of the value. */
export const HOLDS: unique symbol = Symbol("holds");
/**
 * The value shows nothing of the claim: the answer leaves open what it is, or the run cannot tell its object from
 * others. A claim that no value of the run could have broken does not count as checked.
 */
export const UNTOLD: unique symbol = Symbol("untold");
/** What a value says of a claim; a text says what is wrong. */
export type Seen = typeof HOLDS | typeof UNTOLD | string;

/** A value that a claim of the analysis is checked with. */
export interface Probe extends Where {
  /** An expression that the run evaluates just before `at`: its value comes with that of `at`. */
  readonly first?: ts.Expression;
  see(value: unknown, first?: unknown): Seen;
}

/** A value that the run only notes, for what a claim needs later. */
export interface Recorder extends Where {
  note(value: unknown): void;
}

export type Watch = Probe | Recorder;

/** What is wrong at a node of the program, in a line of the result. */
export interface Wrong {
  readonly at: ts.Node;
  readonly what: string;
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
}

/** The function that the run hands each value to, and the one for a value that comes with a later one. */
export const SEE = "__census";
export const SEE_FIRST = `${SEE}First`;
