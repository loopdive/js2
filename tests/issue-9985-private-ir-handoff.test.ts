// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import * as middleend from "../src/ir/prepared-program/program-middleend-ir.js";
import * as typed from "../src/ir/prepared-program/program-prepare-ir.js";
import * as asyncPrograms from "../src/ir/prepared-program/runtime-program-producers.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { requireProgram, sourceInput, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const files = {
  "./entry.ts": "export function sum(n: number) { let s = 0; for (let i = 0; i < n; ++i) s += i; return s | 0; }",
};

it("retires the private draft lists while preserving a frozen module shared by a source join", () => {
  const { source } = sourcePacket(files);
  const original = Object.freeze(source.ir.functions);
  const ir = Object.freeze(source.ir);
  const first = original[0]!;
  const entry = vi.spyOn(typed, "prepareTypedIrProgram");
  const asyncEntry = vi.spyOn(asyncPrograms, "prepareWholeProgramAsyncFunctions");
  const optimizer = vi.spyOn(middleend, "optimizePreparedIrProgramIr");
  const joinSources = { join: () => source, replacesBody: () => false };
  const result = requireProgram(prepareWholeIrProgram({ ...sourceInput(files), joinSources }));

  const before = asyncEntry.mock.results[0]!.value;
  expect(before.kind).toBe("prepared");
  expect(before.functions[0]).toBe(first);
  expect(Object.isFrozen(before.functions)).toBe(true);
  expect(source.ir).toBe(ir);
  expect(ir.functions).toBe(original);
  expect(original[0]).toBe(first);
  expect(entry).toHaveBeenCalledTimes(1);
  expect(optimizer).toHaveBeenCalledTimes(1);
  const packet = entry.mock.calls[0]![0];
  const draft = optimizer.mock.calls[0]![0];
  expect(packet.ir.functions).not.toBe(original);
  expect(draft.ir.functions).not.toBe(before.functions);
  expect(result.ir.functions[0]).not.toBe(first);
  expect(Object.isFrozen(result.ir.functions)).toBe(true);
  expect(Object.isFrozen(result.ir.functions[0])).toBe(true);
});

it("keeps a direct typed input replayable even when the caller lets preparation freeze its functions", () => {
  const { packet } = sourcePacket(files);
  const list = Object.freeze(packet.ir.functions);
  const ir = Object.freeze(packet.ir);
  const first = list[0]!;
  Object.freeze(packet);
  const options = { ...typedOptions, ownsFunctions: true as const };
  const prepare = () => requireProgram(typed.prepareTypedIrProgram(packet, options));
  const result = prepare();
  expect(packet.ir).toBe(ir);
  expect(ir.functions).toBe(list);
  expect(list[0]).toBe(first);
  expect(result.ir.functions[0]).not.toBe(first);
  expect(prepare().ir.functions).toEqual(result.ir.functions);
});
