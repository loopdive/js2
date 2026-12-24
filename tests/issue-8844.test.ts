// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8844) `import()` and `import.meta` on the strict Prepared entry against Node: the order modules evaluate in, that
// each evaluates once, and what a promise of an import settles with.
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { modulesFailAsInNode, modulesPrintAsNode, modulesRefusal } from "./helpers/prepared-module-agreement.js";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { loadedFixtureFiles } from "../scripts/test262-fixture-graph.mjs";

const LOG = `export const log = (...values) => { console.log(values.join(" ")); };`;
const SETTLE = `export const settle = (name, promise) => promise.then(
  (value) => { console.log(name, "fulfilled", typeof value); },
  (error) => { console.log(name, "rejected", typeof error === "object" ? error.name : error); });`;

/** `import()` of a module that prints, then holds one of `texts`, settles as in Node, and evaluates what Node does. */
async function loadsAsInNode(texts: readonly string[]): Promise<void> {
  const modules = texts.map((text, i) => [`m${i}.mjs`, `console.log("evaluates ${i}"); ${text}`]);
  const load = (_: string, i: number) => `await import("./m${i}.mjs").then(() => { console.log(${i}, "loaded"); },
    (error) => { console.log(${i}, error instanceof SyntaxError, error instanceof Error); });`;
  await modulesPrintAsNode({
    "b.mjs": `export let x = 1;`,
    "deep.mjs": `console.log("deep"); export * from "./gone.mjs";`,
    "twice.mjs": `console.log("twice"); let { t } = {}, t;`,
    ...Object.fromEntries(modules),
    "entry.mjs": texts.map(load).join("\n"),
  });
}

// A compile never leaves the microtask queue: let the worker answer its host between two tests.
afterEach(() => setImmediate());

describe("#8844: an import() evaluates its module", () => {
  it("after the running code, once, and answers the same namespace object", async () => {
    await modulesPrintAsNode({
      "a.mjs": `console.log("a"); export const x = 7; export function f() { return "f"; } export default "d";`,
      "entry.mjs": `console.log("start");
        const first = import("./a.mjs"), second = import("./a.mjs");
        console.log("sync", first === second);
        first.then((ns) => { console.log(ns.x, ns.f(), ns.default, Object.keys(ns).join());
          return second.then((other) => { console.log(other === ns); return import("./a.mjs"); })
            .then((third) => { console.log(third === ns); }); });`,
    });
  });

  it("with the modules it imports first, in source order, each once", async () => {
    await modulesPrintAsNode({
      "log.mjs": LOG,
      "d.mjs": `import { log } from "./log.mjs"; log("d"); export let n = 0; export const inc = () => { n++; return n; };`,
      "b.mjs": `import { log } from "./log.mjs"; import "./d.mjs"; log("b");`,
      "c.mjs": `import { log } from "./log.mjs"; import { inc } from "./d.mjs"; log("c"); inc(); export { inc };`,
      "a.mjs": `import "./b.mjs"; import "./c.mjs"; import { log } from "./log.mjs"; log("a");
        export * from "./d.mjs"; export * as c from "./c.mjs";`,
      "entry.mjs": `import { log } from "./log.mjs"; log("entry");
        import("./a.mjs").then((a) => { log(a.n); a.inc(); log(a.n, a.c.inc(), Object.keys(a).join());
          return import("./d.mjs"); }).then((d) => { log(d.n, "end"); });
        log("sync");`,
    });
  });

  it("in the order startup has (#8828), for modules it shares with startup and for those it does not", async () => {
    const modules = {
      "z.mjs": `console.log("z"); export var unset; export let empty; export class C { m() { return "m"; } }`,
      "m.mjs": `import "./z.mjs"; import "./b.mjs"; console.log("m");`,
      "b.mjs": `export * from "./z.mjs"; import "./shared.mjs"; console.log("b");`,
      "shared.mjs": `console.log("shared");`,
      "a.mjs": `export * from "./m.mjs"; import { C } from "./z.mjs"; import "./b.mjs"; console.log("a", new C().m());
        export * from "./z.mjs";`,
    };
    const tell = `console.log(Object.keys(ns).join(), ns.unset, ns.empty, new ns.C().m());`;
    await modulesPrintAsNode({ ...modules, "entry.mjs": `import * as ns from "./a.mjs"; ${tell}` });
    await modulesPrintAsNode({
      ...modules,
      "entry.mjs": `import "./shared.mjs"; console.log("entry"); import("./a.mjs").then((ns) => { ${tell} });`,
    });
  });

  it("that startup evaluated already: not again, the entry itself among them", async () => {
    await modulesPrintAsNode({
      "dep.mjs": `console.log("dep"); export let v = 1;`,
      "entry.mjs": `import { v } from "./dep.mjs"; export const mine = "m"; export default function f() { return "fn"; }
        console.log("entry", v);
        import("./entry.mjs").then((ns) => { console.log(ns.mine, ns.default(), f === ns.default);
          return import("./dep.mjs"); }).then((dep) => { console.log(dep.v); });`,
    });
  });

  it("that startup reached already, though it has nothing to run", async () => {
    await modulesPrintAsNode({
      "f.mjs": `export function f() { return "f"; }`,
      "g.mjs": `export {};`,
      "entry.mjs": `import { f } from "./f.mjs"; import "./g.mjs"; console.log(f());
        import("./f.mjs").then((ns) => { console.log(ns.f(), ns.f === f); return import("./g.mjs"); })
          .then((ns) => { console.log(Object.keys(ns).length); });`,
    });
  });

  it("that imports modules at run time too", async () => {
    await modulesPrintAsNode({
      "c.mjs": `console.log("c"); export const last = 3;`,
      "b.mjs": `console.log("b"); export const next = () => import("./c.mjs");`,
      "entry.mjs": `import("./b.mjs").then((b) => b.next()).then((c) => { console.log(c.last); });`,
    });
  });

  it("without a statement, and one without an import or export", async () => {
    await modulesPrintAsNode({
      "empty.mjs": ``,
      "plain.mjs": `var hidden = 1; console.log("plain", typeof hidden, typeof this);`,
      "functions.mjs": `export function f() { return "f"; }`,
      "entry.mjs": `import("./empty.mjs").then((ns) => { console.log(typeof ns, Object.keys(ns).length);
          return import("./plain.mjs"); })
        .then((ns) => { console.log(Object.keys(ns).length); return import("./functions.mjs"); })
        .then((ns) => { console.log(ns.f()); });`,
    });
  });
});

describe("#8844: an import() that fails", () => {
  it("rejects with the module's own error, every time, and evaluates nothing again", async () => {
    await modulesPrintAsNode({
      "bad.mjs": `console.log("bad"); throw { tag: 1 };`,
      "after.mjs": `console.log("after");`,
      "a.mjs": `import "./bad.mjs"; import "./after.mjs"; console.log("a never");`,
      "b.mjs": `import "./after.mjs"; import "./bad.mjs"; console.log("b never");`,
      "entry.mjs": `const told = (name) => (error) => { console.log(name, error.tag); return error; };
        const never = () => { console.log("never"); };
        import("./a.mjs").then(never, told("a")).then((one) =>
          import("./b.mjs").then(never, told("b")).then((two) => { console.log(one === two); return import("./after.mjs"); }))
          .then((ns) => { console.log(Object.keys(ns).length); });`,
    });
  });

  it("rejects at run time for a name no module has", async () => {
    await modulesPrintAsNode({
      "entry.mjs": `console.log("runs");
        import("./missing.mjs").then(() => { console.log("never"); }, (error) => { console.log(error instanceof Error); });`,
    });
  });

  it("rejects with a SyntaxError for a module that declares a name twice or does not link, and for what imports one", async () => {
    const names = ["dup", "ambiguous", "circle", "missing", "above", "default"];
    await modulesPrintAsNode({
      "dup.mjs": `console.log("never"); var twice; function twice() {}`,
      "one.mjs": `console.log("one"); export var x = 1; export { x as \\u03bc };`,
      "two.mjs": `console.log("two"); export var x = 2;`,
      "star.mjs": `export * from "./one.mjs"; export * from "./two.mjs";`,
      "ambiguous.mjs": `export { x } from "./star.mjs";`,
      "circle.mjs": `export { x } from "./circle2.mjs";`,
      "circle2.mjs": `export { x } from "./circle.mjs";`,
      "missing.mjs": `import { nope } from "./one.mjs"; console.log("never");`,
      "above.mjs": `import "./missing.mjs"; console.log("never");`,
      "default.mjs": `import d from "./one.mjs"; console.log("never");`,
      "entry.mjs": `const told = (name) => (error) => { console.log(name, error.name, error instanceof SyntaxError); };
        const never = () => { console.log("never"); };
        ${names.map((name) => `import("./${name}.mjs").then(never, told("${name}"))`).join(".then(() => ")}${")".repeat(names.length - 1)}
          .then(() => import("./star.mjs")).then((ns) => { console.log(Object.keys(ns).length); });`,
    });
  });

  it("rejects and evaluates nothing for a module whose names repeat", async () => {
    await loadsAsInNode([
      `export default 1; export default 2;`,
      `export { x } from "./b.mjs"; export { x } from "./b.mjs";`,
      `export let { y } = {}; let z; export { z as y };`,
      `import { x } from "./b.mjs"; import { x } from "./b.mjs";`,
      `import { x } from "./b.mjs"; let x;`,
      `import { x } from "./b.mjs"; function x() {}`,
      `import { x } from "./b.mjs"; { var x; }`,
      `let { q } = {}, q;`,
    ]);
  });

  it("rejects and evaluates nothing for a static import of a module that is not there, directly or not", async () => {
    await loadsAsInNode([
      `import "./gone.mjs";`,
      `import { g } from "./gone.mjs"; g();`,
      `import * as g from "./gone.mjs"; g.x;`,
      `export * from "./gone.mjs";`,
      `export { g } from "./gone.mjs";`,
      `import "./deep.mjs";`,
      `import "./twice.mjs"; import "./gone.mjs";`,
      `import "./gone.mjs"; import "./twice.mjs";`,
      `import "./deep.mjs"; import "./twice.mjs";`,
    ]);
  });

  it("loads a module that uses a name again where it may", async () => {
    await loadsAsInNode([
      `import { x } from "./b.mjs"; { let x = 1; } (function () { var x; })(); export { x };`,
      `var v, v; export { v }; export * from "./b.mjs"; export const w = { v };`,
    ]);
  });

  it.each([
    `with ({}) {}`,
    `return;`,
    `var x; delete x;`,
    `010;`,
    `function f(q, q) {}`,
    `var yield;`,
    `var await;`,
    `break;`,
    `continue;`,
    `foo: { break bar; }`,
    `new.target;`,
    `let x = ;`,
    `import "fs";`,
    `var x; export { x \\u0061s y };`,
    `var x; export { x as "\\uD83D" };`,
    `import "./b.mjs" with { type: "a", type: "b" };`,
  ])("refuses the program for an import() of a module that is not known to load: %s", async (text) => {
    const files = { "a.mjs": `console.log("a"); ${text}`, "entry.mjs": `if (false) import("./a.mjs");` };
    expect(await modulesRefusal(files)).toContain("import() of a module that may not load: a.mjs");
  });

  it("refuses the program for such a module that its entry imports", async () => {
    const files = { "a.mjs": `export {};`, "b.mjs": `import { nope } from "./a.mjs";` };
    expect(await modulesRefusal({ ...files, "entry.mjs": `import "./b.mjs"; import("./b.mjs");` })).toContain(
      "import of nope resolves to no binding (missing)",
    );
  });

  it("leaves the jobs of a module that throws at startup to run", async () => {
    await modulesFailAsInNode({
      "a.mjs": `export const x = 1;`,
      "entry.mjs": `Promise.resolve(1).then((one) => { console.log("job", one); }); throw new Error("startup");`,
    });
  });
});

describe("#8844: the operands of import()", () => {
  it("name a module by a computed specifier, compared when it runs", async () => {
    await modulesPrintAsNode({
      "r.mjs": `export const r = "!";`,
      "a.mjs": `import { r } from "./r.mjs"; export const who = "a" + r;`,
      "entry.mjs": `const names = ["./a.mjs", "./r.mjs", "./nope.mjs"];
        const go = (i) => {
          if (i === names.length) { console.log("done"); return undefined; }
          return import(names[i]).then((ns) => { console.log(names[i], Object.keys(ns).join(), ns.who); },
            (error) => { console.log(names[i], error instanceof Error); }).then(() => go(i + 1));
        };
        go(0);`,
    });
  });

  it("name a module by a computed specifier with . and .. segments, from the importing module's directory", async () => {
    const go = `const go = (names, i = 0) => i === names.length ? undefined : import(names[i]).then(
        (ns) => { console.log(names[i], ns.who); }, (error) => { console.log(names[i], error instanceof Error); })
        .then(() => go(names, i + 1));`;
    const top = [
      "././a.mjs",
      "./b/../a.mjs",
      "./b/c/.././../a.mjs",
      "./sub/../sub/s.mjs",
      "a.mjs",
      "./a.mjs/.",
      "./.a.mjs",
    ];
    const sub = ["../a.mjs", "./../a.mjs", "../sub/./x/../../a.mjs", "../sub/s.mjs", "./a.mjs", ".", "..", ""];
    await modulesPrintAsNode({
      "a.mjs": `export const who = "a";`,
      "sub/s.mjs": `export const who = "s"; ${go} export const run = () => go(${JSON.stringify(sub)});`,
      "entry.mjs": `import { run } from "./sub/s.mjs"; ${go} go(${JSON.stringify(top)}).then(run);`,
    });
  });

  it("reject with what their conversion throws, in the order of the specification", async () => {
    const calls = [
      `import("./a.mjs", undefined)`,
      `import("./a.mjs", {})`,
      `import("./a.mjs", { with: undefined })`,
      `import("./a.mjs", { with: {} })`,
      `import("./a.mjs", { with: { type: "other" } })`,
      `import("./a.mjs", { with: { type: 1 } })`,
      `import("./a.mjs", 5)`,
      `import("./a.mjs", null)`,
      `import("./a.mjs", { with: 5 })`,
      `import("./a.mjs", { get with() { throw "getter"; } })`,
      `import("./a.mjs", { with: { get type() { throw "attribute"; } } })`,
      `import({ toString() { throw "specifier"; } }, { get with() { throw "later"; } })`,
      `import({ toString() { return "./a.mjs"; } })`,
      `import(Symbol("s"))`,
      `import(undefined)`,
    ];
    await modulesPrintAsNode({
      "settle.mjs": SETTLE,
      "a.mjs": `export const x = 1;`,
      "entry.mjs": `import { settle } from "./settle.mjs"; const cases = [${calls.map((call) => `() => ${call}`).join()}];
        const go = (i) => i < cases.length ? settle(i, cases[i]()).then(() => go(i + 1)) : undefined; go(0);`,
    });
  });

  it("throw at the call when their own evaluation throws", async () => {
    await modulesPrintAsNode({
      "a.mjs": `export const x = 1;`,
      "entry.mjs": `const fail = () => { throw "operand"; };
        try { import(fail()); } catch (error) { console.log(error); }
        try { import("./a.mjs", fail()); } catch (error) { console.log(error); }`,
    });
  });

  it("resolve with what a namespace's then answers", async () => {
    await modulesPrintAsNode({
      "t.mjs": `export function then(resolve) { console.log("then"); resolve("value"); }`,
      "u.mjs": `export const then = 5;`,
      "entry.mjs": `import("./t.mjs").then((value) => { console.log(value); return import("./u.mjs"); })
        .then((ns) => { console.log(typeof ns, ns.then); });`,
    });
  });
});

describe("#8844: where an import() may stand", () => {
  it("under await and in an async arrow function", async () => {
    await modulesPrintAsNode({
      "a.mjs": `console.log("a"); export const x = 5;`,
      "entry.mjs": `const ns = await import("./a.mjs"); console.log(ns.x, (await import("./a.mjs")) === ns);
        const f = async () => { const ns = await import("./a.mjs"); console.log(ns.x);
          try { await import("./no.mjs"); } catch (error) { console.log("caught", error instanceof Error); } };
        await f();`,
    });
  });

  it("in a Script, whose var is still the global object's property", async () => {
    const files = {
      "a.js": `console.log("a", typeof this); var hidden = 5;`,
      "b.js": `export const y = 2;`,
      "entry.js": `var seen = 1; var self = this;
        import("./b.js").then(function (ns) { console.log(ns.y, self.seen); return import("./a.js"); })
          .then(function (ns) { console.log(Object.keys(ns).length, "hidden" in self); });`,
    };
    const result = await compileMulti(files, "entry.js", { ...runnerOptions(), fileName: "entry.js" });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    const lines: string[] = [];
    captureNativeStdout(exports, (line: string) => lines.push(line));
    // `a.js` has no import or export: loaded by import() it is a Module, as `b.js` is.
    expect(lines).toEqual(["2 1", "a undefined", "0 false"]);
  });
});

describe("#8844: import.meta", () => {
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
        console.log(a, b, "a" in import.meta, "q" in import.meta, import.meta["a"], import.meta[0]);`,
    });
  });

  it("is there on its own", async () => {
    await modulesPrintAsNode({ "entry.mjs": `console.log(Object.getPrototypeOf(import.meta) === null);` });
  });

  it("is there in a module that only import() evaluates", async () => {
    await modulesPrintAsNode({
      "a.mjs": `export function meta() { return import.meta; }`,
      "entry.mjs": `import("./a.mjs").then((a) => { console.log(typeof a.meta(), a.meta() === a.meta()); });`,
    });
  });
});

describe("#8844: refused by name", () => {
  it.each([
    ["a cycle", { "a.mjs": `import "./b.mjs";`, "b.mjs": `import "./a.mjs";` }, "on an import cycle"],
    ["a module that awaits", { "a.mjs": `await 1; export {};` }, "awaits"],
  ])("%s", async (_, files, name) => {
    expect(await modulesRefusal({ ...files, "entry.mjs": `import("./a.mjs");` })).toContain(name);
  });

  it("an awaiting entry that imports itself", async () => {
    expect(await modulesRefusal({ "entry.mjs": `await import("./entry.mjs");` })).toContain(
      "import() of a module that awaits",
    );
  });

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
  ])("a member of import.meta that Node defines: %s", async (text, name) => {
    expect(await modulesRefusal({ "entry.mjs": text })).toContain(name);
  });
});

describe("#8844: the fixtures of a test262 program", () => {
  it("holds what an import() may load and what that imports", () => {
    const file = "language/expressions/dynamic-import/eval-rqstd-once.js";
    const source = `import('./eval-rqstd-once_FIXTURE.js');`;
    expect(Object.keys(loadedFixtureFiles(file, source) ?? {})).toContain(
      "./language/expressions/dynamic-import/eval-rqstd-once_FIXTURE.js",
    );
    expect(loadedFixtureFiles(file, `import "./eval-rqstd-once_FIXTURE.js";`)).toBeUndefined();
  });
});
