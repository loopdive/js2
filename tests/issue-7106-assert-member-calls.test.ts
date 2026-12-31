// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — the real test262 harness's `assert` and `compareArray`, whose member
// calls go to the unannotated top-level `assert`. Node computes the log that
// the assembled program has to produce.
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";

const BODY = `/*---
description: assert / compareArray member calls on the unannotated harness assert
---*/
var log = "";
try { assert(false); } catch (e) { log += (e instanceof Test262Error) + ":" + e.message + "|"; }
try { assert(false, "custom"); } catch (e) { log += e.message + "|"; }
try { assert(1 === 1); log += "ok|"; } catch (e) { log += "bad|"; }
log += compareArray([1, 2, NaN], [1, 2, NaN]) + "|" + compareArray([0], [-0]) + "|" + compareArray([1], [1, 2]) + "|";
try { assert.sameValue(1, 2); } catch (e) { log += e.message + "|"; }
if (log !== EXPECTED) throw new Test262Error("mismatch: " + log);
`;

function assemble(source: string): string {
  return assembleOriginalHarness(source, parseMeta(source) as never).primary.source;
}

/** The log node produces for BODY under the same harness assembly. */
function nodeLog(): string {
  const context = vm.createContext({ console });
  vm.runInContext(assemble(BODY.replace("if (log !== EXPECTED)", "globalThis.__log = log; if (false)")), context);
  return (context as { __log: string }).__log;
}

async function compileHarness(source: string) {
  return compile(assemble(source), {
    fileName: "test.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  } as Parameters<typeof compile>[1]);
}

async function runHarness(result: Awaited<ReturnType<typeof compile>>) {
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  const exports = instance.exports as Record<string, (() => void) | undefined>;
  exports.__module_init?.();
  exports.test?.();
}

describe("#7106 census arm 4 — harness assert / compareArray member calls", () => {
  const expected = nodeLog();

  it("node reference log", () => {
    expect(expected).toBe(
      "true:Expected true but got false|custom|ok|true|false|false|Expected SameValue(«1», «2») to be true|",
    );
  });

  it(`assert and compareArray match node`, async () => {
    const result = await compileHarness(BODY.replace("EXPECTED", JSON.stringify(expected)));
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    await expect(runHarness(result)).resolves.toBeUndefined();
  });

  it(`a wrong expectation still throws, so the run is observed`, async () => {
    const result = await compileHarness(BODY.replace("EXPECTED", JSON.stringify(`${expected}X`)));
    expect(result.success).toBe(true);
    await expect(runHarness(result)).rejects.toBeDefined();
  });
});
