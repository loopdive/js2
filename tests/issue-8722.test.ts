// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8722 — top-level `await` in the entry module of a Prepared whole program (§16.2.1.6.5 ExecuteModule).
import { describe, expect, it } from "vitest";
import {
  modulesAgreeWithNode,
  modulesFailAsInNode,
  modulesPrintAsNode,
  modulesRefusal,
} from "./helpers/prepared-module-agreement.js";
import { refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

describe("#8722 top-level await", { timeout: 240_000 }, () => {
  it("runs the module up to an await, then the queued jobs, then the rest", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = "a"; var run = async () => { out += 1; await 0; out += 3; };
        Promise.resolve().then(() => { out += "j"; }); run(); out += 2; await 0; out += 4;
        await new Promise((resolve) => { out += "p"; resolve(); }); out += "z";`,
    });
  });

  it("awaits in blocks, loops and conditions, and catches a rejection", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = ""; for (let i = 0; i < 3; i++) { if (await (i === 1)) continue; out += await i; }
        try { await Promise.reject("r"); out += "no"; } catch (e) { out += e; } finally { out += await "f"; }
        while (await (out.length < 6)) out += "w"; { let inner = await "b"; out += inner; }`,
    });
  });

  it("awaits a thenable, and throws what reading or calling its then throws", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = ""; out += await { then(resolve) { resolve(1); } }; out += (await { then: 3 }).then;
        try { await { get then() { throw "g"; } }; } catch (e) { out += e; }
        try { await { then() { throw "c"; } }; } catch (e) { out += e; }`,
    });
  });

  it("runs each statement after an awaited object literal once", async () => {
    for (const code of [
      `await {}; console.log("a");`,
      `(await { k: 1 }).k; (await { k: 1 }).k; console.log("a");`,
      `var r; r = await { a: 1 }; let z = 5; console.log("b" + r.a + z); await 0; console.log("c");`,
      `for (const x of [1, 2]) { await { x }; console.log("x" + x); } console.log("d"); console.log("e");`,
    ])
      await modulesPrintAsNode({ "entry.mjs": code });
  });

  it("refuses a Script that awaits", async () => {
    expect(await refusal(`await 0; console.log("a");`, runnerOptions())).toContain("a Script awaits");
  });

  it("keeps the module's bindings in their homes across an await", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `import * as self from "./entry.mjs"; import d from "./entry.mjs";
        function name(f) { try { return f(); } catch (e) { return e.name; } }
        var out = name(() => late) + name(() => d); function read() { return late + d; }
        export let late = await "x"; export const n = await 2; export default await 7;
        out += read() + self.n + self.default; late = "y"; out += self.late + typeof (await n);`,
    });
  });

  it("parses the text of a module that imports and exports nothing with the module goal", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": "var out = ''; await /1/; out += (await /a/g).flags; out += (await [2])[0]; out += await `t`;",
    });
  });

  it("runs the jobs of the modules before the entry after the entry's own code", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": `export const log = []; Promise.resolve().then(() => { log.push("leaf"); });`,
      "entry.mjs": `import { log } from "./leaf.mjs"; log.push("entry"); await 0; log.push("after"); var out = log.join();`,
    });
  });

  it("evaluates a value that no statement reads after an await", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = ""; var o = { get g() { out += "g"; return "s"; }, toString() { out += "t"; return "u"; } };
        function call() { out += "c"; return "x"; }
        typeof await 1; typeof (await o).g; typeof o.g; "" + (await o); (await "ab").toUpperCase();
        \`\${await o}\`; await 1; String(o); call();`,
    });
    await modulesAgreeWithNode({
      "entry.mjs": `var out = ""; try { "" + (await Symbol()); } catch (e) { out += e.name; }
        function read() { typeof late; } try { read(); } catch (e) { out += e.name; } let late = await "x";`,
    });
  });

  it("refuses a module that another one waits for, and a default export that awaits and defines a function", async () => {
    const waits = await modulesRefusal({
      "leaf.mjs": "export var x = await 1;",
      "entry.mjs": `import { x } from "./leaf.mjs"; var out = x;`,
    });
    expect(waits).toContain("leaf.mjs: a module that another module imports awaits");
    const defines = await modulesRefusal({ "entry.mjs": "var out = 1; export default await (() => 1)();" });
    expect(defines).toContain("`export default <expression>` is evaluated only for an importer's read of its home");
  });

  it("runs the queued jobs before the error of a module that throws goes on", async () => {
    const leaf = `console.log("leaf"); Promise.resolve().then(() => { console.log("leaf job"); });`;
    await modulesFailAsInNode({ "leaf.mjs": leaf, "entry.mjs": `import "./leaf.mjs"; throw new Error("entry");` });
    await modulesFailAsInNode({ "leaf.mjs": `${leaf} throw new Error("leaf");`, "entry.mjs": `import "./leaf.mjs";` });
    const job = `Promise.resolve().then(() => { console.log("job"); }); console.log("code");`;
    await modulesFailAsInNode({ "entry.mjs": `${job} throw new RangeError("alone");` });
    const awaits = { "entry.mjs": `${job} if (globalThis) throw new RangeError("before"); await 0;` };
    for (const entry of ["entry.mjs", "entry.js"]) await modulesFailAsInNode(awaits, entry);
    await modulesFailAsInNode({
      "entry.mjs": `${job} await 0; console.log("resumed"); throw new RangeError("after");`,
    });
  });

  it("runs no queued job where a caught error leaves an indirect eval", async () => {
    await printsAsNode(`Promise.resolve().then(() => { print("job"); });
      try { (0, eval)("throw 1"); } catch (e) { print("caught " + e); } print("code");`);
  });

  it("fails an evaluation that no job is left to settle", async () => {
    await modulesFailAsInNode({
      "entry.mjs": `Promise.resolve().then(() => { console.log("job"); }); await new Promise(() => {}); console.log("no");`,
    });
  });

  it("awaits in the computed name of a function", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var o = { [await "m"]() { return 1; }, get [await "g"]() { return 2; } };
        class C { [await "c"]() { return 3; } } var out = "" + o.m() + o.g + new C().c();`,
    });
  });

  it("refuses `await using`, whose disposal nothing runs, and a unary operand of `**`", async () => {
    const using = "await using x = { [Symbol.dispose]() {} };";
    const heads = ["for (await using x of [null]);", "for (await using x = null; ; ) break;"];
    for (const code of [`{ ${using} }`, `await 0; { ${using} }`, `await (async () => { ${using} })();`, ...heads])
      expect(await modulesRefusal({ "entry.mjs": code })).toContain(
        "'await using' declaration without a scope that disposes it in <module-init>",
      );
    expect(await modulesRefusal({ "entry.mjs": "var out = await 2 ** 2;" })).toContain("exponentiation expression");
  });
});
