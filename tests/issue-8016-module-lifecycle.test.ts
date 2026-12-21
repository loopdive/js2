// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8016 — a standalone Prepared module whose start-up is deferred (`deferTopLevelInit`, the host calls
// `__module_init`) runs its start-up at most once. Until it has finished, every program export traps; after a start-up
// that threw or trapped, every program export and a second `__module_init` trap. Each case runs on the compiler's
// bytes and again after `wasm-opt -O4`, which may inline the boundary but must keep its state test.
import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { deferredModuleOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
/** What a JavaScript host sees when a closed module answers a call. */
const CLOSED = "RuntimeError: unreachable";

const PROGRAMS = {
  completes: `var counter = 10;
var only = { tag: 1 };
var keep;
export function count(): number { counter = counter + 1; return counter; }
export function remember(): number { keep = only; return 1; }
export function stillSame(): number { return keep === only ? 1 : 0; }
export function twice(x: number): number { return x * 2; }
var seed = twice(21);
export function read(): number { return seed; }
export function deep(n: number): number { return deep(n + 1) + 1; }
`,
  throws: `var Table = { kind: 0 };
var input = null;
function mustHave(x) { return x.length; }
var size = mustHave(input);
Table.kind = 7;
export function kindIsSeven(): number { return Table.kind === 7 ? 1 : 0; }
`,
  traps: `var Table = { kind: 0 };
function f(n) { return f(n + 1) + 1; }
var deep = f(0);
Table.kind = 7;
export function kindIsSeven(): number { return Table.kind === 7 ? 1 : 0; }
`,
};
type Program = keyof typeof PROGRAMS;
type Exports = Record<string, (...args: number[]) => unknown>;

/** What export `name` answers: its value, or the class (and message) of what it threw, so a trap and a throw differ. */
function call(e: Exports, name: string, ...args: number[]): unknown {
  try {
    return e[name]!(...args);
  } catch (error) {
    const kind = (error as object).constructor.name;
    const { message } = error as { message?: unknown };
    return typeof message === "string" ? `${kind}: ${message}` : kind;
  }
}

const builds = {} as Record<Program, readonly (readonly [label: string, binary: Uint8Array])[]>;
beforeAll(async () => {
  for (const program of Object.keys(PROGRAMS) as Program[]) {
    await yieldToRpc();
    const result = await compile(PROGRAMS[program], deferredModuleOptions());
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const optimized = await optimizeBinaryAsync(result.binary, { level: 4 });
    expect(optimized.optimized).toBe(true);
    builds[program] = [
      ["raw", result.binary],
      ["-O4", optimized.binary],
    ];
  }
}, SLOW);

/** A fresh instance of each build of `program`, with its label. */
function instances(program: Program): [string, Exports][] {
  return builds[program].map(([label, binary]) => [
    label,
    new WebAssembly.Instance(new WebAssembly.Module(binary)).exports as Exports,
  ]);
}

describe("#8016 — a deferred standalone start-up runs once, and one that did not finish closes the module", () => {
  it("an export called before __module_init traps; after it, the exports answer (Problem row 1)", () => {
    for (const [label, e] of instances("completes")) {
      // Today the export ran on storage that start-up had not filled: count() returned 1.
      expect(call(e, "count"), label).toBe(CLOSED);
      expect(call(e, "__module_init"), label).toBeUndefined();
      // Start-up called the exported `twice` itself: its own calls do not pass the boundary.
      expect([e.count!(), e.twice!(4), e.read!()], label).toEqual([11, 8, 42]);
    }
  });

  it("a second __module_init returns without running start-up again (Problem row 2)", () => {
    for (const [label, e] of instances("completes")) {
      e.__module_init!();
      expect([e.remember!(), e.stillSame!(), e.count!()], label).toEqual([1, 1, 11]);
      expect(call(e, "__module_init"), label).toBeUndefined();
      // Today the second call re-ran start-up: `only` was a new object (stillSame() 0) and count() started again at 11.
      expect([e.stillSame!(), e.count!()], label).toEqual([1, 12]);
    }
  });

  it("a trap inside an ordinary export call leaves the module open (open question 5)", () => {
    for (const [label, e] of instances("completes")) {
      e.__module_init!();
      expect(call(e, "deep", 0), label).toBe("RangeError: Maximum call stack size exceeded");
      expect([e.count!(), e.read!()], label).toEqual([11, 42]);
    }
  });

  it("a start-up that throws closes every export and a second __module_init (Problem row 3)", () => {
    for (const [label, e] of instances("throws")) {
      expect(call(e, "__module_init"), label).toBe("Exception");
      // Today the export ran on the half-built heap: kindIsSeven() returned 0.
      expect(call(e, "kindIsSeven"), label).toBe(CLOSED);
      expect(call(e, "__module_init"), label).toBe(CLOSED);
      expect(call(e, "kindIsSeven"), label).toBe(CLOSED);
    }
  });

  it("a start-up that traps closes every export and a second __module_init (Problem row 3)", () => {
    for (const [label, e] of instances("traps")) {
      expect(call(e, "__module_init"), label).toBe("RangeError: Maximum call stack size exceeded");
      // Today the export ran on the half-built heap: kindIsSeven() returned 0.
      expect(call(e, "kindIsSeven"), label).toBe(CLOSED);
      expect(call(e, "__module_init"), label).toBe(CLOSED);
    }
  });
});
