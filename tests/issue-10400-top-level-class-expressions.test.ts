// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { generalUses } from "../src/ir/classes/general-uses.js";
import { PrivateNames } from "../src/ir/classes/sealed-private-names.js";
import {
  check,
  checkModules,
  checkScript,
  directCalls,
  directConstructions,
  engineAnswerOf,
  run,
} from "./helpers/sealed-programs.js";

/** A pattern inside another one, under a key that the analysis does not know. */
const LOOP = "for (const { [sum]: { v } } of [[{ v: 8 }]]) sum += v;";
const UNUSED = `class Table { read() { ${LOOP} } }`;
const MEMBERS = "constructor(n) { this.n = n; } add(k) { this.n += k; return this; }";
const BIND = "function bind(T) { return T.bind(null); } var B = bind(bind(C));";
const CLASS = `var Counter = class Counter { ${MEMBERS} };`;
const TEST = "function test() { const c = new Counter(3); return c.add(4).n + c.n; }";

function needsAll(source: string): boolean {
  const { entryFile, checker } = analyzeMultiSource({ "a.js": `var sum = 0; ${source}` }, "a.js", undefined, {
    allowJs: true,
  });
  const known = knownTypes(entryFile, checker, { isCompiled: true });
  return generalUses(known, new PrivateNames(known)).areAll;
}

describe("#10400 unresolved patterns", () => {
  it("keeps an independent class layout when the loop's method is never called", async () => {
    expect(needsAll(`${UNUSED} export { sum };`)).toBe(false);
    await check(`var sum = 0; ${UNUSED} class Counter { ${MEMBERS} } ${TEST}`, ["Counter"]);
  });

  it.each([
    ["script body", LOOP],
    ["module body", `${LOOP} export { sum };`],
    ["script class", UNUSED],
    ["module alias", `${UNUSED} var other = Table; export { sum };`],
    ["function parameter", "function read({ [sum]: { v } }) {}"],
    ["method parameter", "class Table { read({ [sum]: { v } }) {} }"],
    ["constructed class", `${UNUSED} new Table();`],
    ["called method", `${UNUSED} new Table().read();`],
    ["callback", `${UNUSED} [0].forEach(new Table().read);`],
    ["getter", `class Table { get total() { ${LOOP} return sum; } } new Table().total;`],
    ["exported function", `export function read() { ${LOOP} }`],
    ["exported class", `export ${UNUSED}`],
    ["named export", `${UNUSED} export { Table };`],
    ["returned instance", `${UNUSED} export function make() { return new Table(); }`],
    ["constructor", `class C { constructor() { ${LOOP} } } new C();`],
    ["static block", `class C { static { ${LOOP} } }`],
    ["static field", `class C { static v = (() => { ${LOOP} })(); }`],
    ["instance field", `class C { v = (() => { ${LOOP} })(); } new C();`],
    ["computed method name", `class C { [(() => { ${LOOP} return "k"; })()]() {} }`],
  ])("keeps the general path for a pattern in a %s", (_, source) => expect(needsAll(source)).toBe(true));

  it.each([`constructor() { ${LOOP} return /,/y; }`, `constructor() { this.read(); return /,/y; } read() { ${LOOP} }`])(
    "counts code that split invokes through Symbol.species: %s",
    (members) => {
      const source = `class Split { ${members} }
      const r = /,/; r["con" + "structor"] = { [Symbol.species]: Split }; 'a,b'.split(r);`;
      expect(engineAnswerOf(`var sum = 0; ${source} function test() { return sum; }`)).toBe("8");
      expect(needsAll(source)).toBe(true);
      expect(needsAll(`${source} export { sum };`)).toBe(true);
    },
  );

  it("runs a live loop and observes its writes", () =>
    check(`var sum = 0; ${UNUSED} ${CLASS} function test() { new Table().read(); return new Counter(sum).n; }`, []));
});

describe("#10400 class expressions", { timeout: 120_000 }, () => {
  it.each(["standalone", "linear"])("makes the constructor and method direct on %s", async (target) => {
    const source = `${CLASS} ${TEST}`;
    expect(await run(source, "real", { target })).toEqual({ answer: engineAnswerOf(source), sealed: ["Counter"] });
    expect(directCalls()).toEqual(["c.add"]);
  });

  it("makes instances across modules with an unused destructuring loop", () =>
    checkModules(
      {
        "counter.mjs": `var sum = 0; ${UNUSED} ${CLASS} export { Table, Counter as default };`,
        "main.mjs": `import Counter from "./counter.mjs"; export ${TEST}`,
      },
      ["Counter"],
    ));

  it("reads a top-level binding from an anonymous class", () =>
    check(
      `var offset = 1; const Counter = class { constructor(n) { this.n = n + offset; } };
       function test() { offset++; return new Counter(2).n; }`,
      ["Counter"],
    ));

  it("calls a stable constructor directly", async () => {
    expect(await directConstructions(`${CLASS} ${TEST}`)).toEqual(["new Counter(3)"]);
  });

  it("makes the instances of a class in a script variable structs", () =>
    checkScript(`${CLASS} function test() { return "value=" + new Counter(3).add(4).n; }`, ["Counter"]));

  it("observes a later method replacement", async () => {
    const source = `${CLASS}
      function test() {
        const c = new Counter(2), first = c.add(1).n;
        Counter.prototype.add = function(k) { this.n -= k; return this; };
        return first + ":" + c.add(2).n;
      }`;
    await check(source, ["Counter"]);
  });

  it("reads the inner class binding in a method that is called directly", async () => {
    await check(
      `var C = class Inner { constructor(n) { this.n = n; } same() { return typeof Inner; } };
       function test() { const c = new C(2); return c.same() + ":" + c.n; }`,
      ["Inner"],
    );
    expect(directCalls()).toContain("c.same");
  });

  it("follows a direct constructor through an imported name and an immediately called arrow", () =>
    checkModules(
      {
        "counter.mjs": `${CLASS} export { Counter as default };`,
        "main.mjs": `import Make from "./counter.mjs"; export function test() { return ((C, n) => new C(n).n)(Make, 2); }`,
      },
      ["Counter"],
    ));

  it("follows an imported constructor passed on by a parameter", () =>
    checkModules(
      {
        "counter.mjs": `${CLASS} export { Counter as default };`,
        "main.mjs": `import Make from "./counter.mjs"; export function test() { const C = (F => F)(Make); return new C(2).n; }`,
      },
      ["Counter"],
    ));

  it("checks a second name imported by the declaring module itself", () =>
    checkModules(
      {
        "main.mjs": `import Alias from "./main.mjs"; ${CLASS} export { Counter as default };
        export function test() {
          const c = new Counter(1);
          return c.n + ':' + Reflect.construct(Alias.bind(null), [2]).n;
        }`,
      },
      [],
    ));

  it.each([
    ["binding", "const {constructor: Alias} = c;"],
    ["computed access", "const key = 'constr' + 'uctor', Alias = c[key];"],
    ["parameter", "const Alias = (({constructor: T}) => T)(c);"],
  ])("keeps a constructor read from an instance general through %s", (_, read) =>
    check(
      `${CLASS} function test() {
      const c = new Counter(1);
      ${read}
      const d = Reflect.construct(Alias.bind(null), [2]);
      return c.n + ':' + d.n;
    }`,
      [],
    ),
  );

  it.each([
    ["new", "var B = C.bind(null);", "new B(2)"],
    ["reflection", "var B = C.bind(null);", "Reflect.construct(B, [2])"],
    ["nested reflection", "var B = C.bind(null).bind(null);", "Reflect.construct(B, [2])"],
    ["rebinding in a helper", BIND, "new B(2)"],
    ["reflection after rebinding in a helper", BIND, "Reflect.construct(B, [2])"],
  ])("keeps bound constructions general with %s", async (_, bind, make) => {
    const source = `var C = class C { constructor(n) { this.n = n; } }; ${bind}`;
    await check(`${source} function test() { var p = new C(1); var q = ${make}; return p.n + ':' + q.n; }`, []);
    await check(`${source} function test() { var q = ${make}; return q.n; }`, []);
  });

  it("distinguishes ordinary calls through wrappers created by the same helper", () =>
    check(`function C(n) { return n + 4; } ${BIND} function test() { return B(3); }`, []));

  it("keeps the target of a nested bound construction general for a class declaration too", () =>
    check(
      `class C { constructor(n) { this.n = n; } } ${BIND}
      function test() {
        const c = new C(1); return c.n + ':' + Reflect.construct(B, [2]).n;
      }`,
      [],
    ));

  it("terminates when one bind site can wrap its own result", () =>
    check(
      `${CLASS} function test() {
      var B = Counter;
      for (var i = 0; i < 3; i++) B = B.bind(null, 7);
      return new B().n;
    }`,
      [],
    ));

  it("terminates when two bind sites can wrap each other's results", () =>
    check(
      `${CLASS} function test() {
        var A = Counter, B = Counter;
        for (var i = 0; i < 3; i++) { A = B.bind(null, 1); B = A.bind(null, 2); }
        return new A().n + new B().n;
      }`,
      [],
    ));

  it.each([
    ["directly", "", "C"],
    ["from a destructuring binding", "const {constructor: Alias} = c;", "Alias"],
  ])("keeps a class general when split also constructs it %s", (_, read, target) =>
    check(
      `var total = 0;
      var C = class C { constructor() { this.n = 1; total += this.n; } exec() { return null; } };
      function test() {
        const c = new C(); c.exec();
        ${read}
        const r = /,/; r["con" + "structor"] = { [Symbol.species]: ${target} }; 'a,b'.split(r);
        return total + ':' + c.n;
      }`,
      [],
    ),
  );

  it.each<readonly [what: string, top: string, result: string, sealed: readonly string[]]>([
    [
      "a local class with a captured value",
      "function make(x) { var C = class C { constructor() { this.n = x; } }; return new C().n; }",
      "make(1) + make(2)",
      [],
    ],
    [
      "a constructor reading its class name",
      "var C = class Inner { constructor() { this.n = Inner === C; } };",
      "new C().n",
      ["Inner"],
    ],
    [
      "a reassigned binding",
      "var C = class C { constructor() { this.n = 1; } }; var Saved = C; C = null;",
      "new Saved().n",
      ["C"],
    ],
    ["a let declaration", "let C = class C { constructor() { this.n = 1; } };", "new C().n", ["C"]],
    [
      "a computed name",
      'var n = 0; var C = class C { constructor() { this.n = n; } [(n++, "read")]() { return this.n; } };',
      "new C().read()",
      ["C"],
    ],
    [
      "an accessor",
      "var C = class C { constructor() { this.n = 1; } get twice() { return 2 * this.n; } };",
      "new C().twice",
      ["C"],
    ],
    [
      "a derived class",
      "class B { constructor() { this.n = 1; } } var C = class C extends B { constructor() { super(); this.n++; } };",
      "new C().n",
      ["C"],
    ],
    ["an instance initializer", "var C = class C { n = 2; constructor() { this.n++; } };", "new C().n", ["C"]],
    [
      "a static block",
      "var step = 1; var C = class C { static { step++; } constructor() { this.n = step; } };",
      "new C().n",
      ["C"],
    ],
    [
      "a private method",
      "var C = class C { #read() { return 7; } constructor() { this.n = this.#read(); } };",
      "new C().n",
      ["C"],
    ],
    ["new.target", "var C = class C { constructor() { this.n = new.target !== undefined; } };", "new C().n", []],
  ])("answers for %s", (_, top, result, sealed) => check(`${top} function test() { return ${result}; }`, sealed));
});
