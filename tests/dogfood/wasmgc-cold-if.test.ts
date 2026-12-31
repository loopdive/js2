// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readBranchHints } from "../../src/emit/branch-hint-section.js";
import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import {
  applyWasmBranchContexts,
  applyWasmBranchProfile,
  inspectWasmCode,
  trainWasmBranchContexts,
  type WasmBranchProfile,
} from "../../src/emit/branch-hints.js";
import { readFileSync } from "node:fs";
import { emitBinary } from "../../src/emit/binary.js";
import { createEmptyModule, type Instr } from "../../src/ir/types.js";
import {
  externalAcornWorkloads,
  recordExternalAcornProfile,
  recordBranchProfile,
  recordIfEdges,
  coldRegionProfile,
  withBranchHints,
} from "./wasmgc-cold-if.js";

// Small independent byte fixture: the target has a different direct-call
// index and a trapping start, so evaluating it during remapping would fail.
function fixture(target = false, duplicate = false, constant = 4) {
  const vec = (a: number[]) => [a.length, ...a];
  const text = (s: string) => vec([...Buffer.from(s)]);
  const section = (id: number, payload: number[]) => [id, ...vec(payload)];
  const callee = target ? 1 : 0;
  const name = target ? "__helper_27" : "__helper_3";
  const names = [...(target ? ["start"] : []), "leaf", name, ...(duplicate ? ["__helper_92"] : [])];
  // One local, an outer nonzero if and nested false if. Neither the i32
  // literal 4 nor a call index is an if opcode.
  const body = [1, 1, 0x7f, 0x41, 4, 4, 0x7f, 0x41, 0, 4, 0x7f, 0x41, 2, 5, 0x10, callee, 11, 5, 0x41, 1, 11, 11];
  const bodies = [...(target ? [[0, 0, 11]] : []), [0, 0x41, constant, 11], body, ...(duplicate ? [body] : [])];
  const bytes = Uint8Array.from([
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    ...section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 0, 0]),
    ...section(3, [names.length, ...names.map((n) => Number(n === "start"))]),
    ...section(7, [1, ...text("run"), 0, callee + 1]),
    ...(target ? section(8, [0]) : []),
    ...section(10, [bodies.length, ...bodies.flatMap(vec)]),
    ...section(0, [...text("name"), ...section(1, [names.length, ...names.flatMap((n, i) => [i, ...text(n)])])]),
  ]);
  return { bytes, name, hash: createHash("sha256").update(Uint8Array.from(body)).digest("hex") };
}
const run = (e: WebAssembly.Exports) => {
  for (let i = 0; i < 32; i++) expect((e.run as CallableFunction)()).toBe(4);
};
const train = fixture(),
  target = fixture(true);
const rows = recordIfEdges(train.bytes, [run, run], (e) => (e.run as CallableFunction)());

it("records cold/warm pairs, counts nested occurrences and binds to the exact new body", () => {
  expect(rows[0]?.bodySha256).toBe(train.hash);
  expect(train.hash).not.toBe(target.hash);
  const hits = [33, 32, 33, 32],
    none = [0, 0, 0, 0];
  expect(coldRegionProfile(train.bytes, target.bytes, rows)).toEqual({
    schema: "wasmgc-cold-if-v1",
    functions: [
      {
        name: target.name,
        bodySha256: target.hash,
        sites: [
          { ifIndex: 0, thenHits: hits, elseHits: none },
          { ifIndex: 1, thenHits: none, elseHits: hits },
        ],
      },
    ],
  });
});

it("rejects ambiguous normalized names in either module and changed direct callees", () => {
  const duplicate = fixture(false, true);
  expect(coldRegionProfile(duplicate.bytes, target.bytes, rows).functions).toEqual([]);
  for (const other of [fixture(true, true), fixture(true, false, 7)])
    expect(coldRegionProfile(train.bytes, other.bytes, rows).functions).toEqual([]);
});
// A generated clone and a caller with identical control flow across links.
// The start function relocates both original and clone in the second module.
function contextFixture(target: boolean, original = "leaf", constant = 4, duplicate = false) {
  const vec = (a: number[]) => [a.length, ...a];
  const text = (s: string) => vec([...Buffer.from(s)]);
  const section = (id: number, payload: number[]) => [id, ...vec(payload)];
  const j = Number(target);
  const clone = (i: number) => `__reference_context_${j}_${i}`;
  const names = [...(target ? ["start"] : []), original, clone(j + 1), "caller", ...(duplicate ? [clone(j + 3)] : [])];
  const branch = (op: number, value: number) => [0, 0x41, 1, 4, 0x7f, op, value, 5, 0x41, 0, 11, 11];
  const body = branch(0x41, constant);
  const bodies = [
    ...(target ? [[0, 0, 11]] : []),
    [0, 0x41, 4, 11],
    body,
    branch(0x10, j + 1),
    ...(duplicate ? [body] : []),
  ];
  return Uint8Array.from([
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    ...section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 0, 0]),
    ...section(3, [names.length, ...names.map((n) => Number(n === "start"))]),
    ...section(7, [1, ...text("run"), 0, j + 2]),
    ...(target ? section(8, [0]) : []),
    ...section(10, [bodies.length, ...bodies.flatMap(vec)]),
    ...section(0, [...text("name"), ...section(1, [names.length, ...names.flatMap((n, i) => [i, ...text(n)])])]),
  ]);
}

it("relocates both reference-context indices for clones and their direct callers", () => {
  const source = contextFixture(false);
  const samples = recordIfEdges(source, [run, run]);
  const mapped = (bytes: Uint8Array) => coldRegionProfile(source, bytes, samples).functions.map((f) => f.name);
  expect(mapped(contextFixture(true))).toEqual(["__reference_context_1_2", "caller"]);
  expect(mapped(contextFixture(true, "changed"))).toEqual([]);
  expect(mapped(contextFixture(true, "leaf", 7))).toEqual([]);
});

it("rejects ambiguous reference-context clones on either side", () => {
  const source = contextFixture(false);
  const samples = recordIfEdges(source, [run, run]);
  for (const duplicate of [true, false]) {
    const a = contextFixture(false, "leaf", 4, duplicate);
    const b = contextFixture(true, "leaf", 4, !duplicate);
    expect(coldRegionProfile(a, b, samples).functions).toEqual([]);
  }
});

it("requires complete paired counts and a consistently cold arm in every lane", () => {
  const source = rows[0]!;
  const remap = (row: typeof source) => coldRegionProfile(train.bytes, target.bytes, [row]);
  expect(() => remap({ ...source, bodySha256: target.hash })).toThrow(/stale/);
  expect(() => remap({ ...source, edges: [] })).toThrow();
  const data = structuredClone(source);
  data.edges[0]!.otherwise[1] = 1;
  data.edges[1]!.otherwise[3] = 31;
  expect(remap(data).functions).toEqual([]);
  data.edges[1]!.then.pop();
  expect(() => remap(data)).toThrow(/invalid counts/);
});

// Prefix with locals and GC sub-opcodes. The target shifts both body offsets
// via a wider signed literal and function indices via a trapping start.
function branchFixture(target = false, names = ["first", "second"], sub = 29, custom?: number[]) {
  const vec = (a: number[]) => [a.length, ...a];
  const text = (s: string) => vec([...Buffer.from(s)]);
  const section = (id: number, payload: number[]) => [id, ...vec(payload)];
  const j = Number(target);
  const functions = target ? ["start", ...names] : names;
  const body = custom
    ? [1, 1, 0x7f, ...custom, 11]
    : [
        1,
        1,
        0x7f,
        0x41,
        ...(target ? [0xc0, 0] : [4]),
        0xfb,
        28,
        0xfb,
        sub,
        0x1a,
        0x20,
        0,
        4,
        0x40,
        11,
        2,
        0x40,
        0x20,
        0,
        0x45,
        13,
        0,
        11,
        11,
      ];
  const head = [
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    ...section(1, [2, 0x60, 1, 0x7f, 0, 0x60, 0, 0]),
    ...section(3, [functions.length, ...functions.map((_, i) => Number(i < j))]),
    ...section(7, [names.length, ...names.flatMap((_, i) => [...text(i ? "two" : "one"), 0, j + i])]),
    ...(target ? section(8, [0]) : []),
  ];
  const executable = section(10, [
    functions.length,
    ...(target ? vec([0, 0, 11]) : []),
    ...names.flatMap(() => vec(body)),
  ]);
  const code = [
    ...executable,
    ...section(0, [
      ...text("name"),
      ...section(1, [functions.length, ...functions.flatMap((n, i) => [i, ...text(n)])]),
    ]),
  ];
  return {
    bytes: Uint8Array.from([...head, ...code]),
    head,
    code,
    stripped: Uint8Array.from([...head, ...executable]),
  };
}

const lane =
  (hits: number, total = 40) =>
  (e: WebAssembly.Exports) => {
    for (let i = 0; i < total; i++) {
      (e.one as CallableFunction)(Number(i < hits));
      (e.two as CallableFunction)(Number(i >= hits));
    }
  };
const paired = [lane(38), lane(32, 32)];
const training = branchFixture(),
  evaluation = branchFixture(true);
it("inserts only sorted if and br_if hints before code with offsets relative to the target locals", () => {
  const { bytes, hints, functions } = withBranchHints(training.bytes, evaluation.bytes, paired);
  expect([hints, functions]).toEqual([4, 2]);
  const tag = Buffer.from("metadata.code.branch_hint");
  const payload = [2, 1, 2, 13, 1, 1, 21, 1, 0, 2, 2, 13, 1, 0, 21, 1, 1];
  expect([...bytes]).toEqual([
    ...evaluation.head,
    0,
    tag.length + 1 + payload.length,
    tag.length,
    ...tag,
    ...payload,
    ...evaluation.code,
  ]);
  // Hints that are already in the module, static or trained, make room for the new ones.
  expect([...withBranchHints(training.bytes, bytes, paired).bytes]).toEqual([...bytes]);
});

it("requires every lane to have 32 observations and 95% agreement, including the last warm call", () => {
  for (const bad of [lane(31, 31), lane(37), lane(0)]) {
    let count = 0;
    const final = (e: WebAssembly.Exports) => (count++ ? bad : paired[0]!)(e);
    expect(withBranchHints(training.bytes, evaluation.bytes, [paired[0]!, final]).hints).toBe(0);
  }
});

it("requires unique exact names plus full opcode streams on both sides", () => {
  const duplicates = branchFixture(false, ["first", "first"]).bytes;
  for (const other of [
    duplicates,
    branchFixture(true, ["new", "other"]).bytes,
    branchFixture(true, undefined, 30).bytes,
  ]) {
    expect(withBranchHints(training.bytes, other, paired).hints).toBe(0);
  }
  expect(withBranchHints(duplicates, evaluation.bytes, paired).hints).toBe(0);
});

const pad = Array<number>(8).fill(1); // nop
const site = (local: number) => [0x20, local, 4, 0x40, 11];
function partial(ops: number[], target = false, names?: string[]) {
  return branchFixture(target, names, 29, ops).bytes;
}
it("matches a clipped window in a changed function only under a unique exact name and matching GC sub-opcodes", () => {
  const body = (sub: number) => [0x41, 4, 0xfb, 28, 0xfb, sub, 0x1a, ...site(0), ...pad, 1];
  const train = partial(body(29)),
    changed = [...body(29), 1];
  expect(withBranchHints(train, partial(changed, true), paired).hints).toBe(2);
  expect(withBranchHints(train, partial([...body(30), 1], true), paired).hints).toBe(0);
  expect(withBranchHints(train, partial(changed, true, ["third", "fourth"]), paired).hints).toBe(0);
  const names = ["first", "first"];
  expect(withBranchHints(train, partial(changed, true, names), paired).hints).toBe(0);
  expect(withBranchHints(partial(body(29), false, names), partial(changed, true), paired).hints).toBe(0);
});
it("requires all matching windows to agree, including an unexecuted source edge", () => {
  const target = partial([...pad, ...site(0), ...pad], true);
  const both = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 32; i++) {
      (e.one as CallableFunction)(1);
      (e.two as CallableFunction)(1);
    }
  };
  const count = (ops: number[]) => withBranchHints(partial(ops), target, [both, both]).hints;
  expect(count([...pad, ...site(0), ...pad, ...site(0), ...pad])).toBe(2);
  expect(count([...pad, ...site(0), ...pad, ...site(1), ...pad])).toBe(0);
  expect(count([...pad, ...site(0), ...pad, 0x20, 1, 4, 0x40, ...pad, ...site(0), ...pad, 11])).toBe(0);
});
it("prefers exact streams and longer matches even when shorter contexts conflict", () => {
  const body = [...pad, ...pad, ...site(0), ...pad, ...pad, ...site(1), ...pad];
  const train = partial(body);
  const both = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 32; i++) {
      (e.one as CallableFunction)(1);
      (e.two as CallableFunction)(1);
    }
  };
  expect(withBranchHints(train, partial(body, true), [both, both]).hints).toBe(4);
  expect(withBranchHints(train, partial([...pad, ...pad, ...site(0), ...pad, ...pad], true), [both, both]).hints).toBe(
    2,
  );
});

it("round-trips an opt-in profile without a training binary or executing the evaluation start", () => {
  const profile: WasmBranchProfile = JSON.parse(JSON.stringify(recordBranchProfile(training.bytes, paired)));
  const result = applyWasmBranchProfile(evaluation.bytes, profile);
  expect(result.hints).toBe(4);
  expect(result.functions).toBe(2);
  expect(Buffer.from(result.binary)).toEqual(withBranchHints(training.bytes, evaluation.bytes, paired).bytes);
  const none = recordBranchProfile(training.bytes, [lane(16), lane(16)]);
  expect(none.functions[0]?.directions).toEqual([null, null]);
  for (const sample of [
    none,
    { ...profile, functions: profile.functions.map((f) => ({ ...f, name: "absent-" + f.name })) },
  ]) {
    const unchanged = applyWasmBranchProfile(evaluation.bytes, sample);
    expect(unchanged.binary).toBe(evaluation.bytes);
    expect(unchanged.hints).toBe(0);
    expect(unchanged.functions).toBe(0);
  }
});
it("trains on a module that already carries hints", () => {
  const profile = recordBranchProfile(training.bytes, paired);
  const hinted = applyWasmBranchProfile(training.bytes, profile);
  expect(hinted.hints).toBeGreaterThan(0);
  expect(recordBranchProfile(hinted.binary, paired)).toEqual(profile);
});
it("rejects malformed, duplicate or unsupported profiles before writing metadata", () => {
  const profile = recordBranchProfile(training.bytes, paired);
  const row = profile.functions[0]!;
  for (const invalid of [
    null,
    {},
    { ...profile, schema: "other" },
    { ...profile, functions: [row, row] },
    ...[
      null,
      { ...row, name: "" },
      { ...row, opcodes: [11, 11], directions: [] },
      { ...row, opcodes: [253, 11], directions: [] },
      { ...row, opcodes: [4, 11], directions: [1] },
      { ...row, directions: [1] },
      { ...row, directions: [0, -1] },
      { ...row, directions: [1, true] },
    ].map((bad) => ({ ...profile, functions: [bad] })),
  ])
    expect(() => applyWasmBranchProfile(evaluation.bytes, invalid as WasmBranchProfile)).toThrow(/branch profile/);
  const missingNames = evaluation.bytes.slice(0, evaluation.head.length + 2 + evaluation.code[1]!);
  expect(() => applyWasmBranchProfile(missingNames, profile)).toThrow(/name section/);
});

function contextSamples(
  opcodes: readonly number[],
  directions: ReadonlyArray<WasmBranchProfile["functions"][number]["directions"]>,
): WasmBranchProfile {
  return {
    schema: "wasmgc-branch-hints-v1",
    functions: directions.map((bits, i) => ({ name: `sample-${i}`, opcodes, directions: bits })),
  };
}

it("requires a unique stripped target before transferring a whole function", () => {
  const { opcodes } = inspectWasmCode(training.bytes).functions[0]!;
  const sample = contextSamples(opcodes, [[1, 0]]);
  const profile = trainWasmBranchContexts(sample, { matchFunctions: true });
  expect(applyWasmBranchContexts(evaluation.stripped, profile).hints).toBe(0);
  // A wider constant shifts both sites by one byte in the target. Its start function traps.
  const target = branchFixture(true, ["single"]);
  const { binary } = applyWasmBranchContexts(target.stripped, profile);
  expect(readBranchHints(new WebAssembly.Module(binary as BufferSource)).get(1)).toEqual([
    { offset: 13, usually: 1 },
    { offset: 21, usually: 0 },
  ]);
});

it("adds aggregate if and br_if hints to stripped code without executing start or changing code bytes", () => {
  const { opcodes } = inspectWasmCode(training.bytes).functions[0]!;
  const profile = trainWasmBranchContexts(
    contextSamples(
      opcodes,
      Array.from({ length: 4 }, () => [1, 0]),
    ),
  );
  const { stripped, head } = evaluation;
  const result = applyWasmBranchContexts(stripped, profile);
  expect([result.hints, result.functions]).toEqual([4, 2]);
  expect(WebAssembly.validate(Uint8Array.from(result.binary))).toBe(true);
  expect(result.binary.slice(0, head.length)).toEqual(stripped.slice(0, head.length));
  expect(result.binary.slice(-(stripped.length - head.length))).toEqual(stripped.slice(head.length));
  expect(() => applyWasmBranchContexts(result.binary, profile)).toThrow(/already present/);
  expect(() => applyWasmBranchContexts(evaluation.bytes, profile)).toThrow(/without a name section/);
});

it("ignores unobserved directions and requires four distinct votes and 90 percent agreement", () => {
  const { opcodes } = inspectWasmCode(training.bytes).functions[0]!;
  const predict = (votes: ReadonlyArray<0 | 1 | null>) =>
    applyWasmBranchContexts(
      evaluation.stripped,
      trainWasmBranchContexts(
        contextSamples(
          opcodes,
          votes.map((bit) => [bit, null]),
        ),
      ),
    );
  expect(predict([1, 1, 1, null, null]).binary).toBe(evaluation.stripped);
  expect(predict([1, 1, 1, 1, null]).hints).toBe(2);
  expect(predict([0, ...Array<1>(8).fill(1)]).hints).toBe(0);
  expect(predict([0, ...Array<1>(9).fill(1)]).hints).toBe(2);
});

it("abstains when the longest qualified context conflicts even if the shorter context agrees", () => {
  const target = branchFixture(true, undefined, 29, [...Array<number>(12).fill(1), ...site(0), ...pad]);
  const { opcodes } = inspectWasmCode(target.bytes).functions[1]!;
  const nearby = [...opcodes];
  nearby[4] = 0; // Different only in the longest window.
  const short = contextSamples(
    nearby,
    Array.from({ length: 20 }, () => [1]),
  );
  expect(applyWasmBranchContexts(target.stripped, trainWasmBranchContexts(short)).hints).toBe(2);
  const conflict = contextSamples(opcodes, [[0], [1], [1], [0]]);
  const combined = {
    ...short,
    functions: [...short.functions, ...conflict.functions.map((row) => ({ ...row, name: "conflict-" + row.name }))],
  };
  expect(applyWasmBranchContexts(target.stripped, trainWasmBranchContexts(combined)).binary).toBe(target.stripped);
});

function externalLoaderFixture(axBodyCount = 1, standalone = false) {
  const mod = createEmptyModule();
  const i32 = { kind: "i32" } as const;
  const bit = { kind: "val", type: i32 } as const;
  const n = (value: number): Instr => ({ op: "i32.const", value });
  const length: Instr = { op: "global.get", index: 0 };
  const save: Instr = { op: "global.set", index: 0 };
  mod.types.push(
    { kind: "func", params: [], results: [] },
    { kind: "func", params: [], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push({ name: "length", type: i32, mutable: true, init: [n(0)] });
  function add(name: string, typeIdx: number, body: Instr[]) {
    mod.exports.push({ name, desc: { kind: "func", index: mod.functions.length } });
    mod.functions.push({ name, typeIdx, body, locals: [], exported: true });
  }
  if (standalone) {
    // A real, named trap before the counter sites must keep its function index.
    add("trap", 0, [{ op: "unreachable" }]);
  } else add("__module_init", 0, []);
  add("resetSource", 1, [n(0), save, n(0)]);
  const funcIdx = mod.functions.length;
  add("appendSourceUnit", 2, [
    n(1),
    { op: "if", blockType: { kind: "empty" }, then: [length, n(1), { op: "i32.add" }, save] },
    n(0),
  ]);
  if (standalone) {
    mod.startFuncIdx = mod.functions.length;
    add("init", 0, [n(1), { op: "call", funcIdx }, { op: "drop" }]);
  }
  add("finishSource", 1, [length]);
  add(standalone ? "parseSource" : "parseSelf", 1, [
    length,
    n(88706),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: bit,
      then: [n(123)],
      else: [length, n(169490), { op: "i32.eq" }, { op: "if", blockType: bit, then: [n(axBodyCount)], else: [n(-1)] }],
    },
  ]);
  return emitBinary(mod);
}

it("trains raw cold and optimized branch profiles from the pinned external inputs", () => {
  const wasm = externalLoaderFixture();
  const cold = recordExternalAcornProfile(wasm, "cold");
  if (cold.schema !== "wasmgc-cold-if-v1") throw Error("missing cold profile");
  const source = inspectWasmCode(wasm).functions.find(({ name }) => name === "appendSourceUnit")!;
  expect(cold.functions).toEqual([
    {
      name: source.name,
      bodySha256: createHash("sha256").update(source.body).digest("hex"),
      sites: [{ ifIndex: 0, thenHits: [88706, 88706, 169490, 169490], elseHits: [0, 0, 0, 0] }],
    },
  ]);
  const branch = recordExternalAcornProfile(wasm, "branch");
  if (branch.schema !== "wasmgc-branch-hints-v1") throw Error("missing branch profile");
  expect(branch.functions.find(({ name }) => name === source.name)?.directions).toEqual([1]);
  expect(applyWasmBranchProfile(wasm, branch).hints).toBe(1);
});

it("profiles the standalone benchmark with start counted only on the first parse per input", () => {
  const wasm = externalLoaderFixture(1, true);
  expect(() => recordIfEdges(wasm, [run, run])).toThrow("unexpected training initialization mode");
  const cold = recordExternalAcornProfile(wasm, "cold");
  if (cold.schema !== "wasmgc-cold-if-v1") throw Error("missing cold profile");
  expect(cold.functions[0]?.sites[0]?.thenHits).toEqual([88707, 88706, 169491, 169490]);
  const branch = recordExternalAcornProfile(wasm, "branch");
  if (branch.schema !== "wasmgc-branch-hints-v1") throw Error("missing branch profile");
  expect(branch.functions.map((f) => f.name)).toContain("trap");
  expect(applyWasmBranchProfile(wasm, branch).hints).toBe(1);
});

it("rejects replaced training bytes and unexpected parser results", () => {
  for (const wrong of ["esbuild/lib/main.js", "axios/dist/axios.js"]) {
    expect(() =>
      externalAcornWorkloads((file) =>
        file === wrong
          ? Buffer.from("export const substitute = true;")
          : readFileSync(new URL("../../node_modules/" + file, import.meta.url)),
      ),
    ).toThrow(`training input digest differs for ${wrong}`);
  }
  expect(() => recordExternalAcornProfile(externalLoaderFixture(2), "branch")).toThrow(
    "training input body count differs for axios/dist/axios.js",
  );
});
