// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types of the functions and methods that Python brings along, as far as they do not depend on the arguments. */
import { BOOL, FLOAT, INT, listOf, STR, type Term } from "./terms.js";

export interface Signature {
  /** Undefined: any type. */
  readonly parameters: readonly (Term | "number" | undefined)[];
  readonly returns: Term;
}

const ofNumbers = (returns: Term, ...names: readonly string[]): [string, Signature][] =>
  names.map((name) => [name, { parameters: ["number", "number"], returns }]);

export const FUNCTIONS: ReadonlyMap<string, Signature> = new Map<string, Signature>([
  ["len", { parameters: [], returns: INT }],
  ["ord", { parameters: [STR], returns: INT }],
  ["chr", { parameters: [INT], returns: STR }],
  ["str", { parameters: [], returns: STR }],
  ["repr", { parameters: [], returns: STR }],
  ["int", { parameters: [], returns: INT }],
  ["float", { parameters: [], returns: FLOAT }],
  ["bool", { parameters: [], returns: BOOL }],
  ["isinstance", { parameters: [], returns: BOOL }],
  ["range", { parameters: [INT, INT, INT], returns: listOf(INT) }],
  ...ofNumbers(FLOAT, "math.sqrt", "math.sin", "math.cos", "math.tan", "math.atan", "math.atan2"),
  ...ofNumbers(INT, "math.floor", "math.ceil"),
]);

const TEXTS = listOf(STR);
const text = (returns: Term, ...parameters: readonly Term[]): Signature => ({ parameters, returns });

/** The methods that only `str` has. */
export const TEXT_METHODS: ReadonlyMap<string, Signature> = new Map([
  ...["upper", "lower", "title", "capitalize", "swapcase", "strip", "lstrip", "rstrip"].map(
    (name) => [name, text(STR, STR)] as const,
  ),
  ...["replace", "removeprefix", "removesuffix"].map((name) => [name, text(STR, STR, STR)] as const),
  ...["startswith", "endswith"].map((name) => [name, text(BOOL, STR)] as const),
  ...["isdigit", "isalpha", "isalnum", "isspace", "isupper", "islower"].map((name) => [name, text(BOOL)] as const),
  ...["center", "ljust", "rjust"].map((name) => [name, text(STR, INT, STR)] as const),
  ["zfill", text(STR, INT)],
  ["split", text(TEXTS, STR, INT)],
  ["splitlines", text(TEXTS)],
  ["join", text(STR, TEXTS)],
  ["find", text(INT, STR, INT, INT)],
  ["rfind", text(INT, STR, INT, INT)],
]);
