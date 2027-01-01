// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Runs the program of a compile in Node, with a probe at each value that an answer of the analysis makes a
// claim of (`claims.mts`), and reports the claims that a value of the run breaks.
import { createContext, runInContext } from "node:vm";
import { typedOperations } from "../../../src/compiler/typed-operations.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { ts } from "../../../src/ts-api.ts";
import { type Wrap, wrappedSource } from "../wrapped-source.mts";
import type { Answers } from "./answers.mts";
import { birthsOf } from "./births.mts";
import { claimsOf } from "./claims.mts";
import { ownFiles, placeOf } from "./places.mts";
import { HOLDS, type Probe, type Realm, SEE, SEE_FIRST, UNTOLD, type Watch, type Wrong } from "./probes.mts";
import { questionsOf } from "./questions.mts";
import { runSourceOf } from "./run-source.mts";

export interface RunOptions {
  /** What runs after the program, as calls of its exports do. */
  readonly drive: string;
  /** How many values of one probe are checked: all of them where this is left out, which a long loop makes slow. */
  readonly most?: number;
}

export interface RunCheck {
  /** The values that a claim speaks of, and how many of them the run got to. */
  readonly probes: number;
  readonly reached: number;
  /** Of those, the ones where a value could have broken the claim. The others show nothing of it. */
  readonly checked: number;
  /** One line for each place where the run breaks a claim, with how often. */
  readonly wrong: readonly string[];
  /** Where the check itself threw: a failure of this tool, not of the program or of the analysis. */
  readonly errors: readonly string[];
  /** What the program throws, or why it was not run. */
  readonly thrown?: string;
  /** Whether the run was ended at its time limit, so that only a part of it was looked at. */
  readonly stopped: boolean;
}

/** How long a program may run with its probes. */
const MOST_MS = 300_000;
const TIMED_OUT = "ERR_SCRIPT_EXECUTION_TIMEOUT";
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
function around(node: ts.Node, call: string): Wrap {
  const isConstructor = ts.isNewExpression(node.parent) && node.parent.expression === node;
  const [open, close] = isConstructor ? ["(", ")"] : ["", ""];
  return { node, before: `${open}${call}(`, after: `))${close}` };
}

function wrapsOf(watch: Watch, index: number): Wrap[] {
  const { at, read } = watch;
  const text = read && `${SEE}(${index},${read.name});`;
  if (text) return [read.isAfter ? { node: at, before: "", after: `;${text}` } : { node: at, before: text, after: "" }];
  const first = "see" in watch && watch.first ? [around(watch.first, `${SEE_FIRST}(${index},`)] : [];
  return [...first, around(at, `${SEE}(${index},`)];
}

const notRun = (why: string): RunCheck => ({
  probes: 0,
  reached: 0,
  checked: 0,
  wrong: [],
  errors: [],
  thrown: `not run: ${why}`,
  stopped: false,
});

export function checkAnswers(types: KnownTypes, answers: Answers, { drive, most = Infinity }: RunOptions): RunCheck {
  const [file, ...others] = ownFiles(types.sources);
  if (!file || others.length > 0) return notRun(`the program has ${others.length + (file ? 1 : 0)} files of its own`);
  const source = runSourceOf(file);
  if (typeof source === "string") return notRun(source);
  const context = createContext(host());
  const global = runInContext("globalThis", context) as object;
  const builtIns = builtInsOf(global);
  const realm: Realm = {
    ...source,
    builtIn: (path) => builtIns.get(path),
    toObject: runInContext("Object", context) as (value: unknown) => object,
  };
  const births = birthsOf(types, realm);
  const claims = claimsOf(types, answers, births, realm);
  const asked = typedOperations(file).flatMap(({ node, operands }) =>
    questionsOf(types, node, operands).flatMap(claims.of),
  );
  const watches: readonly Watch[] = [...births.recorders, ...asked];
  const seen = watches.map(() => 0);
  /** The values that come with a later one, for each probe: an access in its own key waits further down. */
  const firsts = watches.map((): unknown[] => []);
  const decided = new Set<number>();
  const wrong = new Map<string, number>();
  const errors = new Set<string>();
  const lineOf = ({ at, what }: Wrong): string => `${placeOf(realm.original(at) ?? at, file)}: ${what}`;
  const count = (line: string): void => void wrong.set(line, (wrong.get(line) ?? 0) + 1);

  const look = (index: number, probe: Probe, value: unknown): void => {
    seen[index]!++;
    const said = probe.see(value, probe.first && firsts[index]!.pop());
    if (said === UNTOLD) return;
    decided.add(index);
    if (said === HOLDS) return;
    count(lineOf({ at: probe.at, what: `${realm.textOf(probe.at).replace(/\s+/g, " ").slice(0, 60)} ${said}` }));
  };
  /** What the check throws must not reach the program: it is kept for the result. */
  const see = (index: number, value: unknown): unknown => {
    const watch = watches[index]!;
    try {
      if ("note" in watch) watch.note(value);
      else if (seen[index]! < most) look(index, watch, value);
    } catch (error) {
      errors.add(lineOf({ at: watch.at, what: `the check threw ${String(error)}` }));
    }
    return value;
  };
  const seeFirst = (index: number, value: unknown): unknown => {
    if (seen[index]! < most) firsts[index]!.push(value);
    return value;
  };
  Object.defineProperty(global, SEE, { value: see });
  Object.defineProperty(global, SEE_FIRST, { value: seeFirst });

  const body = `${wrappedSource(source.text, watches.flatMap(wrapsOf))}\n;${drive}`;
  const directive = types.flow.isStrict(file) ? '"use strict";' : "";
  // The names at the top of a module are its own, and those of a script are the global object's.
  const code = source.isModule ? `(function(){${directive}${body}\n})()` : body;
  let thrown: unknown;
  try {
    runInContext(code, context, { filename: file.fileName, timeout: MOST_MS });
  } catch (error) {
    thrown = error;
  }
  try {
    for (const each of [...births.wrong(), ...claims.wrongAtEnd()]) count(lineOf(each));
  } catch (error) {
    errors.add(`after the run: the check threw ${String(error)}`);
  }
  const stopped = (thrown as { code?: unknown } | undefined)?.code === TIMED_OUT;
  const probes = watches.flatMap((watch, index) => ("see" in watch ? [index] : []));
  return {
    probes: probes.length,
    reached: probes.filter((index) => seen[index]! > 0).length,
    checked: decided.size,
    wrong: [...wrong].map(([line, times]) => `${line} (${times} times)`),
    errors: [...errors],
    thrown: thrown === undefined || stopped ? undefined : String(thrown),
    stopped,
  };
}
