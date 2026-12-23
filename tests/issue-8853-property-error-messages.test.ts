// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) The TypeErrors of property accesses on the Prepared path: every sentence is what it was, on both backends, and
// a module holds each sentence once, whatever the number of property names. V8 also renders the receiver of a failed
// write ("of object '#<Object>'"), which the realm lacks, so the messages are stated.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";

const SLOW = 120_000;

async function compiled(source: string, backend: "wasmgc" | "linear") {
  const result = await compile(source, {
    ...laneOptions(backend),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    emitWat: true,
    skipSemanticDiagnostics: true,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return result;
}

/** Each access, and the message of its TypeError. */
const FAILURES: readonly (readonly [access: string, message: string])[] = [
  ["absent.first", "Cannot read properties of undefined (reading 'first')"],
  ["none.first", "Cannot read properties of null (reading 'first')"],
  ["none.second", "Cannot read properties of null (reading 'second')"],
  ["none[3]", "Cannot read properties of null (reading '3')"],
  ["none[key]", "Cannot read properties of null (reading 'computed')"],
  ["absent[Symbol.iterator] = 1", "Cannot set properties of undefined (setting 'Symbol(Symbol.iterator)')"],
  ["none[Symbol('s')]", "Cannot read properties of null (reading 'Symbol(s)')"],
  ["none[{}]", "Cannot read properties of null"],
  ["absent.first = 1", "Cannot set properties of undefined (setting 'first')"],
  ["none.first = 1", "Cannot set properties of null (setting 'first')"],
  ["none[key] = 1", "Cannot set properties of null (setting 'computed')"],
  ["frozen.fixed = 2", "Cannot assign to read only property 'fixed' of object"],
  ["callable.length = 2", "Cannot assign to read only property 'length' of function"],
  ["text.length = 2", "Cannot assign to read only property 'length' of string"],
  ["text.extra = 2", "Cannot create property 'extra' on string"],
  ["number.extra = 2", "Cannot create property 'extra' on number"],
  ["truth.extra = 2", "Cannot create property 'extra' on boolean"],
  ["delete frozen.fixed", "Cannot delete property 'fixed' of object"],
];

/** What the accesses are made on: parameters, so that the compiler does not know what each holds. */
const PARAMETERS = "absent, none, key, frozen, callable, text, number, truth";
const ARGUMENTS = `void 0, null, "computed", Object.freeze({ fixed: 1 }), function () {}, "text", 7, true`;

/** The strings a WasmGC module's text holds as literals. */
const literals = (wat: string): string[] =>
  [...wat.matchAll(/((?:i32\.const \d+ )+)array\.new_fixed \d+ (\d+)/g)].map(([, units, length]) =>
    String.fromCharCode(
      ...units!
        .match(/\d+(?= )/g)!
        .map(Number)
        .slice(-length!),
    ),
  );

describe("#8853 — the messages of a failed property access", () => {
  it.each(["wasmgc", "linear"] as const)(
    "say what they said (%s)",
    async (backend) => {
      const checks = FAILURES.map(
        ([access, message]) => `(function (${PARAMETERS}) {
          var said = "nothing thrown";
          try { ${access}; } catch (e) { said = e instanceof TypeError ? e.message : "no TypeError"; }
          if (said !== ${JSON.stringify(message)}) throw said;
        })(${ARGUMENTS});`,
      );
      const { binary } = await compiled(`"use strict";\n${checks.join("\n")}`, backend);
      expect(() => new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))).not.toThrow();
    },
    SLOW,
  );

  it(
    "are held once per sentence, without the property's name",
    async () => {
      const { wat } = await compiled(
        `"use strict";
         function read(o) { return o.alpha + o.beta + o.gamma; }
         function write(o) { o.alpha = 1; o.beta = 2; o.gamma = 3; delete o.alpha; delete o.beta; }
         write({}); read({ alpha: 1 });`,
        "wasmgc",
      );
      const messages = literals(wat!).filter((text) => /^Cannot (read|set|assign|create|delete)/.test(text));
      expect(messages).toContain("Cannot read properties of null (reading '");
      expect(messages).toHaveLength(new Set(messages).size);
      expect(messages.filter((text) => /alpha|beta|gamma/.test(text))).toEqual([]);
    },
    SLOW,
  );
});
