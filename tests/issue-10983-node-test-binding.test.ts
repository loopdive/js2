// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { compileFunction } from "node:vm";
import { expect, it } from "vitest";
import { stdlibBinding, stdlibBindings } from "../scripts/node-lib/stdlib-bindings.mts";

function body(name: string) {
  const source = stdlibBinding(`bindings/${name}`);
  if (source === undefined) throw new Error(`Missing binding ${name}`);
  return compileFunction(source, ["module", "absent", "absentValues", "requireBuiltin"], { filename: name });
}

it("can include every stdlib binding in internal/test/binding", () => {
  const bindings = new Map(stdlibBindings().map((name) => [name, body(name)]));
  const load = (name: string) => {
    const module = { exports: undefined };
    bindings.get(name)!(module);
    return module.exports;
  };
  expect(load("tls-protocol/settings")).toEqual({});
  expect(load("tls-protocol/numbers")).toMatchObject({ TLS12: 0x0303, TLS13: 0x0304 });
});
