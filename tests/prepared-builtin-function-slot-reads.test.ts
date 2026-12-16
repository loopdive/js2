// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { builtinFunctionRuntime } from "./helpers/native-builtin-functions.js";

it.each([false, true])("reads the live slots of authenticated functions (displaced layout: %s)", (offset) => {
  const { runtime, instantiate, keyTexts } = builtinFunctionRuntime(offset);
  const prototype = runtime.functionPrototype();
  const callable = runtime.throwTypeError();
  expect(runtime.initialName(prototype)).toBe(runtime.key(keyTexts.indexOf("")));
  expect(runtime.getPrototypeOf(runtime.sourceValue())).toBe(prototype);
  expect(runtime.getPrototypeOf(callable)).toBe(prototype);
  expect(runtime.getPrototypeOf(prototype)).toBe(runtime.objectPrototype());
  expect(runtime.setPrototypeOf(prototype, null)).toBe(1);
  expect(runtime.getPrototypeOf(prototype)).toBeNull();
  expect(runtime.getPrototypeOf(callable)).toBe(prototype);

  for (const invalid of [runtime.clone(prototype), instantiate().functionPrototype(), runtime.bareMetadata()]) {
    expect(() => runtime.getPrototypeOf(invalid)).toThrow(WebAssembly.Exception);
    expect(() => runtime.initialName(invalid)).toThrow(WebAssembly.Exception);
  }
});
