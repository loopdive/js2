// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8417, #8446 — the runtime and the program passes are written in neutral object operations; WasmGC gets the same
// module as before.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";

describe("#8417 neutral runtime", () => {
  /** The modules under `folders` whose text matches. */
  const naming = (pattern: RegExp, folders: readonly string[]): string[] =>
    folders.flatMap((folder) => {
      const root = new URL(`../src/${folder}/`, import.meta.url);
      const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
      expect(files, folder).not.toEqual([]);
      return files.filter((file) => pattern.test(readFileSync(new URL(file, root), "utf8")));
    });
  const RUNTIME = ["runtime/wasmgc"];
  const PASSES = "backend/wasmgc/program";
  const LAYERS = [
    ...RUNTIME,
    PASSES,
    ...["resources", "lowering", "async"].map((folder) => `backend/wasmgc/${folder}`),
  ];

  it("names no GC instruction in a runtime body or a program pass", () => {
    const gc = /"(?:struct|array|ref|i31|any)\.[a-z_0-9.]+"|"extern\.convert_any"|"(?:return_)?call_ref"/;
    // The inventory looks for promises in the finished GC module. The outliner's walk serves both forms.
    expect(naming(gc, LAYERS).sort()).toEqual(["native-promise-inventory.ts", "outline-cursor-slice-miss.ts"]);
  });

  it("converts no body and takes no GC instruction in the runtime or a program pass", () => {
    const finished = /\b(?:neutralToGc|gcFragment)\b|import type \{[^}]*\bInstr\b/;
    // Cold arms are moved in the finished module of either backend, where their profile names them.
    expect(naming(finished, [...RUNTIME, PASSES])).toEqual(["outline-cold-regions.ts"]);
  });

  // The direct compiler takes the runtime's bodies in GC form. The parser's are the ones it copies first.
  it.each(["JSON.parse(s)", "JSON.parse(s, (k: string, v: any) => v)"])(
    "compiles %s of a text known at run time",
    async (parse) => {
      const source = `export function f(n: number): number { const s = "[1," + n + "]"; return ${parse}.length; }`;
      const result = await compile(source, { target: "standalone" });
      expect(result.errors).toEqual([]);
      const { f } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource)).exports;
      expect((f as (n: number) => number)(7)).toBe(2);
    },
  );

  // The property-read fusion gives a list one set of locals, however often a body uses it. Two copies cost two sets.
  it("keeps a list and an instruction that a body uses twice one object", () => {
    const read: NeutralInstr = { op: "record.get", type: 3, field: 1 };
    const arm: NeutralInstr[] = [read];
    const gc = neutralToGc([read, { op: "if", blockType: { kind: "empty" }, then: arm, else: arm }]);
    const branch = gc[1]!;
    if (branch.op !== "if") throw new Error("no branch");
    expect(branch.then).toEqual([{ op: "struct.get", typeIdx: 3, fieldIdx: 1 }]);
    expect(branch.else).toBe(branch.then);
    expect(branch.then[0]).toBe(gc[0]);
  });
});
