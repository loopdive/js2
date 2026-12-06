// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  ["strict equality and operand effects", 'var i=0;var out=(void(i++)===undefined)+":"+i;'],
  ["numeric coercion", 'var out=""+isNaN(+(void 1));'],
  ["string coercion", "var out=String(void 1);"],
  ["a shadowed undefined", 'function f(undefined){return void 0===undefined;}var out=""+f(1);'],
])(
  "evaluates void correctly with %s",
  async (_, source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
