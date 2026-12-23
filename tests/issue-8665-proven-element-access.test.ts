// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8665: linear memory tests an index again only where the IR has neither tested nor proven it. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { type ClaimMode, elementAccesses } from "./helpers/element-accesses.js";
import {
  type Backend,
  BACKENDS,
  constant,
  I32,
  INPUT,
  lower,
  nullable,
  outcome,
  run,
} from "./helpers/neutral-programs.js";
import { expected, program, runAll } from "./helpers/number-vector-programs.js";
import { randomBoundsFunction } from "./helpers/random-bounds-program.js";

/** `read` and `store` at the index they are given, in a sequence of two elements. */
const accessing = (inBounds?: true) => (tx: PhysicalModuleReservations) => {
  const { typeIndex: type } = tx.reserveType("pair", { kind: "array", name: "pair", element: I32, mutable: true });
  const pair: NeutralInstr[] = [constant(7), constant(8), { op: "sequence.new_fixed", type, length: 2 }];
  const bodies: Record<string, NeutralInstr[]> = {
    read: [...pair, INPUT, { op: "sequence.get", type, inBounds }],
    store: [
      ...pair,
      { op: "local.tee", index: 1 },
      INPUT,
      constant(9),
      { op: "sequence.set", type, inBounds },
      { op: "local.get", index: 1 },
      constant(0),
      { op: "sequence.get", type },
    ],
  };
  const functions = Object.keys(bodies).map(
    (name) => [name, tx.reserveFunction(name, name, { params: [I32], results: [I32] })] as const,
  );
  tx.freezeReservations();
  for (const [name, reserved] of functions) {
    tx.defineExport(`export:${name}`, name, reserved);
    tx.fillFunction(reserved, { locals: [{ name: "pair", type: nullable(type) }], body: bodies[name]! });
  }
};
const lowered = (backend: Backend, inBounds?: true) =>
  lower(backend, accessing(inBounds)).functions.map(({ name, body }) => [name, JSON.stringify(body)] as const);

describe("#8665 an access to a sequence", () => {
  it.each(BACKENDS)("traps outside without the claim, and answers alike inside: %s", (backend) => {
    const { read, store } = run(backend, accessing());
    expect([0, 1, 2, -1].map((index) => outcome(() => read!(index)))).toEqual([7, 8, "trap", "trap"]);
    expect([0, 1, 2, -1].map((index) => outcome(() => store!(index)))).toEqual([9, 7, "trap", "trap"]);
    const claimed = run(backend, accessing(true));
    expect([claimed.read!(0), claimed.read!(1), claimed.store!(0), claimed.store!(1)]).toEqual([7, 8, 9, 7]);
  });

  it("is tested by linear memory only without the claim", () => {
    const tests = (inBounds?: true) =>
      Object.fromEntries(
        lowered("linear", inBounds).map(([name, body]) => [name, body.split('"i32.le_u"').length - 1]),
      );
    expect(tests()).toMatchObject({ read: 1, store: 2 });
    expect(tests(true)).toMatchObject({ read: 0, store: 1 });
  });

  it("is the same on WasmGC, whose engine tests it anyway", () => {
    expect(lowered("wasmgc", true)).toEqual(lowered("wasmgc"));
  });
});

const FILLED = `const a = []; ${[3, 1, 4, 1, 5].map((element) => `a.push(${element});`).join(" ")}`;
const PROGRAMS: Readonly<Record<string, string>> = {
  "a loop over the length": `${FILLED} let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s;`,
  "a loop that stores": `${FILLED} for (let i = 0; i < a.length; i++) a[i] = i; return a.length;`,
  "a loop that adds to elements": `${FILLED} for (let i = 0; i < a.length; i++) a[i] += 2; return a.length;`,
  "an index that may be outside": `${FILLED} let s = 0; for (let i = 0; i < 12; i++) if (a[i] > 2) s += i; return s;`,
  pop: `${FILLED} const last = a.pop(); return last === undefined ? 0 : last;`,
  map: `${FILLED} return a.map((x) => x + 1).length;`,
  filter: `${FILLED} return a.filter((x) => x > 2).length;`,
  find: `${FILLED} const x = a.find((y) => y > 3); return x === undefined ? 0 : x;`,
  reduce: `${FILLED} return a.reduce((s, x) => s + x);`,
  indexOf: `${FILLED} return a.indexOf(4);`,
  sort: `${FILLED} a.sort((x, y) => x - y); return a.length;`,
};

const INTEGERS = "const a: number[] = []; for (let i = 0; i < 9; i++) a[i] = i;";
/** Functions over arrays that only the ordinary pipeline keeps as vectors. */
const TYPED: Readonly<Record<string, string>> = {
  "a loop over a parameter":
    "(v: number[]): number { let s = 0; for (let i = 0; i < v.length; i++) s += v[i]; return s; }",
  "the elements of a parameter": "(v: number[]): number { let s = 0; for (const x of v) s += x; return s; }",
  "any element of a parameter": "(v: number[], i: number): number { return v[i]; }",
  "any element of a parameter, or undefined": "(v: number[], i: number): any { return v[i]; }",
  "any element of an array of integers": `(n: number): number { ${INTEGERS} return a[n]; }`,
  "any element of an array of integers, or undefined": `(n: number): any { ${INTEGERS} return a[n]; }`,
};

describe("#8665 the IR claims every index it has tested or proven", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, body) => {
    const source = program(body);
    const { result, accesses } = await elementAccesses(() => runAll(source, ["run"], "linear"));
    expect(result.values).toEqual([expected(source)]);
    expect(accesses.claimed).toBeGreaterThan(0);
    expect(accesses.tested).toBe(0);
  });

  it.each(Object.entries(TYPED))("%s", async (_, rest) => {
    const { result, accesses } = await elementAccesses(() =>
      compile(`export function f${rest}`, { target: "standalone" }),
    );
    expect(result.success).toBe(true);
    expect(accesses.claimed).toBeGreaterThan(0);
    expect(accesses.tested).toBe(0);
  });

  it("but not the element a pattern takes from an array of unknown length", async () => {
    const source = "export function head([first, second]: number[]): number { return first + second; }";
    const { result, accesses } = await elementAccesses(() => compile(source, { target: "standalone" }));
    expect(result.success).toBe(true);
    expect(accesses).toEqual({ claimed: 0, tested: 2 });
  });
});

describe("#8665 the claim of the IR", () => {
  const compiled = async (body: string, target: "standalone" | "linear", mode: ClaimMode) =>
    (await elementAccesses(() => runAll(program(body), ["run"], target), mode)).result.binary;

  it.each(["a loop over the length", "a loop that stores"])("reaches linear memory: %s", async (name) => {
    const [claimed, tested] = [
      await compiled(PROGRAMS[name]!, "linear", "ships"),
      await compiled(PROGRAMS[name]!, "linear", "tests"),
    ];
    expect(claimed.length).toBeLessThan(tested.length);
  });

  it("changes nothing on WasmGC", async () => {
    const [claimed, tested] = [
      await compiled(PROGRAMS.sort!, "standalone", "ships"),
      await compiled(PROGRAMS.sort!, "standalone", "tests"),
    ];
    expect(claimed.equals(tested)).toBe(true);
  });
});

const FUNCTIONS_PER_PROGRAM = 8;
const FOUR = "const a = []; a.push(1); a.push(2); a.push(3); a.push(4); let s = 0; let n = 0;";
const TO_THE_LENGTH = "for (let i = 0; i <= a.length; i++) { n = a[i] + 1; s += n === n ? n : 100; } return s;";
const ONE_TOO_FAR: Readonly<Record<string, string>> = {
  "a loop to the length itself": `${FOUR} ${TO_THE_LENGTH}`,
  "a loop to the length itself, with room behind it": `${FOUR} a.pop(); ${TO_THE_LENGTH}`,
  "the index behind the pushes": `${FOUR} n = a[4] + 1; return n === n ? n : 100;`,
};

describe.each([
  { target: "linear", mode: "checked" },
  { target: "linear", mode: "ships" },
  { target: "standalone", mode: "ships" },
] as const)("#8665 around the ends of vectors: %o", ({ target, mode }) => {
  it.each(Object.entries(ONE_TOO_FAR))("%s", async (_, body) => {
    const source = program(body);
    const { result, accesses } = await elementAccesses(() => runAll(source, ["run"], target), mode);
    expect(result.values).toEqual([expected(source)]);
    expect(accesses.claimed).toBeGreaterThan(0);
  });

  it.each([0, 1, 2])("random functions, program %i", async (number) => {
    const names = Array.from({ length: FUNCTIONS_PER_PROGRAM }, (_, i) => `seed${number * FUNCTIONS_PER_PROGRAM + i}`);
    const source = names.map((name) => randomBoundsFunction(name, Number(name.slice(4)))).join("");
    const { result, accesses } = await elementAccesses(() => runAll(source, names, target), mode);
    expect(result.values).toEqual(names.map((name) => expected(source, name)));
    expect(accesses.claimed).toBeGreaterThan(3 * FUNCTIONS_PER_PROGRAM);
  });
});

/** Right only with https://github.com/loopdive/js2/pull/8486: the proof of #3760 lets the counter pass 2^31. */
describe("#8665 a counter that passes 2^31 leaves its loop", () => {
  const steps = [
    [1, 2147483647],
    [9, 2147483639],
    [9, 2147483640],
  ] as const;
  const loop = (start: number, step: number, use: string) =>
    program(`const a = []; for (let k = 0; k < 10; k++) a.push(k + 1); let s = 0; let n = 0;
      for (let i = ${start}; i < a.length; i += ${step}) { ${use} if (++n > 3) break; }
      for (let k = 0; k < 10; k++) s += a[k]; return s * 10 + n;`);
  it.each(steps)("from %i by %i", async (start, step) => {
    for (const use of ["s += a[i];", "a[i] = 100;"]) {
      const source = loop(start, step, use);
      expect((await runAll(source, ["run"], "linear")).values).toEqual([expected(source)]);
    }
  });
});
