// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { heldNonConstructors, sourceBuiltinCalls } from "../src/ir/program/dynamic-builtin-call.js";
import { heldBuiltinRungs } from "../src/ir/program/dynamic-prototype-methods.js";
import { NO_OBJECTS, type LegalizationProgram } from "../src/ir/program/dynamic-value-kinds.js";
import { WHOLE_RUNTIME_OBJECTS } from "../src/ir/program/whole-runtime-objects.js";

it("shares built-in choices between source bodies and keeps the original order of competing methods", () => {
  const realm: LegalizationProgram = { objects: { ...NO_OBJECTS, ...WHOLE_RUNTIME_OBJECTS }, catches: true };
  const survey = vi.fn(() => realm);
  const sourceBuiltins = sourceBuiltinCalls(survey);
  const first = { ...realm, sourceBuiltins };
  const second = { ...realm, sourceBuiltins };
  expect(survey).not.toHaveBeenCalled();
  const rungs = heldBuiltinRungs(first);
  expect(rungs.filter(({ name }) => name === "slice").length).toBeGreaterThan(1);
  expect(heldBuiltinRungs(second)).toBe(rungs);
  expect(heldNonConstructors(second)).toBe(heldNonConstructors(first));
  expect(survey).toHaveBeenCalledTimes(1);

  const identities = (program: LegalizationProgram) => heldBuiltinRungs(program).map(({ name, ids }) => [name, ids]);
  expect(identities(first)).toEqual(identities(realm));
  expect(heldNonConstructors(first)).toEqual(heldNonConstructors(realm));
});

it("keeps the catch policy local to each source survey", () => {
  const builtins = (catches: boolean) => {
    const realm = { objects: NO_OBJECTS, catches };
    return heldBuiltinRungs({ ...realm, sourceBuiltins: sourceBuiltinCalls(() => realm) });
  };
  expect(builtins(true).some(({ name }) => name === "isError")).toBe(true);
  expect(builtins(false).some(({ name }) => name === "isError")).toBe(false);
});
