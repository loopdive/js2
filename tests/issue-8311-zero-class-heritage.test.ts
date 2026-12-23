// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { MODULE_INIT_CHUNK_MAX_ENTRIES } from "../src/shared/module-init-chunk-plan.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// The heritage read is the first IR value in the second initializer chunk.
const prefix =
  'var out = "";\n' +
  'out += ".";\n'.repeat(MODULE_INIT_CHUNK_MAX_ENTRIES - 2) +
  "class Parent { static s() { return 7; } m() { return 9; } }\n";

it.each(["", "static marker() {}", "marker() {}", "constructor() { super(); }"])(
  "links a derived class at a chunk boundary with %s",
  async (member) => {
    await agreesWithNode(
      prefix +
        `class Child extends Parent { ${member} }
  out = "" + (Object.getPrototypeOf(Child) === Parent) + (Object.getPrototypeOf(Child.prototype) === Parent.prototype) + Child.s() + new Child().m();`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it("keeps a null prototype and the default constructor parent for extends null", async () => {
  await agreesWithNode(
    prefix +
      `class Child extends null {}
  out = "" + (Object.getPrototypeOf(Child) === Function.prototype) + (Object.getPrototypeOf(Child.prototype) === null);`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
