// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that are here as Python. */
import { pythonLibrary } from "../../stdlib/generated/python-library.js";
import { ANY } from "./any-code.js";
import type { PythonBody, PythonValue } from "./body.js";
import { DICTIONARIES } from "./dictionary-code.js";
import { FORMATS } from "./format-code.js";
import { ITERABLES } from "./iterables.js";
import { ITERTOOLS_MODULE } from "./itertools-code.js";
import { JSON_MODULE } from "./json-code.js";
import { LISTS } from "./list-code.js";
import { MATH } from "./math-code.js";
import { parsePython } from "./parser.js";
import { RANDOM } from "./random-code.js";
import type { ExpressionOf, ImportedNames, Node, Statement } from "./syntax.js";
import { SETS } from "./set-code.js";
import { TEXTS } from "./text-code.js";
import { TEXTWRAP_MODULE } from "./textwrap-code.js";

/** The name of `iterables.ts`, which no program can write. */
export const ITERABLES_MODULE = "<iterables>";

/** The name of `dictionary-code.ts`. */
export const DICTIONARIES_MODULE = "<dictionaries>";

/** The name of `set-code.ts`. */
export const SETS_MODULE = "<sets>";

/** The name of `text-code.ts`. */
export const TEXTS_MODULE = "<texts>";

/** The name of `format-code.ts`. */
export const FORMATS_MODULE = "<formats>";

/** The name of `list-code.ts`. */
export const LISTS_MODULE = "<lists>";

/** The name of `math-code.ts`. */
export const MATH_MODULE = "math";

/** The name of `random-code.ts`. */
export const RANDOM_MODULE = "<random>";

/** The name of `any-code.ts`. */
export const ANY_MODULE = "<any>";

const OWN: ReadonlyMap<string, string> = new Map([
  [ITERABLES_MODULE, ITERABLES],
  [DICTIONARIES_MODULE, DICTIONARIES],
  [SETS_MODULE, SETS],
  [ANY_MODULE, ANY],
  [RANDOM_MODULE, RANDOM],
  [MATH_MODULE, MATH],
  [LISTS_MODULE, LISTS],
  [FORMATS_MODULE, FORMATS],
  [TEXTS_MODULE, TEXTS],
  ["itertools", ITERTOOLS_MODULE],
  ["json", JSON_MODULE],
  ["textwrap", TEXTWRAP_MODULE],
]);

/** The numbers that a module gives a name. */
const NUMBERS: ReadonlyMap<string, Readonly<Record<string, number>>> = new Map([
  ["math", { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, inf: Infinity, nan: NaN }],
]);

/** The number that `name` is in the module `module`. */
export function libraryNumber(module: string, name: string): number | undefined {
  const numbers = NUMBERS.get(module) ?? {};
  return Object.hasOwn(numbers, name) ? numbers[name] : undefined;
}

/** Our own modules whose functions take the values of an iterable, where a range is as good as a list. */
export const TAKING_ITERABLES: ReadonlySet<string> = new Set(["itertools", "math"]);

type InternalCall = (body: PythonBody, args: readonly PythonValue[], at: Node) => PythonValue;

/** What the call `at` of `name` stands for if it is one of `calls`, which only the code of `module` can use. */
export const internalCalls =
  (module: string, calls: Readonly<Record<string, InternalCall>>) =>
  (body: PythonBody, name: string, at: ExpressionOf<"call">): PythonValue | undefined => {
    if (body.module.name !== module || !Object.hasOwn(calls, name)) return undefined;
    const args = at.args.map((arg) => body.value(arg));
    return calls[name]!(body, args, at);
  };

export const isOwnCode = (name: string): boolean => OWN.has(name);

/** The modules whose names stand for types alone. */
export const TYPING: ReadonlySet<string> = new Set(["typing", "collections.abc"]);

/** Other bundled original sources use the staged evaluator's import machinery. */
const typedSource = (name: string) =>
  ["bisect", "colorsys", "heapq", "random", "string"].includes(name) ? pythonLibrary(name) : undefined;

/** Whether `statement` imports from one of them, whatever files the program has. */
export const isLibrary = ({ module }: ImportedNames): boolean =>
  TYPING.has(module) || OWN.has(module) || typedSource(module) !== undefined;

/** The code of the module `name`; undefined if it is not here. */
export function libraryCode(name: string): readonly Statement[] | undefined {
  const text = OWN.get(name) ?? typedSource(name);
  return text === undefined ? undefined : parsePython(text);
}
