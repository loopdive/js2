// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { ConstantObjects } from "../src/backend/wasmgc/startup/constant-objects.js";
import { objectTypes } from "../src/backend/wasmgc/startup/object-types.js";
import type { StartedHeap, StartedValue } from "../src/backend/wasmgc/startup/started-heap.js";
import { startedSources } from "../src/backend/wasmgc/startup/started-sources.js";
import { literalTexts } from "../src/backend/wasmgc/texts/literal-texts.js";
import { buildNativeWtf16LiteralInitializer } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import type { FieldDef, GlobalDef } from "../src/wasm/model/module-records.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { inColumns } from "./helpers/gc-module.js";
import { constant, neutralModule } from "./helpers/neutral-programs.js";
import { literalFixtureTypes } from "./helpers/prepared-scope-scan-guard-witness.js";

const read: NeutralInstr = { op: "global.get", index: 0 };

function fixture() {
  const layout = {
    nativeStrDataTypeIdx: 0,
    anyStrTypeIdx: 1,
    nativeStrTypeIdx: 2,
    hashedStrTypeIdx: 3,
    consStrTypeIdx: -1,
    utf8StrDataTypeIdx: -1,
    utf8StrTypeIdx: -1,
  };
  const name: FieldDef = { name: "name", type: { kind: "i32" }, mutable: false };
  const source: FieldDef = { name: "source", type: { kind: "eqref" }, mutable: false, keepsSourceText: true };
  const pending: GlobalDef<NeutralInstr> = {
    name: "metadata",
    type: { kind: "ref", typeIdx: 4 },
    mutable: false,
    init: [constant(5), read, { op: "record.new", type: 4 }],
  };
  const module = neutralModule();
  // The pending descriptor is type 4 even though it is the second entry in the type section.
  module.types.push(
    { kind: "rec", types: literalFixtureTypes(layout) },
    { kind: "struct", name: "Pending", fields: [name, source] },
  );
  module.globals.push(
    {
      name: "text",
      type: { kind: "ref", typeIdx: 3 },
      mutable: false,
      init: buildNativeWtf16LiteralInitializer(layout, "X".repeat(640)),
    },
    pending,
  );
  const stored = () => literalTexts(inColumns(module), () => "kept").has(0);
  return { module, pending, name, source, stored };
}

it("allows two immutable metadata records to keep the same unread source text", () => {
  const { module, pending, stored } = fixture();
  module.globals.push({ ...pending, name: "second" });
  expect(stored()).toBe(true);
});

it("moves only a private string used in unambiguous, final source slots of a started heap", () => {
  const { module, name, source } = fixture();
  const number = (value: number | bigint): StartedValue => ({ kind: "number", value });
  const empty = { kind: "null" } as const;
  const units = Array.from({ length: 10001 }, () => number(65));
  const text: StartedValue[] = [
    number(units.length),
    number(0),
    { kind: "object", object: 0 },
    number(0),
    number(0),
    empty,
    empty,
    empty,
  ];
  const holder = { type: 4, values: [number(5), { kind: "object", object: 1 } as const] };
  const heap: StartedHeap = {
    objects: [{ type: 0, values: units }, { type: 3, values: text }, holder, holder],
    globals: new Map(),
    written: new Set(),
    functions: [],
    exports: [],
  };
  const order = { constants: [], shared: [], others: [0, 1, 2, 3], late: [] };
  const plan = (dataUsers = 1, textUsers = 2) => {
    const uses = Uint32Array.of(dataUsers, textUsers, 1, 1);
    const constants = new ConstantObjects(heap, [], objectTypes(module.types));
    return startedSources(heap, order, module.types, uses, constants);
  };
  expect(plan().sources?.texts[0]?.text).toBe("A".repeat(units.length));
  expect(plan().order).toEqual({ ...order, shared: [1], others: [2, 3] });
  expect(plan(2).sources).toBeUndefined();
  expect(plan(1, 3).sources).toBeUndefined();
  text[3] = number(0n);
  expect(plan().sources).toBeUndefined();
  text[3] = number(0);
  source.mutable = true;
  expect(plan().sources).toBeUndefined();
  source.mutable = false;
  const pending = module.types[1]!;
  if (pending.kind !== "struct") throw new Error("Missing pending type");
  pending.fields.push(name);
  expect(plan().sources).toBeUndefined();
  pending.fields.pop();
  expect(plan().sources?.texts).toHaveLength(1);
  module.types.push({ ...pending, name: "Ordinary", fields: [name, { ...source, keepsSourceText: undefined }] });
  expect(plan().sources).toBeUndefined();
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
  source.type = { kind: "ref", typeIdx: 3 };
  expect(stored()).toBe(false);
});
