// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8536) Programs that work on arrays, run by a backend and by JavaScript, and compared call by call.
import { runInNewContext } from "node:vm";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkTarget,
  typedEntryProgram,
} from "../../src/benchmarks/prepared-compile.js";
import { type Exports, instantiate } from "./neutral-programs.js";
import { yieldToRpc } from "./prepared-compile-after-rpc.js";

/** Whether an array has an element `i`. `in` with a key that is not in the source text traps when nothing is there. */
export const BY_IN = `
  function isIn(a, i) {
    switch (i) {
${Array.from({ length: 12 }, (_, i) => `      case ${i}: return ${i} in a;`).join("\n")}
    }
    return a.hasOwnProperty(i);
  }`;
/** The same for a program that uses array methods or `Object` as values: there `in` with any index traps. */
export const BY_OWN = `
  function isIn(a, i) { return a.hasOwnProperty(i); }`;

/**
 * What every program goes on with. `show` writes down all a program can ask of a value: the kind, the length, the own
 * keys in their order with their attributes, then each element as a read answers it (`-` where `isIn` says there is
 * none), then the keys of `for..in`. `shifted`, `unshifted` and `spliced` (with one new element) do the work of `shift`,
 * `unshift` and `splice` step by step.
 */
const PRELUDE = `
  function show(value, around) {
    if (typeof value === "string") return "'" + value + "'";
    if (typeof value === "number") return value === 0 && 1 / value < 0 ? "-0" : "" + value;
    if (typeof value === "function") return "function";
    if (value === null || typeof value !== "object") return "" + value;
    let depth = 0;
    for (let at = around; at; at = at.next) {
      if (at.value === value) return "^" + depth;
      depth = depth + 1;
    }
    const within = { value: value, next: around };
    const isArray = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    const names = Object.getOwnPropertyNames(value);
    let text = isArray ? "[" + value.length : "{";
    if (!Object.isExtensible(value)) text = text + "!";
    if (prototype !== (isArray ? Array.prototype : Object.prototype)) text = text + (prototype === null ? "~null" : "~");
    text = text + "|";
    for (let i = 0; i < names.length; i++) {
      const own = Object.getOwnPropertyDescriptor(value, names[i]);
      text = text + names[i] + (own.enumerable ? "" : "-e") + (own.configurable ? "" : "-c");
      if (own.get || own.set) text = text + (own.get ? "-get" : "") + (own.set ? "-set" : "") + ",";
      else text = text + (own.writable ? ":" : "-w:") + show(own.value, within) + ",";
    }
    if (isArray && value.length < 100) {
      text = text + "|";
      for (let i = 0; i <= value.length; i++) text = text + (isIn(value, i) ? "" : "-") + show(value[i], within) + ",";
    }
    text = text + "|";
    for (const key in value) text = text + key + ",";
    return text + (isArray ? "]" : "}");
  }
  function thrown(error) { return error && typeof error.name === "string" ? error.name : show(error); }
  function tried(work) { try { return show(work()); } catch (error) { return "throws " + thrown(error); } }
  function places(a, each, from) { return [a.indexOf(each, from), a.lastIndexOf(each, from), a.includes(each, from)]; }
  function listed(a) { return Array.from(a); }
  function move(a, from, b, to) { if (a.hasOwnProperty(from)) b[to] = a[from]; else delete b[to]; }
  function shifted(a) {
    const length = a.length, first = a[0];
    for (let i = 1; i < length; i++) move(a, i, a, i - 1);
    if (length > 0) delete a[length - 1];
    a.length = length > 0 ? length - 1 : 0;
    return first;
  }
  function unshifted(a, value) {
    for (let i = a.length; i > 0; i--) move(a, i - 1, a, i);
    a[0] = value;
    return a.length;
  }
  function spliced(a, start, count, value) {
    const removed = a.slice(start, start + count), rest = a.slice(start + count);
    a.length = start;
    a.push(value);
    for (let i = 0; i < rest.length; i++) move(rest, i, a, start + 1 + i);
    return removed;
  }
  const shown = { text: "" };
  function letter(n) { return shown.text.charCodeAt(n); }
`;

/** A program under test: a new instance of it as the backend compiled it, and as JavaScript runs it. */
export interface ArrayProgram {
  readonly compiled: () => Exports;
  readonly expected: () => Exports;
  /** What the compiler does not support and a trapped instance ran into. */
  readonly unsupported: (trapped: Exports) => string;
}

/**
 * Compiles `source`, which has the `isIn` of its choice, with the prelude. Each of `names` is a function of two numbers
 * that leaves its answer in `shown.text`. JavaScript runs it in a realm of its own, so a program may change the
 * prototypes.
 */
export async function arrayProgram(
  source: string,
  names: readonly string[],
  target: PreparedBenchmarkTarget,
): Promise<ArrayProgram> {
  const all = `${PRELUDE}${source}`;
  await yieldToRpc();
  const built = await compilePreparedBenchmark(
    typedEntryProgram(`${all}\nexport { ${names.join(", ")}, letter };`, [
      ...names.map((name) => ({ name, arity: 2 })),
      { name: "letter", arity: 1 },
    ]),
    { target },
  );
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  const strict = `"use strict"; (function () { ${all}\nreturn { ${names.join(", ")}, letter }; })()`;
  return {
    compiled: () => instantiate(built.binary),
    expected: () => runInNewContext(strict) as Exports,
    unsupported: ({ __js_value_unsupported_site: site }) =>
      built.abortSites[(site as unknown as WebAssembly.Global).value]?.detail ?? "",
  };
}

/** One call of a program's function. */
export interface Call {
  readonly name: string;
  readonly n: number;
  readonly m: number;
}

/** What a call leaves in `shown.text`, or the trap or the exception that ended it. */
export function answer(exports: Exports, { name, n, m }: Call): string {
  try {
    exports[name]!(n, m);
    const codes: number[] = [];
    for (let i = 0; ; i++) {
      const code = Number(exports.letter!(i));
      if (Number.isNaN(code)) return String.fromCharCode(...codes);
      codes.push(code);
    }
  } catch (error) {
    return `ends with ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The first call of `calls` whose answers differ. */
function firstDifference(program: ArrayProgram, calls: readonly Call[]) {
  const [compiled, expected] = [program.compiled(), program.expected()];
  for (const [index, call] of calls.entries()) {
    const [actual, wanted] = [answer(compiled, call), answer(expected, call)];
    if (actual !== wanted) return { index, actual, wanted, unsupported: program.unsupported(compiled) };
  }
  return undefined;
}

/** `items` without all that can go while `differs` still holds: ever smaller pieces are cut away. */
function shrink<T>(items: readonly T[], differs: (items: readonly T[]) => boolean): readonly T[] {
  let kept = items;
  for (let size = kept.length >> 1; size > 0; size >>= 1) {
    for (let start = 0; start < kept.length; ) {
      const without = kept.filter((_, index) => index < start || index >= start + size);
      if (differs(without)) kept = without;
      else start += size;
    }
  }
  return kept;
}

/** The fewest of `calls` after which the answers still differ, with these answers. */
export function smallestDifference(program: ArrayProgram, calls: readonly Call[]) {
  const difference = firstDifference(program, calls);
  if (difference === undefined) return undefined;
  const fewest = shrink(calls.slice(0, difference.index + 1), (some) => firstDifference(program, some) !== undefined);
  return {
    calls: fewest.map(({ name, n, m }) => `${name}(${n}, ${m})`).join("; "),
    ...firstDifference(program, fewest)!,
  };
}

/** A repeatable sequence of numbers: each call answers one below `limit`. */
export function randomNumbers(seed: number): (limit: number) => number {
  let state = (seed % 0x7ffffffe) + 1;
  return (limit) => (state = (state * 48271) % 0x7fffffff) % limit;
}

/**
 * Calls of some of `names`, often of the first. A round has every second to every eighth name, so that some rounds go
 * without what makes all arrays unusual.
 */
export function randomCalls(next: (limit: number) => number, names: readonly string[], length: number): Call[] {
  const share = 2 + next(7);
  const some = names.filter((_, index) => index === 0 || next(share) === 0);
  return Array.from({ length }, () => ({
    name: next(6) === 0 ? some[0]! : some[next(some.length)]!,
    n: next(1000),
    m: next(1000),
  }));
}
