// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) The TypeErrors of property accesses on the Prepared path: every sentence is what it was, on both backends, and
// a module holds each sentence once, whatever the number of property names. V8 also renders the receiver of a failed
// write ("of object '#<Object>'"), which the realm lacks, so the messages are stated.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { wasmGcStringLiterals } from "./helpers/wat-string-literals.js";

const SLOW = 120_000;

async function compiled(source: string, backend: "wasmgc" | "linear", deferTopLevelInit = false) {
  const result = await compile(source, {
    ...laneOptions(backend),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    emitWat: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit,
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
  ["delete frozen.fixed", "Cannot delete property 'fixed' of #<Object>"],
];

/** What the accesses are made on: parameters, so that the compiler does not know what each holds. */
const PARAMETERS = "absent, none, key, frozen, callable, text, number, truth";
const ARGUMENTS = `void 0, null, "computed", Object.freeze({ fixed: 1 }), function () {}, "text", 7, true`;

describe("#8853 — the messages of a failed property access", () => {
  it.each(["wasmgc", "linear"] as const)(
    "describes a locked property on a plain literal (%s)",
    async (backend) => {
      const { binary } = await compiled(
        `"use strict";
      const object = {};
      object.fixed = 1;
      Object.freeze(object);
      let message;
      try { delete object.fixed; } catch (error) { message = error.message; }
      if (message !== "Cannot delete property 'fixed' of #<Object>") throw new Error(message);`,
        backend,
      );
      expect(() => new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))).not.toThrow();
    },
    SLOW,
  );

  it.each(["wasmgc", "linear"] as const)(
    "names constructors without evaluating user code in strict delete errors (%s)",
    async (backend) => {
      const { binary } = await compiled(
        `"use strict";
        let calls = 0;
        function Thing() {}
        function check(receiver, label, key = "locked") {
          Object.defineProperty(receiver, "locked", { value: 1 });
          let message;
          try { delete receiver.locked; } catch (e) { message = e.message; }
          if (message !== "Cannot delete property 'locked' of " + label) throw new Error(message);
          message = "computed delete did not throw";
          try { delete receiver[key]; } catch (e) { message = e.message; }
          if (message !== "Cannot delete property 'locked' of " + label) throw new Error(message);
        }
        check(new Thing(), "#<Thing>");
        check(Object.create(Thing.prototype), "#<Thing>");
        check({ constructor: Thing }, "#<Thing>");
        check({ get constructor() { calls++; return Thing; } }, "[object Object]");
        check({ toString() { calls++; return "ignored"; } }, "[object Object]");
        check({ get toString() { calls++; }, get [Symbol.toStringTag]() { calls++; } }, "[object Object]");
        check({ toString: null, [Symbol.toStringTag]: "label" }, "[object label]");
        check({ [Symbol.toStringTag]: "label" }, "#<Object>");
        check(Object.create(null), "[object Object]");
        check([], "[object Array]");
        if (calls) throw new Error("observable formatting");`,
        backend,
      );
      expect(() => new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))).not.toThrow();
    },
    SLOW,
  );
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
        // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
        true,
      );
      const messages = wasmGcStringLiterals(wat!).filter((text) =>
        /^Cannot (read|set|assign|create|delete)/.test(text),
      );
      expect(messages).toContain("Cannot read properties of null (reading '");
      expect(messages).toHaveLength(new Set(messages).size);
      expect(messages.filter((text) => /alpha|beta|gamma/.test(text))).toEqual([]);
    },
    SLOW,
  );
});
