// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that are here as Python. */
import { TYPING } from "./typing-names.js";
import { pythonLibrary } from "../../stdlib/generated/python-library.js";
import { ANY } from "./any-code.js";
import type { PythonBody, PythonValue } from "./body.js";
import { DATACLASSES } from "./dataclass-code.js";
import { COUNTERS } from "./counter-code.js";
import { DEQUES } from "./deque-code.js";
import { DICTIONARIES } from "./dictionary-code.js";
import { FORMATS } from "./format-code.js";
import { CACHES, FUNCTOOLS } from "./functools-code.js";
import { HEAPS } from "./heap-code.js";
import { ITERABLES } from "./iterables.js";
import { ITERTOOLS } from "./itertools-code.js";
import { JSON_MODULE } from "./json-code.js";
import { LISTS } from "./list-code.js";
import { MATH } from "./math-code.js";
import { OPERATORS } from "./operator-code.js";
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

/** The name of `deque-code.ts`. */
export const DEQUES_MODULE = "<deques>";

/** The name of `text-code.ts`. */
export const TEXTS_MODULE = "<texts>";

/** The name of `format-code.ts`. */
export const FORMATS_MODULE = "<formats>";

/** The name of `list-code.ts`. */
export const LISTS_MODULE = "<lists>";

/** The name of `heap-code.ts`. */
const HEAPS_MODULE = "<heaps>";

/** The name of `math-code.ts`. */
export const MATH_MODULE = "math";

/** The name of `random-code.ts`. */
export const RANDOM_MODULE = "<random>";

/** The name of `any-code.ts`. */
export const ANY_MODULE = "<any>";

export const DATACLASSES_MODULE = "dataclasses";

export const FUNCTOOLS_MODULE = "functools";

export const COLLECTIONS_MODULE = "collections";

export const ENUM_MODULE = "enum";

export const OPERATOR_MODULE = "operator";

/** The classes, for the names alone: a call of one is translated by itself (`collection-classes.ts`). */
const COLLECTIONS = `
def deque(iterable=(), maxlen=None):
    pass

def defaultdict(default_factory=None, iterable=(), /):
    pass

def Counter(iterable=(), /):
    pass
`;

interface OwnModule {
  readonly code: string;
  /** The numbers that it gives a name. */
  readonly numbers?: ReadonlyMap<string, number>;
  /** Whether its functions take the values of any iterable one after the other, with the calls in `iteration.ts`. */
  readonly usesIterators?: boolean;
  /** Whether its generators are ones in CPython, too, which an exception ends; the iterators that CPython has in C go on. */
  readonly hasGenerators?: boolean;
}

const MATH_NUMBERS = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, inf: Infinity, nan: NaN };

const OWN: ReadonlyMap<string, OwnModule> = new Map<string, OwnModule>([
  [ITERABLES_MODULE, { code: ITERABLES, usesIterators: true }],
  [DICTIONARIES_MODULE, { code: DICTIONARIES + COUNTERS + CACHES }],
  [SETS_MODULE, { code: SETS }],
  [DEQUES_MODULE, { code: DEQUES }],
  [COLLECTIONS_MODULE, { code: COLLECTIONS }],
  [ANY_MODULE, { code: ANY }],
  [RANDOM_MODULE, { code: RANDOM }],
  [MATH_MODULE, { code: MATH, numbers: new Map(Object.entries(MATH_NUMBERS)), usesIterators: true }],
  [LISTS_MODULE, { code: LISTS }],
  [HEAPS_MODULE, { code: HEAPS, usesIterators: true, hasGenerators: true }],
  [FORMATS_MODULE, { code: FORMATS }],
  [TEXTS_MODULE, { code: TEXTS }],
  [DATACLASSES_MODULE, { code: DATACLASSES }],
  [FUNCTOOLS_MODULE, { code: FUNCTOOLS, usesIterators: true }],
  ["itertools", { code: ITERTOOLS, usesIterators: true }],
  ["json", { code: JSON_MODULE }],
  [OPERATOR_MODULE, { code: OPERATORS }],
  ["textwrap", { code: TEXTWRAP_MODULE }],
]);

/** The modules with our own functions in place of some in CPython's files. */
const REPLACED: ReadonlyMap<string, string> = new Map([["heapq.merge", HEAPS_MODULE]]);

/** The module with our own function for `name` of the module `module`; undefined if CPython's is good. */
export const replacedIn = (module: string, name: string): string | undefined => REPLACED.get(`${module}.${name}`);

/** Whether an iterator from the code of `module` goes on after an exception, as those do that CPython has in C. */
export const goesOn = (module: string): boolean => OWN.has(module) && !OWN.get(module)!.hasGenerators;

/** The number that `name` is in the module `module`. */
export const libraryNumber = (module: string, name: string): number | undefined => OWN.get(module)?.numbers?.get(name);

export const usesIterators = (module: string): boolean => !!OWN.get(module)?.usesIterators;

export type InternalCall = (body: PythonBody, args: readonly PythonValue[], at: Node) => PythonValue;

/** What the call `at` of `name` stands for if it is one of `calls`, which only the code of `module` can use. */
export const internalCalls =
  (module: string, calls: Readonly<Record<string, InternalCall>>) =>
  (body: PythonBody, name: string, at: ExpressionOf<"call">): PythonValue | undefined => {
    if (body.module.name !== module || !Object.hasOwn(calls, name)) return undefined;
    const args = at.args.map((arg) => body.value(arg));
    return calls[name]!(body, args, at);
  };

export const isOwnCode = (name: string): boolean => OWN.has(name);

/** Other bundled original sources use the staged evaluator's import machinery. */
const typedSource = (name: string) =>
  ["bisect", "colorsys", "heapq", "random", "string"].includes(name) ? pythonLibrary(name) : undefined;

/** Whether `statement` imports from one of them, whatever files the program has. */
export const isLibrary = ({ module }: ImportedNames): boolean =>
  TYPING.has(module) || OWN.has(module) || typedSource(module) !== undefined;

/** The code of the module `name`; undefined if it is not here. */
export function libraryCode(name: string): readonly Statement[] | undefined {
  const text = OWN.get(name)?.code ?? typedSource(name);
  return text === undefined ? undefined : parsePython(text);
}
