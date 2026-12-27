// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { literalTexts } from "../src/backend/wasmgc/texts/literal-texts.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import type { FieldDef, GlobalDef } from "../src/wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { packModule } from "../src/wasm/physical/packed-code.js";

const integer = (value: number): Instr => ({ op: "i32.const", value });
const read: Instr = { op: "global.get", index: 0 };

function fixture() {
  const name: FieldDef = { name: "name", type: { kind: "i32" }, mutable: false };
  const source: FieldDef = { name: "source", type: { kind: "eqref" }, mutable: false, keepsSourceText: true };
  const pending: GlobalDef = {
    name: "metadata",
    type: { kind: "ref", typeIdx: 2 },
    mutable: false,
    init: [integer(5), read, { op: "struct.new", typeIdx: 2 }],
  };
  const module: PhysicalModuleStorage = {
    // The pending descriptor is type 2 even though it is the second entry in the type section.
    types: [
      {
        kind: "rec",
        types: [
          { kind: "array", name: "Units", element: { kind: "i16" }, mutable: false },
          { kind: "struct", name: "Text", fields: [] },
        ],
      },
      { kind: "struct", name: "Pending", fields: [name, source] },
    ],
    globals: [
      {
        name: "text",
        type: { kind: "ref", typeIdx: 1 },
        mutable: false,
        init: [
          integer(640),
          integer(0),
          ...Array.from({ length: 640 }, () => integer(88)),
          { op: "array.new_fixed", typeIdx: 0, length: 640 },
          integer(12),
          { op: "struct.new", typeIdx: 1 },
        ],
      },
      pending,
    ],
    imports: [],
    functions: [],
    exports: [],
    tags: [],
    tables: [],
    elements: [],
    stringPool: [],
    memories: [],
    dataSegments: [],
    declaredFuncRefs: [],
    funcOrdinalToPosition: [],
  };
  const stored = () => literalTexts(packModule(module, false), () => false).has(0);
  return { module, pending, name, source, stored };
}

it("allows two immutable metadata records to keep the same unread source text", () => {
  const { module, pending, stored } = fixture();
  module.globals.push({ ...pending, name: "second" });
  expect(stored()).toBe(true);
});

it("checks each use even when the name and source operands share an instruction", () => {
  const { pending, name, stored } = fixture();
  name.type = { kind: "eqref" };
  pending.init[0] = read;
  expect(stored()).toBe(false);
});

it("keeps the string when a separate constant or export requires it", () => {
  const { module, stored } = fixture();
  module.globals.push({ name: "copy", type: { kind: "eqref" }, mutable: false, init: [read] });
  expect(stored()).toBe(false);
  module.globals.pop();
  module.exports.push({ name: "text", desc: { kind: "global", index: 0 } });
  expect(stored()).toBe(false);
});

it("requires a marked immutable field that can hold the deferred representation", () => {
  const { source, stored } = fixture();
  source.keepsSourceText = undefined;
  expect(stored()).toBe(false);
  source.keepsSourceText = true;
  source.mutable = true;
  expect(stored()).toBe(false);
  source.mutable = false;
  source.type = { kind: "ref", typeIdx: 1 };
  expect(stored()).toBe(false);
});
