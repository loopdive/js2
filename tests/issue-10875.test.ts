// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { FIXED } from "../src/backend/wasmgc/program/wide-record-layout.js";
import * as emitter from "../src/emit/binary.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { importCount, physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { freshRealmOut, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// Reserve every fixed field for the constructor. Both added keys must use rows.
const wideFields = Array.from({ length: FIXED }, (_, i) => "f" + i);
const source = `"use strict";
class Row { constructor() { ${wideFields.map((key, i) => `this.${key} = ${i};`).join(" ")} } }
function make(C) { return new C(); }
function write(o, v) { o.late = v; }
var a = make(Row), b = make(Row), c = make(Row), d = make(Row), e = make(Row);
write(a, 1);
c.other = 2;
write(b, 3); // The last transition now adds other. Only the key remembers late.
write(c, 4); // The remembered transition has the wrong parent.
write(d, 5);
// Learn late in two different rows, then overwrite both.
write(c, 7); write(a, 8); write(c, 9); write(a, 10);
var calls = 0;
Object.defineProperty(Row.prototype, "late", {
  set: function (v) { calls++; this.f0 = v; }
});
write(e, 6);
var out = [a.late, b.late, c.other, c.late, d.late, calls, e.f0, e.hasOwnProperty("late")].join();`;

it.each(BACKENDS)(
  "shares the append proof and rechecks the inherited setter after a transition changes (%s)",
  async (backend) => {
    const expected = freshRealmOut(source);
    expect(expected).toBe("10,3,2,9,5,1,6,false");
    const emission = vi.spyOn(emitter, "emitBinary");
    const result = await runPrepared(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
      ...runnerOptions(),
      ...laneOptions(backend),
      fieldOrderProfile: { schema: "wasmgc-field-order-v1", layouts: [], wideFields },
    });
    expect(result).toBe("returned");

    const mod = lastEmitted(emission)!;
    const writer = mod.functions.find((fn) => fn.name === "__write_wide_key")!;
    const slow = mod.functions.find((fn) => fn.name === "__module_cold_chunk_wide_write")!;
    expect(slow.typeIdx).toBe(writer.typeIdx);
    const calls: string[] = [];
    const imports = importCount(mod, "func");
    walkInstructions(writer.body, (op) => {
      if (op.op !== "call" && op.op !== "return_call") return;
      const name = mod.functions[physicalFunctionIndex(mod, op.funcIdx) - imports]?.name;
      if (name === "__wide_append" || name === slow.name) calls.push(op.op + " " + name);
    });
    expect(calls).toEqual(["call __wide_append", "return_call __module_cold_chunk_wide_write"]);
  },
  180_000,
);
