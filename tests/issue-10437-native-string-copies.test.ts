// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { withCopyingConcat } from "../src/compiler/linear-concat.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { i32Const as i32, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import {
  createStringDataType,
  createAnyStringShape,
  createConsStringShape,
  createNativeStringShape,
} from "../src/runtime/wasmgc/values/string-layouts.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { shareLocals } from "../src/wasm/physical/shared-locals.js";
import { EMPTY, I32 } from "./helpers/neutral-programs.js";

const text = { kind: "ref", typeIdx: 0 } as const;
const call = { op: "call", funcIdx: 0 } as const;
const again = { op: "call", funcIdx: STABLE_FUNC_BASE } as const;
const first = [get(0), get(1), call, set(2)];
const last = [get(2), get(1), again, set(2)];
const loop = (body: NeutralInstr[]): NeutralInstr => ({ op: "loop", blockType: EMPTY, body });

/** The test helper deliberately returns the left operand, so the length tells which path ran.
 * Both slices start at zero. Only the backing array's size distinguishes them from complete strings. */
function fixture(body: NeutralInstr[]) {
  const mod = neutralProgram(createEmptyModule());
  const any = createAnyStringShape(null);
  const cons = { ...createConsStringShape(text, 0), superTypeIdx: 0 };
  const flat = { ...createNativeStringShape({ kind: "ref" as const, typeIdx: 2 }, 0), superTypeIdx: 0 };
  mod.types.push(
    { kind: "rec", types: [any, cons] },
    createStringDataType(),
    flat,
    { kind: "func", params: [text, text], results: [text] },
    { kind: "func", params: [I32, I32], results: [I32] },
  );
  const source = (index: number): NeutralInstr[] => [
    i32(1),
    i32(0),
    get(index),
    { op: "sequence.new_default", type: 2 },
    { op: "record.new", type: 3 },
  ];
  mod.functions.push(
    { name: "concat", typeIdx: 4, exported: false, locals: [], body: [get(0)] },
    {
      name: "joins",
      typeIdx: 4,
      exported: false,
      ofProgram: true,
      locals: [{ name: "string", type: text }],
      body: [...body, get(2), { op: "object.non_null" }],
    },
    {
      name: "run",
      typeIdx: 5,
      exported: true,
      locals: [],
      body: [...source(0), ...source(1), { op: "call", funcIdx: 1 }, { op: "record.get", type: 0, field: 0 }],
    },
  );
  mod.exports.push({ name: "run", desc: { kind: "func", index: 2 } });
  mod.funcOrdinalToPosition.push(0, 1, 2);
  mod.copyingConcat = {
    concat: STABLE_FUNC_BASE,
    anyStrTypeIdx: 0,
    consStrTypeIdx: 1,
    strTypeIdx: 3,
    locals: [],
    body: [get(0)],
  };
  return mod;
}

it("keeps single joins and shared loop bodies on the ordinary path", () => {
  const shared = [...first, ...last];
  for (const body of [[loop(first), loop(last)], [loop(shared), loop(shared)], shared]) {
    const program = fixture(body);
    expect(withCopyingConcat(program).functions[1]).toBe(program.functions[1]);
  }
});

it("selects repeated stores by position and uses the copy helper for a large backing array on either side", () => {
  const program = fixture([loop([...first, get(2), get(1), call, { op: "drop" }, ...last])]);
  const changed = withCopyingConcat(program);
  const block = changed.functions[1]!.body[0]!;
  if (block.op !== "loop") throw Error("missing loop");
  expect(block.body.filter((i) => i.op === "call")).toEqual([call]);
  const packed = unpackModule<typeof program>(shareLocals(packModule(changed, true, "neutral")));
  for (const test of [program, changed, packed]) {
    const binary = emitBinary(lowerToLinearMemory(test));
    const { run } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports;
    if (typeof run !== "function") throw Error("missing entry");
    expect([run(1, 1), run(8192, 1), run(1, 8192), run(8192, 8192)]).toEqual([test === program ? 1 : 3, 1, 1, 1]);
  }
});
