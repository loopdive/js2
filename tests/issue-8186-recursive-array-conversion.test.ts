// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

it("shares recursive array conversion when the entry only declares functions", async () => {
  const result = await compileFixture(
    `
    function number(x) { return +x; }
    export function nested() {
      var calls = 0;
      var elem = { toString: function () { ++calls; return "42"; } };
      var a = [[elem]];
      var n = number(a);
      a.join = function () { ++calls; return "7"; };
      return n * 100 + number(a) * 10 + calls;
    }
  `,
    `import { nested } from "./scanner.mjs";
    export function run(): number { return +nested(); }`,
  );
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(watFunctionNames(result.wat!).filter((name) => name === "__array_to_string")).toHaveLength(1);
  const mod = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(mod)).toEqual([]);
  const { exports } = new WebAssembly.Instance(mod);
  expect(exports.__module_init).toBeUndefined();
  expect((exports.run as () => number)()).toBe(4272);
}, 90000);
