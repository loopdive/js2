// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3509: a function that holds an `import()` compiles without a loader of the host, and reaching the import answers a promise. */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const IMPORTS = [
  `import("./empty_FIXTURE.js",)`,
  `import("./empty_FIXTURE.js", {},)`,
  `import(import(import("./empty_FIXTURE.js")))`,
  `import("./empty_FIXTURE.js")`,
];
const program = (entry: string) => ({ "./entry.js": entry, "./empty_FIXTURE.js": "export {};" });

describe("#3509 a deferred dynamic import that nothing runs", () => {
  itAnswersAsNode(
    IMPORTS.flatMap((expression) =>
      [`{ ${expression}; }`, expression].map(
        (body) =>
          [
            `() => ${body}`,
            program(`let f = () => ${body};\nexport function test() { return 1; }`),
            { test: [] },
          ] as const,
      ),
    ),
  );
});

describe("#3509 a dynamic import in a function that runs", () => {
  itAnswersAsNode(
    [
      `() => { import("./empty_FIXTURE.js"); return 1; }`,
      `function () { import("./empty_FIXTURE.js"); return 1; }`,
      `() => { (async () => { await import("./empty_FIXTURE.js"); })(); return 1; }`,
    ].map((callee) => [callee, program(`export function test() { return (${callee})(); }`), { test: [] }] as const),
  );

  it("compiles an import whose graph uses top-level await", async () => {
    const result = await compileMulti(
      {
        "./module-graphs-does-not-hang.js": `
          import "./module-graphs-parent-tla_FIXTURE.js";
          function $DONE() {}
          await import("./module-graphs-grandparent-tla_FIXTURE.js");
          $DONE();
        `,
        "./module-graphs-grandparent-tla_FIXTURE.js": `import "./module-graphs-parent-tla_FIXTURE.js";`,
        "./module-graphs-parent-tla_FIXTURE.js": `import "./tla_FIXTURE.js";`,
        "./tla_FIXTURE.js": `await 0;`,
      },
      "./module-graphs-does-not-hang.js",
      { allowJs: true },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
  });
});
