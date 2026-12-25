// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { applyWasmBranchProfile, inspectWasmCode } from "../src/emit/branch-hints.js";
import { recordBranchProfile, recordIfEdges } from "./dogfood/wasmgc-cold-if.js";

// Independent byte fixture. All lengths fit in one byte. Alignment 4 and
// offset 16 would look like an if and a call if decoded as instructions.
function scanner(memories = 1, anyTrue = 0x53) {
  const vec = (a: number[]) => [a.length, ...a];
  const text = (s: string) => vec([...Buffer.from(s)]);
  const section = (id: number, payload: number[]) => [id, ...vec(payload)];
  const load = [0x41, 0, 0xfd, 0, 4, 16];
  const splat = [0x41, 0, 0xfd, 8, 1, 16];
  const compare = [...load, ...splat, 0xfd, 0x2d];
  const body = [
    0,
    ...compare,
    ...compare,
    0xfd,
    0x4e,
    ...compare,
    0xfd,
    0x65,
    0xfd,
    0x1d,
    1,
    0x1a,
    ...load,
    ...splat,
    0xfd,
    0x51,
    0xfd,
    anyTrue,
    4,
    0x7f,
    0x10,
    1,
    5,
    0x41,
    0,
    11,
    11,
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
    ...section(1, [1, 0x60, 0, 1, 0x7f]),
    ...section(3, [2, 0, 0]),
    ...section(5, [memories, ...Array(memories).fill([1, 1, 4]).flat()]),
    ...section(7, [2, ...text("run"), 0, 0, ...text("heap"), 2, 0]),
    ...section(10, [2, ...vec(body), ...vec([0, 0x41, 7, 11])]),
    ...section(11, [1, 0, 0x41, 0, 11, ...vec(Array(17).fill(41))]),
    ...section(0, [...text("name"), ...section(1, [2, 0, ...text("run"), 1, ...text("leaf")])]),
  ]);
}

function run(e: WebAssembly.Exports) {
  const heap = e.heap as WebAssembly.Memory;
  heap.grow(1);
  for (let i = 0; i < 64; i++) expect((e.run as CallableFunction)()).toBe(7);
  expect([...new Uint8Array(heap.buffer, 0, 17)]).toEqual(Array(17).fill(41));
}

it.each([1, 2])("keeps all %i application memories separate from branch and call counts", (count) => {
  const bytes = scanner(count);
  const init = (e: WebAssembly.Exports) => (e.run as CallableFunction)();
  const rows = recordIfEdges(bytes, [run, run], init);
  expect(rows.map((r) => r.edges)).toEqual([[{ then: [65, 64, 65, 64], otherwise: [0, 0, 0, 0] }]]);
  const profile = recordBranchProfile(bytes, [run, run], init, true, true);
  expect(profile.hotCalls).toHaveLength(1);
  const { binary, hints } = applyWasmBranchProfile(bytes, profile);
  expect(hints).toBe(1);
  const code = inspectWasmCode(binary, false);
  expect(code.parts.find((p) => p.id === 5)?.payload[0]).toBe(count);
  const e = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary))).exports;
  expect(Object.keys(e)).toEqual(["run", "heap"]);
  run(e);
  new Uint8Array((e.heap as WebAssembly.Memory).buffer)[16] = 0;
  expect((e.run as CallableFunction)()).toBe(0);
});

it("rejects SIMD outside the supported subset in both code and saved profiles", () => {
  // i8x16.all_true is valid, but outside the scanned subset.
  expect(() => inspectWasmCode(scanner(1, 0x63))).toThrow(/unsupported SIMD/);
  const bytes = scanner();
  const profile = recordBranchProfile(bytes, [run, run]);
  const functions = profile.functions.map((f) => ({
    ...f,
    opcodes: f.opcodes.map((op) => (op === 0x54 * 256 + 0xfd ? 0x64 * 256 + 0xfd : op)),
  }));
  expect(() => applyWasmBranchProfile(bytes, { ...profile, functions })).toThrow(/invalid Wasm branch profile/);
});
