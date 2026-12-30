// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { decodeModule } from "../src/native/decode-module.js";
import { printedBy } from "./helpers/prepared-stdout.js";

async function program(entry: string, modules: Record<string, string> = {}) {
  const result = await compileMulti({ ...modules, "./entry.js": entry }, "./entry.js", {
    target: "linear",
    optimize: false,
    preserveDebugNames: true,
    performanceReport: false,
    runtimeEvalProvider: false,
  });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const names = [...decodeModule(result.binary!).names.values()];
  return {
    output: printedBy(result.binary!),
    materializesMethods: names.some((name) => name.startsWith("native-realm:builtins:%console.")),
  };
}

describe("whole-program console calls", () => {
  it("omits method objects for direct output across modules and evaluates arguments once in order", async () => {
    const result = await program(
      'import { next } from "./next.js"; console.log(); console.info(next(), next()); console.debug(console.log("line"));',
      { "./next.js": "let i = 0; export function next() { return ++i; }" },
    );
    expect(result.output).toBe("\n1 2\nline\nundefined\n");
    expect(result.materializesMethods).toBe(false);
  });

  it("observes a replacement installed through an alias in another module", async () => {
    const result = await program('import { patch } from "./patch.js"; patch(); console.log(7);', {
      "./patch.js": `export function patch() {
        const owner = console;
        const show = owner.log;
        owner["l" + "og"] = x => show("changed", x);
      }`,
    });
    expect(result.output).toBe("changed 7\n");
    expect(result.materializesMethods).toBe(true);
  });

  it("looks up an accessor before evaluating arguments", async () => {
    const result = await program(`
      const show = console.log;
      Object.defineProperty(console, "log", { get() { show("lookup"); return show; } });
      function arg() { show("argument"); return 3; }
      console.log(arg());
    `);
    expect(result.output).toBe("lookup\nargument\n3\n");
  });

  it("resolves the receiver through a with scope", async () => {
    const result = await program(`
      const show = console.log;
      const scope = { console: { log(x) { show(x + 1); } } };
      with (scope) { console.log(7); }
    `);
    expect(result.output).toBe("8\n");
  });

  it("keeps the normal call path for shadowed, optional, detached and spread calls", async () => {
    const result = await program(`
      const show = console.log;
      function local(console) { console.log(4); }
      local({ log(x) { show(x + 1); } });
      console.log?.("optional");
      console.log(...[1, 2]);
    `);
    expect(result.output).toBe("5\noptional\n1 2\n");
  });
});
