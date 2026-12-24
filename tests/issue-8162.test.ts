// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8162 — the module namespace object (§10.4.6) on the Prepared whole-program path: a namespace import read as a value.
import { describe, expect, it } from "vitest";
import { staticRelativeModuleSpecifiers } from "../scripts/test262-fixture-graph.mjs";
import { modulesAgreeWithNode, typedModulesAnswer } from "./helpers/prepared-module-agreement.js";

const LEAF = `export let z = 1; export var v = "s"; export const c = true; var hidden = 1; export { z as renamed };
  export function f(a) { return a + 1; } export function bump() { z = z + 1; } export default 7 * 6;`;
const NAME = `function name(f) { try { f(); return "none"; } catch (e) { return e.name; } }`;

describe("#8162 module namespace objects", { timeout: 240_000 }, () => {
  it("lists the exports in order and reads each live", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; var key = "z"; var out = Object.keys(ns).join() + ns[key];
        ns.bump(); out += ns[key] + ns.renamed + ns["f"](4) + ns.default + typeof ns.hidden;
        for (var p in ns) out += p; out += ("z" in ns) + ("q" in ns) + Reflect.ownKeys(ns).length;
        out += ns[Symbol.toStringTag] + (Object.getPrototypeOf(ns) === null) + Object.isExtensible(ns);`,
    });
  });

  it("describes an export as a writable data property, and an ordinary getter still as an accessor", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; var o = { get a() { return 5; } };
        var d = Object.getOwnPropertyDescriptor(ns, "z"); var g = Object.getOwnPropertyDescriptor(o, "a");
        var out = "" + d.value + d.writable + d.enumerable + d.configurable + ("get" in d) + ("value" in g) + g.get();
        out += Object.isFrozen(ns) + "" + Object.isSealed(ns) + Object.prototype.hasOwnProperty.call(ns, "v");`,
    });
  });

  it("rejects a write, a delete and a change of an export", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; ${NAME}
        var out = name(() => { ns.z = 3; }) + name(() => { ns.nope = 3; }) + name(() => { delete ns.z; });
        out += (delete ns.nope) + "" + Reflect.set(ns, "z", 1) + Reflect.deleteProperty(ns, "z");
        out += name(() => Object.defineProperty(ns, "z", { value: 9 }));
        out += name(() => Object.defineProperty(ns, "z", { writable: false }));
        out += name(() => Object.defineProperty(ns, "z", { enumerable: false }));
        out += name(() => Object.defineProperty(ns, "z", { get() {} }));
        out += name(() => Object.defineProperty(ns, "z", { value: 1, writable: true, enumerable: true }));
        out += name(() => Object.freeze(ns)) + ns.z;`,
    });
  });

  it("throws a ReferenceError where an operation reads an uninitialized binding", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `import * as ns from "./entry.mjs"; ${NAME}
        var out = typeof ns.v + ("l" in ns) + Reflect.ownKeys(ns).length;
        out += name(() => ns.l) + name(() => ns["l"]) + name(() => ns.default) + name(() => Object.keys(ns));
        out += name(() => Object.prototype.hasOwnProperty.call(ns, "l"));
        out += name(() => Object.getOwnPropertyDescriptor(ns, "l"));
        export var v = 3; export let l = 4; export { v as w }; export default 5;
        out += ns["w"] + ns.l + ns.default + Object.keys(ns).join();`,
    });
  });

  it("resolves the names other modules provide, a namespace among them", async () => {
    await modulesAgreeWithNode({
      "a.mjs": `export var both = 1; export var onlyA = 2; export default 3;`,
      "b.mjs": `export var both = 4; export var onlyB = 5;`,
      "all.mjs": `export * from "./a.mjs"; export * from "./b.mjs"; export * as inner from "./a.mjs";
        import * as local from "./b.mjs"; export { local }; export var own = 6;`,
      "entry.mjs": `import * as ns from "./all.mjs"; import * as again from "./all.mjs"; import * as a from "./a.mjs";
        var out = Object.keys(ns).join() + (ns === again) + (ns.inner === a) + Object.keys(ns.local).join();
        out += ns.inner.default + ns["local"].onlyB;`,
    });
  });

  it("reads through a default export of the namespace, an optional access and an update", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "mid.mjs": `import * as x from "./leaf.mjs"; export default x; var ran = 1;`,
      "entry.mjs": `import d from "./mid.mjs"; import * as ns from "./leaf.mjs"; ${NAME}
        var out = d.v + (d === ns) + ns?.z + ns.missing?.z + name(() => { ns.z++; }) + name(() => { ns.z += 1; }) + ns.z;`,
    });
  });

  // None of these programs names `Symbol` or `Object.create`: the realm learns of the object from its home alone.
  it("has no conversion to a primitive, and the tag `Module`", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; ${NAME} var m = {};
        var out = [() => ns + "", () => \`\${ns}\`, () => String(ns), () => [ns].join(), () => +ns, () => Number(ns),
          () => ns == "[object Object]", () => m[ns]].map(name).join() + Object.prototype.toString.call(ns);`,
    });
  });

  it("has a symbol key, which a spread and a rest pattern leave out", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": "export const a = 1, b = 2;",
      "entry.mjs": `import * as ns from "./leaf.mjs"; var keys = Reflect.ownKeys(ns); var copy = { ...ns };
        const { a, ...rest } = ns; var out = keys.length + typeof keys[2] + ns[keys[2]] + a;
        out += Object.keys(copy).join() + copy.b + Object.keys(rest).join() + rest.b;`,
    });
  });

  it("rejects an accessor descriptor of an export, and a write of an import before anything is read", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; import { late } from "./entry.mjs"; ${NAME}
        var out = name(() => { Object.defineProperty(ns, "v", { set: undefined }); });
        out += name(() => { Object.defineProperty(ns, "v", { get: undefined }); });
        out += name(() => { late = 1; }) + name(() => { late += 1; }); let own = 5; export { own as late };`,
    });
  });

  it("reads an export before it looks at the descriptor of a define", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `import * as ns from "./entry.mjs"; ${NAME} var out = "";
        for (const d of [{}, { enumerable: true }, { writable: true }, { writable: false }, { set: undefined }, { value: 1 }])
          out += name(() => { Object.defineProperty(ns, "l", d); });
        export let l = 1;
        for (const d of [{}, { writable: true }, { value: 1 }, { writable: false }, { set: undefined }, { value: 2 }])
          out += name(() => { Object.defineProperty(ns, "l", d); });`,
    });
  });

  it("makes the object of a module that runs no top-level code (#8855)", () =>
    modulesAgreeWithNode({
      "leaf.mjs": `export function f() { return 1; }`,
      "star.mjs": `export * from "./leaf.mjs"; export * as leaf from "./leaf.mjs";`,
      "empty.mjs": `export {};`,
      "entry.mjs": `import * as ns from "./leaf.mjs"; import * as star from "./star.mjs"; import * as empty from "./empty.mjs";
        var out = Object.keys(ns) + Object.keys(star) + (star.leaf === ns) + (star.f === ns.f) + Object.keys(empty).length;`,
    }));

  it("leaves out a name that two stars provide (§16.2.1.6.3 ResolveExport is ambiguous)", () =>
    modulesAgreeWithNode({
      "a.mjs": `export let x = 10;`,
      "b.mjs": `export let x = 20; export let y = 1;`,
      "mid.mjs": `export * from "./a.mjs"; export * from "./b.mjs";`,
      "entry.mjs": `import * as ns from "./mid.mjs"; var out = String(ns.x) + Object.keys(ns);`,
    }));

  it("finds a test262 module edge written without a space after `import`", () => {
    expect(staticRelativeModuleSpecifiers(`import* as self from "./a.js";\nimport{b} from "./b.js";`)).toEqual([
      "./a.js",
      "./b.js",
    ]);
    expect(staticRelativeModuleSpecifiers(`import("./a.js");\nimport.meta;`)).toEqual([]);
  });

  it("lists the values of a module that exports types too", async () => {
    await typedModulesAnswer(
      {
        "t.ts": `export interface T { a: number } export type U = T; export const v = 1; export function f() { return 2; }`,
        "entry.ts": `import * as ns from "./t.ts"; var out = Object.keys(ns).join();`,
      },
      "f,v",
    );
  });

  it("takes an import named like a constant of the global object for the import (#8660)", async () => {
    await modulesAgreeWithNode({
      "a.mjs": `export var q = 7; export default 8;`,
      "entry.mjs": `import { q as undefined } from "./a.mjs"; import NaN, * as Infinity from "./a.mjs";
        function f(x) { if (x === undefined) return "eq"; return "ne"; }
        function message(g) { try { g(); return "none"; } catch (e) { return e.message; } }
        var out = f(7) + f() + f(1) + (undefined === 7) + (NaN === 8) + Infinity.q;
        out += message(function () { undefined = 1; }) + message(function () { NaN += 1; });
        out += message(function () { Infinity = 1; });`,
    });
  });

  it("answers has-own for an export and for a key the global object has without storing it (#8414)", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import * as ns from "./leaf.mjs"; var has = Object.prototype.hasOwnProperty;
        var shown = Object.prototype.propertyIsEnumerable; var out = "";
        for (var key of ["z", "nope"]) out += has.call(ns, key) + "," + shown.call(ns, key) + " ";
        out += has.call(globalThis, "NaN") + "," + shown.call(globalThis, "NaN");`,
    });
  });
});
