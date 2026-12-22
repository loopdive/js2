// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { nativeBuiltinFunctionOperands } from "../src/backend/wasmgc/resources/native-builtin-functions.js";
import {
  buildBuiltinFunctionMatchDefinition,
  type BuiltinFunctionEntryOperands,
} from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";
import { builtinFunctionRuntime, type BuiltinFunctionRuntime } from "./helpers/native-builtin-functions.js";

// Keep the real realm initializer and change only the ordinal observer.
function observer(
  entries: (a: BuiltinFunctionEntryOperands, b: BuiltinFunctionEntryOperands) => BuiltinFunctionEntryOperands[],
) {
  const { fixture: f } = builtinFunctionRuntime(true);
  const kernel = f.kernel!;
  const d = nativeBuiltinFunctionOperands(f.tx, kernel);
  const match = buildBuiltinFunctionMatchDefinition({ ...d, entries: entries(d.entries[0]!, d.entries[1]!) });
  const functions = f.module.functions.map((fn) =>
    fn === kernel.functions.match.object ? { ...fn, ...match, body: neutralToGc(match.body) } : fn,
  );
  const binary = emitBinary({ ...f.module, functions });
  return new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))
    .exports as unknown as BuiltinFunctionRuntime;
}

it("authenticates sparse and repeated metadata ids in ordinal order after bucket collisions", () => {
  const r = observer((a, b) => [
    ...Array.from({ length: 128 }, (_, i) => ({ ...a, metadataId: a.metadataId + 64 * (i + 1) })),
    { ...a, singleton: b.singleton },
    b,
    a,
    a,
  ]);
  const fp = r.functionPrototype();
  expect(r.match(fp)).toBe(131);
  expect(r.match(r.throwTypeError())).toBe(130);
  expect(r.match(r.sourceValue())).toBe(133);
  expect(r.match(r.clone(fp))).toBe(0);
  expect(r.match(r.bareMetadata())).toBe(0);
  for (const mode of [1, 2, 3]) expect(r.match(r.forge(fp, mode))).toBe(0);
});

it("retains the source closure ordinal for an empty catalog", () => {
  const r = observer(() => []);
  expect(r.match(r.sourceValue())).toBe(1);
  expect(r.match(null)).toBe(0);
});
