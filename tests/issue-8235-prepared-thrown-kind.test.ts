// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { readThrownValue } from "../scripts/lib/wasm-exn-render.mjs";
import { requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const prelude =
  "function CustomError(message) { this.message = message; } CustomError.prototype.toString = function () { return this.message; };\n";

async function program(body: string, exceptionKindExport?: boolean) {
  const result = await compileAfterRpc(prelude + body, {
    ...runnerOptions(),
    ...(exceptionKindExport === undefined ? {} : { exceptionKindExport }),
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(requiredPreparedEmission(result)).toBeDefined();
  return result;
}

it("reads the actual instance constructor, never a message or the thrown function itself", async () => {
  for (const [body, expected] of [
    ['throw new CustomError("TypeError");', ["CustomError"]],
    ["throw CustomError;", []],
    ['throw "CustomError: x";', []],
    ['throw new TypeError("CustomError");', ["TypeError"]],
    ['throw {name:"CustomError", get constructor(){throw 1;}};', []],
  ] as const) {
    const { instance } = instantiatePreparedArtifact(await program(body, true));
    expect(instance.exports.__exn_render_kind).toBeTypeOf("function");
    try {
      (instance.exports.__module_init as () => void)();
    } catch (error) {
      expect((error as Error).constructor.name).toBe("Exception");
      const { kinds } = readThrownValue(error, { instance });
      expect([...new Set(kinds)], body).toEqual(expected);
      continue;
    }
    throw new Error("Missing exception from " + body);
  }
}, 180000);

it("omits inspection by default and emits the same bytes with explicit opt-out", async () => {
  const body = 'throw new CustomError("x");';
  const a = await program(body),
    b = await program(body, false);
  expect(Buffer.from(a.binary).equals(Buffer.from(b.binary))).toBe(true);
  const { instance } = instantiatePreparedArtifact(a);
  for (const key of ["__exn_tag", "__exn_render_char", "__exn_render_kind"])
    expect(instance.exports[key]).toBeUndefined();
}, 120000);
