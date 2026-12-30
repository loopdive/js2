// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { KeptLibrary } from "../src/backend/linear/kept-library.js";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import {
  fillNativeStringLiteralResources,
  reserveNativeStringLiteralResources,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { HASHED_STRING_CACHE_ENTRY_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { INPUT, reserveBodies } from "./helpers/neutral-programs.js";

it("reuses library writers across different text sizes and rebuilds them at the 1024-literal cutoff", () => {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "words",
    utf8Storage: false,
    literals: Array.from({ length: 1025 }, (_, i) => ({ value: `word ${i}` })),
  });
  const type = strings.layout.hashedStrTypeIdx;
  const writer: NeutralInstr[] = [
    { op: "global.get", index: 0 },
    { op: "object.as", type },
    { op: "global.get", index: 0 },
    { op: "record.set", type, field: HASHED_STRING_CACHE_ENTRY_FIELD },
    INPUT,
  ];
  // The writer which first requests a shared helper is always lowered anew. The next may be reused.
  const fill = reserveBodies(tx, { first: writer, second: writer });
  tx.freezeReservations();
  fillNativeStringLiteralResources(tx, strings);
  fill();
  tx.seal();
  const all = neutralProgram(module);
  const library = { types: all.types.length, functions: 2, globals: 1 };
  const kept = new KeptLibrary();
  const check = (count: number) => {
    const program = { ...all, globals: all.globals.slice(0, count) };
    const reused = lowerToLinearMemory(program, { library: { ...library, kept } });
    const fresh = lowerToLinearMemory(program, { library });
    expect(reused.globals.some(({ name }) => name === "__heap_textThrough")).toBe(count >= 1024);
    expect(Buffer.from(emitBinary(reused)).equals(emitBinary(fresh))).toBe(true);
    return reused.functions[1]!;
  };
  const small = check(1023);
  const threshold = check(1024);
  expect(threshold).not.toBe(small);
  expect(check(1025)).toBe(threshold);
  expect(check(1024)).toBe(threshold);
  expect(check(1023)).not.toBe(threshold);
});
