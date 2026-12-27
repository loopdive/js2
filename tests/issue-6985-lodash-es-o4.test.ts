// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6985) wasm-opt inlines a function that has one caller. For the pieces of a program's start (`__module_init_chunk_*`)
// and the rare paths moved out of functions that undid the split, and -O4 took minutes for lodash-es.
import { describe, expect, it } from "vitest";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";

interface FunctionStats {
  name: string;
  size: number;
  locals: number;
}

/** Per-defined-function body size and declared-local count, by debug name. */
function functionStats(bin: Uint8Array): FunctionStats[] {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(bin)).filter((i) => i.kind === "function").length;
  let p = 8;
  const leb = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = bin[p++]!;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return result;
  };
  const text = (len: number): string => new TextDecoder().decode(bin.subarray(p, (p += len)));
  const names = new Map<number, string>();
  const bodies: { idx: number; size: number; locals: number }[] = [];
  while (p < bin.length) {
    const id = bin[p++]!;
    const end = leb() + p;
    if (id === 10) {
      for (let i = 0, n = leb(); i < n; i++) {
        const size = leb();
        const start = p;
        let locals = 0;
        for (let groups = leb(); groups > 0; groups--) {
          locals += leb();
          const type = bin[p++]!;
          if (type === 0x63 || type === 0x64) leb();
        }
        bodies.push({ idx: imports + i, size, locals });
        p = start + size;
      }
    } else if (id === 0 && text(leb()) === "name") {
      while (p < end) {
        const sub = bin[p++]!;
        const subEnd = leb() + p;
        if (sub === 1) {
          for (let n = leb(); n > 0; n--) {
            const idx = leb();
            names.set(idx, text(leb()));
          }
        }
        p = subEnd;
      }
    }
    p = end;
  }
  return bodies.map((b) => ({ name: names.get(b.idx) ?? `$${b.idx}`, size: b.size, locals: b.locals }));
}

describe("#6985: functions that wasm-opt must leave alone", () => {
  it("keeps both kinds and inlines any other function", async () => {
    const mod = createEmptyModule();
    const i32 = { kind: "i32" } as const;
    const input = { op: "local.get", index: 0 } as const;
    mod.types.push({ kind: "func", params: [i32], results: [i32] });
    for (const [name, value] of [
      ["__module_init_chunk_42", 5],
      ["__module_cold_chunk_word_3", 7],
      ["__module_other", 9],
    ] as const) {
      mod.functions.push({
        name,
        typeIdx: 0,
        exported: false,
        locals: [],
        body: [input, { op: "i32.const", value }, { op: "i32.mul" }],
      });
    }
    mod.functions.push({
      name: "run",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [input, { op: "call", funcIdx: 2 }, { op: "call", funcIdx: 1 }, { op: "call", funcIdx: 0 }],
    });
    mod.exports.push({ name: "run", desc: { kind: "func", index: 3 } });
    const optimized = await optimizeBinaryAsync(emitBinary(mod), { level: 4, preserveNames: true });
    if (!optimized.optimized) return;
    const names = functionStats(optimized.binary).map(({ name }) => name);
    expect(names).toContain("__module_init_chunk_42");
    expect(names).toContain("__module_cold_chunk_word_3");
    expect(names).not.toContain("__module_other");
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(optimized.binary)));
    expect((exports.run as (x: number) => number)(2)).toBe(630);
  });
});
