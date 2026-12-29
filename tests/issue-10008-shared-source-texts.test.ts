// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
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
