// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8894) `import(specifier, options)` on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { computedFixtureSpecifiers } from "../scripts/test262-fixture-graph.mjs";
import { compileAfterRpc as compile } from "./helpers/prepared-compile-after-rpc.js";
import { modulesPrintAsNode, scriptPrints, scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

// What the programs print of a value without a type is made a text: `console.log` of any other needs the console library.
const REPORT = `const failed = (error) => console.log("failed " + error.name, error instanceof Error);`;

describe("#8894 import() in a module", () => {
  it("runs a module on its first import, after the code that asked for it", async () => {
    await modulesPrintAsNode({
      "a.mjs": `console.log("a runs"); export let x = 1; export default function f() { return ++x; }`,
      "entry.mjs": `
        import("./a.mjs").then((ns) => {
          console.log(ns.x, ns.default(), ns.x, Object.keys(ns).join());
          return import("./a.mjs").then((again) => console.log(again === ns));
        });
        console.log("entry ends");
      `,
    });
  });

  it("runs the modules it requests first, and none the entry has run already", async () => {
    await modulesPrintAsNode({
      "shared.mjs": `console.log("shared runs"); export const s = "s";`,
      "leaf.mjs": `console.log("leaf runs"); export const leaf = "leaf";`,
      "a.mjs": `import { s } from "./shared.mjs"; export { leaf } from "./leaf.mjs"; console.log("a runs", s);`,
      "empty.mjs": ``,
      "entry.mjs": `
        import { s } from "./shared.mjs";
        import("./a.mjs")
          .then((ns) => console.log(s, ns.leaf))
          .then(() => import("./leaf.mjs"))
          .then((ns) => console.log(ns.leaf))
          .then(() => import("./empty.mjs"))
          .then((ns) => console.log(Object.keys(ns).length));
      `,
    });
  });

  it("answers the importing module itself", async () => {
    await modulesPrintAsNode({
      "entry.mjs": `
        console.log("entry runs");
        export let x = 1;
        import("./entry.mjs").then((ns) => { x = 2; console.log(ns.x); });
      `,
    });
  });
});

describe("#8894 import() in a Script", () => {
  it("rejects with the error a module threw, each time, without running it again", async () => {
    await scriptPrintsAsNode(
      `
        var first;
        import("./bad.mjs")
          .catch((error) => { first = error; console.log("" + error.message); return import("./bad.mjs"); })
          .catch((error) => { console.log(error === first); return import("./user.mjs"); })
          .catch((error) => console.log(error === first));
      `,
      {
        "bad.mjs": `console.log("bad runs"); throw new RangeError("no");`,
        "user.mjs": `import "./bad.mjs"; console.log("never");`,
      },
    );
  });

  it("rejects with a SyntaxError for a module that cannot be linked, and runs nothing of it", async () => {
    await scriptPrintsAsNode(
      `
        ${REPORT}
        import("./syntax.mjs").catch(failed)
          .then(() => import("./missing.mjs")).catch(failed)
          .then(() => import("./user.mjs")).catch(failed)
          .then(() => import("./good.mjs")).then((ns) => console.log("" + ns.a));
      `,
      {
        "syntax.mjs": `console.log("never"); let a; let a;`,
        "good.mjs": `console.log("good runs"); export const a = 1;`,
        "missing.mjs": `import { b } from "./good.mjs"; console.log("never", b);`,
        "user.mjs": `import "./syntax.mjs"; console.log("never");`,
      },
    );
  });

  it("converts its specifier once, in the call, and rejects with what that throws", async () => {
    await scriptPrintsAsNode(
      `
        ${REPORT}
        var name = { toString() { console.log("converted"); return "./b.mjs"; } };
        import(name).then((ns) => console.log("" + ns.b));
        import(false || "./a.mjs").then((ns) => console.log("" + ns.a));
        import({ toString() { throw new RangeError("no"); } }).catch(failed);
        import(Symbol()).catch(failed);
        console.log("entry ends");
      `,
      { "a.mjs": `export var a = "a";`, "b.mjs": `export var b = "b";` },
    );
  });

  it("checks its options", async () => {
    await scriptPrintsAsNode(
      `
        ${REPORT}
        const answers = (ns) => console.log("" + ns.a);
        const badWith = { get with() { throw new RangeError("no"); } };
        import("./a.mjs", undefined).then(answers)
          .then(() => import("./a.mjs", {})).then(answers)
          .then(() => import("./a.mjs", { with: {} })).then(answers)
          .then(() => import("./a.mjs", null)).catch(failed)
          .then(() => import("./a.mjs", { with: 1 })).catch(failed)
          .then(() => import("./a.mjs", badWith)).catch(failed)
          .then(() => import("./b.mjs", { with: { unknown: "x" } })).catch(failed);
      `,
      { "a.mjs": `export var a = "a";`, "b.mjs": `console.log("never");` },
    );
  });

  it("finds one module under each spelling a source has for it", async () => {
    await scriptPrintsAsNode(
      `
        var name = "./b.mjs";
        import("./a.mjs").then((ns) => import("././a.mjs").then((again) => console.log(again === ns)))
          .then(() => import(name)).then((ns) => console.log("" + ns.b));
      `,
      { "a.mjs": `console.log("a runs"); export var a = "a";`, "b.mjs": `export var b = "b";` },
    );
  });

  it("does not run a module that requests one the program does not hold", async () => {
    await scriptPrintsAsNode(`import("./a.mjs").catch((error) => console.log("failed", error instanceof Error));`, {
      "a.mjs": `import "./absent.mjs"; console.log("never");`,
    });
  });

  it("stands beside classes, its own and a module's", async () => {
    await scriptPrintsAsNode(
      `
        class K { m() { return 1; } }
        import("./a.mjs").then((ns) => console.log(new K().m(), "" + new ns.L().m()));
      `,
      { "a.mjs": `export class L { m() { return 2; } }` },
    );
  });

  it("evaluates its operands before anything else, and throws what they throw", async () => {
    await scriptPrintsAsNode(
      `
        const fail = () => { throw new RangeError("operand"); };
        try { import(fail()); } catch (error) { console.log("" + error.message); }
        try { import("./a.mjs", fail()); } catch (error) { console.log("" + error.message); }
      `,
      { "a.mjs": `console.log("never");` },
    );
  });
});

describe("#10238 a Script that loads its own file as a module", () => {
  // Node answers `import()` of a CommonJS file with what the file exports, so the expected lines are written out.
  it("keeps what it declares global, which the module reads", async () => {
    const global = `Function("return this;")()`;
    const module = `console.log(twice(3), count, LIMIT, ${global}.count); ${global}.count++;`;
    const script = `
      var count = 1; const LIMIT = 9;
      function twice(n) { return 2 * n; }
      import("./entry.js").then(() => console.log("script", count));
    `;
    await scriptPrints(script, { "./entry.js?goal=module.js": module }, "6 1 9 1\nscript 2\n");
  });
});

describe("#8894 the fixtures a test262 file may load", () => {
  it("takes every fixture the source spells where a specifier is computed", () => {
    const spelled = `const a = "./a_FIXTURE.js"; import("./b_FIXTURE.js");`;
    expect(computedFixtureSpecifiers(`${spelled} import(a);`)).toEqual(["./a_FIXTURE.js", "./b_FIXTURE.js"]);
    expect(computedFixtureSpecifiers(spelled)).toEqual([]);
  });
});

describe("#8894 the early errors of import and export names", () => {
  const errors = async (source: string): Promise<number> =>
    (await compile(source, { ...runnerOptions(), fileName: "entry.mjs", scriptGoal: false, moduleGoal: true })).errors
      .length;

  it("refuses an escaped reserved word as a local name, and takes one as an exported name", async () => {
    expect(
      await errors(String.raw`export { cl\u0061ss as q } from "./m.mjs"; var a; export { a as cl\u0061ss };`),
    ).toBe(0);
    for (const source of [
      String.raw`export { cl\u0061ss as q };`,
      String.raw`import { x as aw\u0061it } from "./m.mjs";`,
      String.raw`import * as aw\u0061it from "./m.mjs";`,
    ])
      expect(await errors(source), source).toBeGreaterThan(0);
  });

  it("refuses a repeated attribute and an export name with an unpaired surrogate", async () => {
    expect(await errors(String.raw`import "./m.mjs" with { type: "json", "typ\u0065": "" };`)).toBeGreaterThan(0);
    expect(await errors(String.raw`var a; export { a as "\uD83D" };`)).toBeGreaterThan(0);
  });
});
