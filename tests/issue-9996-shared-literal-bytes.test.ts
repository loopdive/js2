// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { reserveNativeStringLiteralTypes } from "../src/backend/wasmgc/resources/native-string-literals.js";
import { createEmptyModule } from "../src/ir/types.js";
import { planNativeStringLiteral } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { atPosition, SOURCE_POS } from "../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";

it("reuses unpositioned bytes in immutable string initializers without truncating wide code units", () => {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const { layout } = reserveNativeStringLiteralTypes(tx, "texts", true);
  const wide = planNativeStringLiteral(layout, true, "AAÿĀ\ud800", "wtf16");
  const encoded = planNativeStringLiteral(layout, true, "Aÿ", "utf8-guaranteed");
  if (wide.kind !== "global" || encoded.kind !== "global") throw Error("expected global initializers");

  const first = wide.init[2]!;
  expect(first).toEqual({ op: "i32.const", value: 65 });
  expect(wide.init[3]).toBe(first);
  expect(encoded.init[3]).toBe(first);
  expect(Object.isFrozen(first)).toBe(true);
  const position = { file: "a.js", line: 2, column: 3 };
  expect(atPosition(first, position)[SOURCE_POS]).toEqual(position);
  expect(first[SOURCE_POS]).toBeUndefined();

  const units = (values: number[]) => values.map((value) => ({ op: "i32.const", value }));
  expect(wide.init.slice(4, 7)).toEqual(units([255, 256, 0xd800]));
  expect(encoded.init.slice(4, 6)).toEqual(units([0xc3, 0xbf]));
});
