// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3535 — `deferTopLevelInit` exports the start-up of a program, so an exception of it reaches a caller that has the instance. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { readThrownValue } from "../src/runtime/thrown-value.js";

// NOTE: not a bare `throw new TypeError("boom")` — a throw-only top level is
// currently dropped entirely in standalone (#3468 "Bug 2": empty module, no
// init), which would vacuously pass/fail these assertions. The conditional
// throw over a live binding survives codegen and provably runs.
const THROWING_SOURCE = 'var obj = {};\nif (!obj.m) { throw new TypeError("boom"); }\nvar keep = obj;\n';

describe("#3535 standalone deferTopLevelInit renders top-level throws (#2860 F3)", () => {
  it("defers init to an exported __module_init and its exception can be read", async () => {
    const result = await compile(THROWING_SOURCE, {
      allowJs: true,
      fileName: "test.js",
      skipSemanticDiagnostics: true,
      target: "standalone",
      deferTopLevelInit: true,
    });
    expect(result.success).toBe(true);
    // Host-free: the standalone #2961 gate must still hold under defer.
    expect(result.imports).toHaveLength(0);

    // (1) Instantiate must NOT throw — top-level code is deferred, not in (start).
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    const exports = instance.exports as Record<string, unknown>;
    const moduleInit = exports.__module_init;
    expect(typeof moduleInit).toBe("function");

    // (2) The explicit init call raises the throw with a LIVE instance…
    let thrown: unknown;
    try {
      (moduleInit as () => void)();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(WebAssembly.Exception);

    const tag = (exports.__exn_tag ?? exports.__tag) as WebAssembly.Tag;
    expect(tag).toBeDefined();
    const payload = (thrown as WebAssembly.Exception).getArg(tag, 0);
    expect(String(readThrownValue(payload, exports))).toBe("TypeError: boom");
  });

  it("standalone without deferTopLevelInit keeps the (start) model", async () => {
    const result = await compile(THROWING_SOURCE, {
      allowJs: true,
      fileName: "test.js",
      skipSemanticDiagnostics: true,
      target: "standalone",
    });
    expect(result.success).toBe(true);
    let instantiateThrew = false;
    try {
      await WebAssembly.instantiate(result.binary, result.importObject);
    } catch {
      instantiateThrew = true;
    }
    expect(instantiateThrew).toBe(true);
  });
});
