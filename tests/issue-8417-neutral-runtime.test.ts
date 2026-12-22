// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8417 — the runtime is written in neutral object operations; WasmGC gets the same module as before.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";

describe("#8417 neutral runtime", () => {
  it("names no GC instruction in a runtime body", () => {
    const root = new URL("../src/runtime/wasmgc/", import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
    const gc = /"(?:struct|array|ref|i31|any|extern)\.[a-z_0-9.]+"|"(?:return_)?call_ref"/;
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => gc.test(readFileSync(new URL(file, root), "utf8")))).toEqual([]);
  });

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
