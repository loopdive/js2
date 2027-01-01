// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a run of the program hands to the check of the analysis: a value at a place, and the run around it.
import type { Known } from "../../../src/ir/analysis/object-flow/known.ts";
import type { ts } from "../../../src/ts-api.ts";

/**
 * Where the run hands a value over: that of the expression `at`, or of the name `read`. The run reads the name where
 * the statement `at` begins or ends, or just `before` it evaluates the expression `at`, which can store into the name.
 * `first`: an expression that the run evaluates just before `at`, whose value comes with it.
 */
export interface Where {
  readonly at: ts.Node;
  readonly read?: { readonly name: string; readonly when: "start" | "end" | "before" };
  readonly first?: ts.Expression;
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

/** What a value says where the analysis has none that gets there. */
export const RUNS = "runs, and the analysis has no value that gets there";
export const reaches = (...values: readonly Known[]): boolean => values.every(({ types }) => types.size > 0);

/** A value that a claim of the analysis is checked with. `about`: what a line of the result names, where not `at`. */
export interface Probe extends Where {
  readonly about?: ts.Node;
  see(value: unknown, first?: unknown): Seen;
}

/**
 * What the claims to a question are held against: probes, or nothing where the run cannot hold a value against them.
 * The text has no place for a call around the value then, or the claims are of code that the run does not have.
 */
export const UNSEEN = "unseen";
export type Held = readonly Probe[] | typeof UNSEEN;

/** A value that the run only notes, for what a claim needs later. */
export interface Recorder extends Where {
  note(value: unknown, first?: unknown): void;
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

/**
 * The function that the run hands each value to, the one for a value that comes with a later one, and the one for the
 * value of a name that an expression reads and then stores into.
 */
export const SEE = "__census";
export const SEE_FIRST = `${SEE}First`;
export const SEE_BEFORE = `${SEE}Before`;

export const isNullish = (value: unknown): value is null | undefined => value === undefined || value === null;
export const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;
/** A value in the words of a line of the result. */
export const named = (value: unknown): string =>
  Array.isArray(value) ? "an array" : value === null ? "null" : typeof value;
