// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Runs the program of a compile in Node, with a probe at each value that an answer of the analysis makes a
// claim of (`claims.mts`), and reports the claims that a value of the run breaks.
import { createContext, runInContext } from "node:vm";
import { typedOperations } from "../../../src/compiler/typed-operations.ts";
import { ts } from "../../../src/ts-api.ts";
import { type Wrap, wrappedSource } from "../wrapped-source.mts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { Answers } from "./answers.mts";
import { birthsOf } from "./births.mts";
import { claimsOf } from "./claims.mts";
import { type Probe, type Realm, SEE } from "./probes.mts";
import { questionsOf } from "./questions.mts";
import { ownFile, runSourceOf } from "./run-source.mts";

export interface RunCheck {
  /** How many values the claims look at, and how many of them the run reached. */
  readonly probes: number;
  readonly reached: number;
  /** One line for each place where a value of the run breaks a claim, with how often. */
  readonly wrong: readonly string[];
  /** What the program throws, or why it was not run. */
  readonly thrown?: string;
}

/** How long a program may run with its probes. What it has shown by then counts. */
const MOST_MS = 300_000;
/** How deep the members of the language are looked up before the program can change them: `Intl.Collator.prototype.compare`. */
const PATH_LENGTH = 4;

const quiet = (): undefined => undefined;
/** What the bundles of the benchmarks ask their host for. A program of Octane brings its own. */
const host = (): object => ({
  console: { log: quiet, error: quiet, warn: quiet, info: quiet, debug: quiet },
  process: { argv: [], env: {}, stdout: { write: quiet }, stderr: { write: quiet }, exit: quiet },
});

/** The members of the language by their paths, as the analysis names them. */
function builtInsOf(global: object): ReadonlyMap<string, unknown> {
  const at = new Map<string, unknown>();
  const visit = (holder: object, path: string, depth: number): void => {
    for (const name of Object.getOwnPropertyNames(holder)) {
      const has = Object.getOwnPropertyDescriptor(holder, name)!;
      const member: unknown = "value" in has ? has.value : has.get;
      const memberPath = path ? `${path}.${name}` : name;
      if (at.has(memberPath) || member === global) continue;
      at.set(memberPath, member);
      if (depth > 1 && member !== null && (typeof member === "object" || typeof member === "function"))
        visit(member, memberPath, depth - 1);
    }
  };
  visit(global, "", PATH_LENGTH);
  const typedArray: object = Object.getPrototypeOf((global as { Int8Array: object }).Int8Array);
  at.set("%TypedArray%", typedArray);
  visit(typedArray, "%TypedArray%", PATH_LENGTH - 1);
  return at;
}

/**
 * A call around an expression binds as tightly as the expression where it stands, except as the constructor of `new`.
 * Parentheses everywhere would make a call of what a line before ends with, where that line has no semicolon.
 */
function wrapOf({ at, read }: Probe, index: number): Wrap {
  const isConstructor = ts.isNewExpression(at.parent) && at.parent.expression === at;
  const [open, close] = isConstructor ? ["(", ")"] : ["", ""];
  if (!read) return { node: at, before: `${open}${SEE}(${index},(`, after: `))${close}` };
  const text = `${SEE}(${index},${read.name});`;
  return read.isAfter ? { node: at, before: "", after: `;${text}` } : { node: at, before: text, after: "" };
}

const notRun = (why: string): RunCheck => ({ probes: 0, reached: 0, wrong: [], thrown: `not run: ${why}` });

/** `drive`: what runs after the program, as calls of its exports do. */
export function checkAnswers(types: KnownTypes, answers: Answers, drive: string): RunCheck {
  const file = ownFile(types.sources);
  const source = typeof file === "string" ? file : runSourceOf(file);
  if (typeof file === "string" || typeof source === "string") return notRun(String(source));
  const context = createContext(host());
  const global = runInContext("globalThis", context) as object;
  const builtIns = builtInsOf(global);
  const realm: Realm = {
    ...source,
    builtIn: (path) => builtIns.get(path),
    toObject: runInContext("Object", context) as (value: unknown) => object,
  };
  const births = birthsOf(types, realm);
  const claimsAt = claimsOf(types, answers, births, realm);
  const asked = typedOperations(file).flatMap(({ node, operands }) =>
    questionsOf(types, node, operands).flatMap(claimsAt),
  );
  const probes = [...births.probes, ...asked];
  const reached = new Set<number>();
  const wrong = new Map<string, number>();
  const see = (index: number, value: unknown): unknown => {
    const { at, see: claim } = probes[index]!;
    reached.add(index);
    const broken = claim(value);
    if (broken) {
      const line = `${realm.placeOf(at)}: ${realm.textOf(at).replace(/\s+/g, " ").slice(0, 60)} ${broken}`;
      wrong.set(line, (wrong.get(line) ?? 0) + 1);
    }
    return value;
  };
  Object.defineProperty(global, SEE, { value: see });
  const body = `${wrappedSource(source.text, probes.map(wrapOf))}\n;${drive}`;
  const directive = types.flow.isStrict(file) ? '"use strict";' : "";
  // The names at the top of a module are its own, and those of a script are the global object's.
  const code = source.isModule ? `(function(){${directive}${body}\n})()` : body;
  let thrown: unknown;
  try {
    runInContext(code, context, { filename: file.fileName, timeout: MOST_MS });
  } catch (error) {
    thrown = error;
  }
  return {
    probes: probes.length,
    reached: reached.size,
    wrong: [...[...wrong].map(([line, times]) => `${line} (${times} times)`), ...births.wrong()],
    thrown: thrown === undefined ? undefined : String(thrown),
  };
}
