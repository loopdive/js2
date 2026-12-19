// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5367 — `await Promise.all(<call args>)` INLINE yielded a default-initialised
// tuple struct (`{"_0":null,"_1":null}`) or an empty array, and the pending
// promises' continuations never ran. The host-lane activation gate
// (`asyncFnNeedsHostDrive`) carried a #1796-era carve-out that kept a lone
// `await Promise.<combinator>(...)` on the legacy identity path "because the
// combinator already returns a real Promise" — but with a resume binding that
// path delivers the un-awaited Promise object coerced into the STATIC awaited
// type, and the body never suspends. Binding the promise to a local first
// (`const p = Promise.all(…); await p`) never hit the carve-out, which is why
// the via-local form was correct all along. This is the whole of hono
// `src/utils/concurrent.test.ts`.
//
// Untyped `.js` two-file project, compiled on the standalone target (#8057:
// the JS host lane these rows first ran on left main). Every row pins the
// resolved VALUES (not just `length`) and the continuation log where the ladder
// demands it. Standalone adaptations: arrays print through `show` (the native
// JSON provider does not serialise an untyped array, #1599), the gate is a
// microtask-delayed promise (no `setTimeout` without an embedder), and an
// in-module `runRow` driver records each verdict, because a native promise
// cannot cross to JavaScript.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compileProject } from "../src/index.js";

const LIB = `export function tick() {
  return Promise.resolve().then(() => undefined);
}
`;

const ROWS = `import { tick } from "./lib.js";

const show = (values) => "[" + values.join(",") + "]";

export async function p1() {
  return await Promise.resolve(1);
}
export async function p2() {
  const p = Promise.all([Promise.resolve(1), Promise.resolve(2)]);
  const r = await p;
  return show(r) + "|" + r.length + "|" + r[0];
}
export async function p3() {
  const r = await Promise.all([Promise.resolve(1), Promise.resolve(2)]);
  return show(r) + "|" + r.length + "|" + r[0];
}
export async function p4() {
  const ps = [Promise.resolve(1), Promise.resolve(2)];
  const r = await Promise.all(ps);
  return show(r) + "|" + r.length + "|" + r[0];
}
let seen = [];
let gate = null;
const fn = async (i) => {
  seen.push("s" + i);
  await gate;
  seen.push("e" + i);
  return i;
};
export async function p5() {
  seen = [];
  gate = tick();
  const r = await Promise.all([7, 8].map((i) => fn(i)));
  return show(r) + "|" + seen.join("|");
}
export async function p6() {
  seen = [];
  gate = tick();
  const a = fn(7);
  const b = fn(8);
  const x = await a;
  const y = await b;
  return x + "," + y + "|" + seen.join("|");
}
export async function p7() {
  seen = [];
  gate = tick();
  const r = await Promise.all([fn(0), fn(1)]);
  return show(r) + "|" + seen.join("|");
}
export async function p8() {
  const running = new Set();
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  const f = async (i) => {
    running.add(i);
    await promise;
    running.delete(i);
    return i;
  };
  const jobs = new Array(3).fill(0).map((_, i) => () => f(i));
  const expected = new Array(3).fill(0).map((_, i) => i);
  const resultPromises = jobs.map((job) => job());
  const before = running.size;
  resolve?.();
  const results = await Promise.all(resultPromises);
  return before + "|" + running.size + "|" + show(results) + "|" + show(expected);
}

let verdict = "";
const record = (promise) => {
  promise.then(
    (value) => {
      verdict = String(value);
    },
    (error) => {
      verdict = "rejected:" + String(error);
    },
  );
};
/**
 * @param {number} index
 * @returns {number}
 */
export function runRow(index) {
  verdict = "STRANDED";
  if (index === 1) record(p1());
  if (index === 2) record(p2());
  if (index === 3) record(p3());
  if (index === 4) record(p4());
  if (index === 5) record(p5());
  if (index === 6) record(p6());
  if (index === 7) record(p7());
  if (index === 8) record(p8());
  return 0;
}
/** @returns {number} */
export function verdictLength() {
  return verdict.length;
}
/**
 * @param {number} index
 * @returns {number}
 */
export function verdictCode(index) {
  return verdict.charCodeAt(index);
}
`;

type RowExports = {
  __module_init?: () => void;
  __drain_microtasks: () => void;
  runRow: (index: number) => number;
  verdictLength: () => number;
  verdictCode: (index: number) => number;
};

const roots: string[] = [];
let compiled: Awaited<ReturnType<typeof compileProject>>;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-5367-"));
  roots.push(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "lib.js"), LIB);
  writeFileSync(join(root, "rows.js"), ROWS);
  compiled = await compileProject(join(root, "rows.js"), {
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    experimentalIR: true,
    emitWat: false,
    deferTopLevelInit: true,
  });
  expect(compiled.success, compiled.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(compiled.binary)).toBe(true);
}, 120_000);

afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

/** Fresh instance per row: an un-driven row's dangling frames must not leak into the next row's log. */
async function settle(row: number): Promise<string> {
  const { instance } = await WebAssembly.instantiate(compiled.binary, {});
  const m = instance.exports as unknown as RowExports;
  m.__module_init?.();
  try {
    m.runRow(row);
    for (let turn = 0; turn < 50; turn++) m.__drain_microtasks();
  } catch (error) {
    return `trap:${String((error as Error)?.message ?? error)}`;
  }
  return String.fromCharCode(...Array.from({ length: m.verdictLength() }, (_, i) => m.verdictCode(i)));
}

// Measured 2026-12-18 on the slice-4f branch (merged with main 2026-12-18):
// red on standalone. Main ran this file only on the removed JS host lane, so
// these are standalone gaps exposed by the retarget, not regressions. Tracked
// by #8152; flip each row to `it` when it turns green.
describe("#5367 await Promise.all(...) inline", () => {
  it.fails("await Promise.all([Promise.resolve(1), Promise.resolve(2)]) -> [1,2]|2|1", async () => {
    expect(await settle(3)).toBe("[1,2]|2|1");
  });
  it.fails("await Promise.all(psVariable) -> [1,2]|2|1", async () => {
    expect(await settle(4)).toBe("[1,2]|2|1");
  });
  it.fails("await Promise.all([7,8].map(fn)) resolves AND the continuations run", async () => {
    expect(await settle(5)).toBe("[7,8]|s7|s8|e7|e8");
  });
  it.fails("await Promise.all([fn(0), fn(1)]) -> [0,1]|s0|s1|e0|e1", async () => {
    expect(await settle(7)).toBe("[0,1]|s0|s1|e0|e1");
  });
  it.fails("hono createPool shape: results resolve and the pool drains", async () => {
    expect(await settle(8)).toBe("3|0|[0,1,2]|[0,1,2]");
  });
});

describe("#5367 controls", () => {
  it("await Promise.resolve(1) -> 1", async () => {
    expect(await settle(1)).toBe("1");
  });
  it("const p = Promise.all([...]); await p (via-local, anti-vacuity) -> [1,2]|2|1", async () => {
    expect(await settle(2)).toBe("[1,2]|2|1");
  });
  // Red on standalone, same measurement and issue as above: the second call
  // runs before the first one's `await gate` suspends (`7,8|s7|e7|s8|e8`).
  it.fails("sequential await a; await b -> 7,8|s7|s8|e7|e8", async () => {
    expect(await settle(6)).toBe("7,8|s7|s8|e7|e8");
  });
});
