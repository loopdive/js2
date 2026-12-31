// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10059) Prove that the actual loader marks the empty permanent weak collections. JS checks alone
// cannot tell a weak entry from a strongly held one, and GC timing is not an assertion.
import { expect, it, vi } from "vitest";
import * as roots from "../src/backend/wasmgc/startup/weak-roots.js";
import type { StartedHeap } from "../src/backend/wasmgc/startup/started-heap.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { packModule } from "../src/wasm/physical/packed-code.js";
import { LiveCode } from "../src/wasm/physical/started-module.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

it("requires a permanent private alias, including writes inside control flow", () => {
  const body: Instr[] = [
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "global.set", index: 15 }],
      else: [{ op: "global.set", index: 16 }],
    },
  ];
  const replace = { name: "replace", typeIdx: 0, exported: false, locals: [], body };
  const code = new LiveCode(packModule({ ...createEmptyModule(), functions: [replace] }, false), {});
  code.reach(0);
  while (code.next());
  const heap: StartedHeap = {
    globals: new Map([
      [14, { kind: "object", object: 0 }],
      [15, { kind: "object", object: 1 }],
      [16, { kind: "object", object: 2 }],
      [17, { kind: "object", object: 2 }],
      [18, { kind: "object", object: 3 }],
    ]),
    exports: [{ name: "replaceable", desc: { kind: "global", index: 14 } }],
    objects: [],
    functions: code.withoutOthers(),
    written: code.written,
  };
  expect(roots.permanentObjects(heap, new Set([0, 1, 2]))).toEqual(new Set([2]));
});

const source = `
const map = new WeakMap(), second = new WeakMap(), set = new WeakSet();
const alive = Object.create(null), strong = new Map(), frozen = Object.freeze(Object.create(null));
const seeded = new WeakMap([[alive, 17]]);
let transient = new WeakMap();
class Key { #x = 21; read() { return this.#x; } }
function run(n) {
  const x = Object.create(null), y = Object.create(null), proxy = new Proxy(x, {});
  const other = new Proxy(x, {});
  const val = { x, n };
  let total = 0;
  if (map.set(x, val) === map && map.get(x) === val && map.has(x) && !map.has(y)) total += 1;
  second.set(x, 17); map.set(x, 6);
  if (second.get(x) === 17 && map.get(x) === 6 && map.delete(x) && !map.delete(x) && !map.has(x)) total += 2;
  map.set(x, undefined); map.set(y, null);
  if (map.has(x) && map.get(x) === undefined && map.has(y) && map.get(y) === null) total += 4;
  if (set.add(x) === set && set.has(x) && !set.has(y) && set.delete(x) && !set.has(x)) total += 8;
  map.set(frozen, n);
  if (map.get(frozen) === n && Object.isFrozen(frozen) && Reflect.ownKeys(frozen).length === 0) total += 16;
  map.set(proxy, n); if (map.get(proxy) === n && !map.has(other) && map.get(x) === undefined) total += 32;
  map.set(alive, (map.get(alive) || 0) + 1);
  transient = new WeakMap(); transient.set(x, n);
  if (transient.get(x) === n && map.get(alive) === n && seeded.get(alive) === 17) total += 64;
  strong.set(x, n); if (strong.get(x) === n && strong.size === n) total += 128;
  const z = new Key();
  const inserted = map.getOrInsertComputed(z, key => { map.set(key, 13); map.delete(key); return key.read(); });
  if (inserted === 21 && map.get(z) === 21 && z.read() === 21 && Reflect.ownKeys(z).length === 0) total += 256;
  const sym = Symbol();
  if (map.set(sym, n) === map && map.get(sym) === n && map.delete(sym) && !map.has(sym)) total += 512;
  const f = function() {};
  if (map.set(f, 11) === map && map.get(f) === 11 && !map.has(3) && !map.delete(null)) total += 1024;
  return total;
}`;

it("keeps private weak entries distinct through updates, callback reentry and deletion", async () => {
  const marker = vi.spyOn(roots, "markWeakRoots");
  try {
    const program = typedEntryProgram(source + "\nexport { run };", [{ name: "run", arity: 1 }]);
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(build.error);
    // map, second and set. Neither the seeded, reassigned nor the strong map qualifies.
    expect(
      marker.mock.results.flatMap((r) => (r.type === "return" ? r.value.filter((i) => i.op === "struct.set") : [])),
    ).toHaveLength(3);
    const module = new WebAssembly.Module(build.binary as BufferSource);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const run = new WebAssembly.Instance(module).exports.run as (n: number) => number;
    for (let n = 1; n <= 5; n++) expect(run(n)).toBe(2047);
  } finally {
    marker.mockRestore();
  }
}, 120_000);
