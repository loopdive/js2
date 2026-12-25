// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8990) `import.meta` on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { modulesPrintAsNode, modulesRefusal, scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";

describe("#8990 import.meta", { timeout: 240_000 }, () => {
  it("is one extensible object without a prototype for each module", async () => {
    await modulesPrintAsNode({
      "a.mjs": `import.meta.name = "a"; export const meta = import.meta; export const again = () => import.meta;`,
      "entry.mjs": `import { again, meta } from "./a.mjs";
        console.log(meta === again(), meta === import.meta, meta.name, import.meta.name);
        console.log(Object.getPrototypeOf(import.meta) === null, Object.isExtensible(import.meta), typeof import.meta);`,
    });
  });

  it("answers in every form what the program stored in it", async () => {
    await modulesPrintAsNode({
      "entry.mjs": `import.meta.a = 1; import.meta[0] = 2; const { a, ["a"]: b } = import.meta;
        console.log(a, b, "a" in import.meta, "q" in import.meta, import.meta["a"], import.meta[0], import.meta?.q);
        import.meta.count = 1; import.meta.count += 2; import.meta.count++;
        console.log(import.meta.count, delete import.meta.count, import.meta.count);
        import.meta.self = function () { return this === import.meta; };
        console.log(import.meta.self());
        import.meta.C = class { constructor(x) { this.x = x; } };
        console.log(new (import.meta.C)(4).x, Object.hasOwn(import.meta, "a"), Reflect.get(import.meta, "q"));
        try { new (import.meta)(); } catch (error) { console.log(error.name); }`,
    });
  });

  it("is an ordinary object to the built-ins, and has no conversion to a primitive", async () => {
    await modulesPrintAsNode({
      "entry.mjs": `
        try { String(import.meta); } catch (error) { console.log(error.name); }
        const proto = { inherited: 1 };
        Object.setPrototypeOf(import.meta, proto);
        console.log(Object.getPrototypeOf(import.meta) === proto, import.meta.inherited);
        Object.freeze(import.meta);
        console.log(Object.isFrozen(import.meta), typeof String(import.meta));
        try { import.meta.late = 1; } catch (error) { console.log(error.name); }`,
    });
  });

  it("is there in a function, a class, a generator and an async function", async () => {
    await modulesPrintAsNode({
      "entry.mjs": `
        import.meta.x = 1;
        function f() { return () => import.meta.x; }
        class C { static s = import.meta.x + 1; field = import.meta.x + 2; get() { return import.meta.x + 3; } }
        function* g() { yield import.meta.x + 4; }
        async function a() { await 0; return import.meta.x + 5; }
        const c = new C();
        console.log(f()(), C.s, c.field, c.get(), g().next().value);
        a().then((x) => console.log(x));`,
    });
  });

  it("is there in a module that only import() evaluates", async () => {
    await modulesPrintAsNode({
      "a.mjs": `export function meta() { return import.meta; }`,
      "entry.mjs": `import("./a.mjs").then((a) => { console.log(typeof a.meta(), a.meta() === a.meta()); });`,
    });
  });

  it("is a SyntaxError in a Script: in the text of an eval and of a Function", async () => {
    await scriptPrintsAsNode(
      `
        const failed = (run) => { try { run(); } catch (error) { console.log(error instanceof SyntaxError); } };
        failed(() => eval("import.meta"));
        failed(() => (0, eval)("(function () { return import.meta; })"));
        failed(() => Function("import.meta"));
        failed(() => new Function("a = import.meta", ""));`,
      {},
    );
  });
});

describe("#8990 what a compiled module has no answer for", () => {
  it.each([
    [`import.meta.url;`, "import.meta.url"],
    [`(import.meta)?.url;`, "import.meta.url"],
    [`const { url } = import.meta;`, "import.meta.url"],
    [`const { a, "url": b } = import.meta;`, "import.meta.url"],
    [`let url; ({ url } = import.meta);`, "import.meta.url"],
    [`const f = ({ url } = import.meta) => url;`, "import.meta.url"],
    [`"url" in import.meta;`, "import.meta.url"],
    [`const k = "url"; import.meta[k];`, "import.meta[computed]"],
    [`const { ...all } = import.meta;`, "import.meta[computed]"],
    [`({ ...import.meta });`, "import.meta[computed]"],
    [`for (const k in import.meta);`, "import.meta[computed]"],
    [`Object.keys(import.meta);`, "import.meta[computed]"],
    [`Object.assign({}, import.meta);`, "import.meta[computed]"],
    [`JSON.stringify(import.meta);`, "import.meta[computed]"],
    [`Object.hasOwn(import.meta, "url");`, "import.meta.url"],
    [`new import.meta.C(4);`, "new import.meta"],
    [`try { new import.meta(); } catch {}`, "new import.meta"],
  ])("is refused by name: %s", async (text, name) => {
    expect(await modulesRefusal({ "entry.mjs": text })).toContain(name);
  });

  it.each([`(import.meta as any).url;`, `import.meta!.url;`, `const { url } = import.meta as any;`])(
    "is refused by name behind a type: %s",
    async (text) => expect(await modulesRefusal({ "entry.ts": text }, "entry.ts")).toContain("import.meta.url"),
  );

  // (#9041) Every module's object is made before the first module runs.
  it("is one object in a module on an import cycle", () =>
    modulesPrintAsNode({
      "a.mjs": `import "./b.mjs"; export function meta() { return import.meta; }`,
      "b.mjs": `import { meta } from "./a.mjs"; export const early = typeof meta(); export const same = () => meta() === meta();`,
      "entry.mjs": `import "./a.mjs"; import { early, same } from "./b.mjs"; console.log(early, same());`,
    }));
});
