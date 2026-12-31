// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstrDynOwnProperty } from "./nodes.js";

export type OwnPropertyTest = IrInstrDynOwnProperty["test"];

/** (#7339, #10562) Shared by source recognition, mutation analysis and direct calls. */
export const OWN_PROPERTY_TESTS: readonly OwnPropertyTest[] = ["hasOwnProperty", "propertyIsEnumerable"];

export function isOwnPropertyTest(name: string): name is OwnPropertyTest {
  const tests: readonly string[] = OWN_PROPERTY_TESTS;
  return tests.includes(name);
}
