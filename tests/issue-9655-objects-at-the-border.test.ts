// #9655 — boxes in one memory: an object is shared, handed over or copied, and no box changes one of another.
import { describe, expect, it } from "vitest";

import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { keepObjectsApart, type SharedMemoryOptions } from "../src/isolate/merged/index.js";
import { ts } from "../src/ts-api.js";

/** What the package and the function `f` of the app do; `copies` and `handedOver` as they stand in the source. */
type Case = readonly [title: string, pkg: string, app: string, expected: string | Expected];
interface Expected {
  readonly copies?: readonly string[];
  readonly handedOver?: readonly string[];
}

const CHANGES = "export function change(o) { o.x = 1; return 2; }";
const APP = (body: string): string => `import { change } from "./pkg.js"; export function f(c) { ${body} }`;

const check = (files: Record<string, string>, expected: string | Expected, options?: SharedMemoryOptions): void => {
  const run = () => keepObjectsApart(files, "app.js", options);
  if (typeof expected === "string") {
    expect(run).toThrow(expected);
    return;
  }
  const { copies, handedOver } = run();
  const texts = (places: readonly { text: string }[]) => places.map(({ text }) => text);
  expect({ copies: texts(copies), handedOver: texts(handedOver) }).toEqual({ copies: [], handedOver: [], ...expected });
};

const cases = (list: readonly Case[]): void =>
  it.each(list)("%s", (_, pkg, app, expected) => check({ "pkg.js": pkg, "app.js": app }, expected));

describe("#9655 objects between boxes in one memory", () => {
  describe("shares what no other box changes", () => {
    cases([
      [
        "an argument",
        "export function change(o) { return o.x; }",
        APP("const o = { x: 3 }; return change(o) + o.x;"),
        {},
      ],
      [
        "a typed array, while the package fills one of its own",
        "export function change(o) { const t = new Uint8Array(3); t[0] = o[0]; return t[0]; }",
        APP("const o = new Uint8Array(3); return change(o) + o[0];"),
        {},
      ],
      [
        "an instance that changes itself",
        "export class change { n = 0; inc() { this.n++; } }",
        APP("const o = new change(); o.inc(); return o.n;"),
        {},
      ],
      [
        "a closure with a state of its own",
        "export function change() { const s = { n: 0 }; return { inc() { s.n++; return s.n; } }; }",
        APP("const o = change(); o.inc(); return o.inc();"),
        {},
      ],
      [
        "an instance of a class that extends one of the package",
        "export class change { constructor() { this.a = 1; } }",
        'import { change } from "./pkg.js"; class D extends change { set() { this.a = 2; } } export function f() { const d = new D(); d.set(); d.a = 3; return d.a; }',
        {},
      ],
      [
        "a key of a WeakMap",
        "const seen = new WeakMap(); export function change(o) { seen.set(o, 1); }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        {},
      ],
    ]);
  });

  describe("hands over what its maker does not use again", () => {
    cases([
      ["a literal", CHANGES, APP("return change({ x: 3 });"), { handedOver: ["o.x = 1"] }],
      ["a name", CHANGES, APP("const o = { x: 3 }; o.x = 4; return change(o);"), { handedOver: ["o.x = 1"] }],
      [
        "a new object in each turn of a loop",
        CHANGES,
        APP("for (let i = 0; i < 3; i++) { const o = { x: i }; change(o); } return 1;"),
        { handedOver: ["o.x = 1"] },
      ],
      [
        "a result",
        "export function change() { const list = []; list.push(1); return list; }",
        APP("const list = change(); list.push(2); return list.length;"),
        { handedOver: ["list.push(2)"] },
      ],
    ]);
  });

  const changed = "changes an object of another box";

  describe("copies what its maker uses again", () => {
    const copied = (text = "o"): Expected => ({ copies: [text] });
    cases([
      ["read later", CHANGES, APP("const o = { x: 3 }; change(o); return o.x;"), copied()],
      ["read in the same statement", CHANGES, APP("const o = { x: 3 }; return change(o) + o.x;"), copied()],
      ["passed in a loop", CHANGES, APP("const o = { x: 3 }; while (c--) change(o); return 1;"), copied()],
      ["used in finally", CHANGES, APP("const o = { x: 3 }; try { return change(o); } finally { o.x = 5; }"), copied()],
      ["held by a closure", CHANGES, APP("const o = { x: 3 }; const g = () => o.x; change(o); return g();"), copied()],
      ["under another name", CHANGES, APP("const o = [3]; const p = o.sort(); change(o); return p.x;"), copied()],
      [
        "from the caller",
        CHANGES,
        'import { change } from "./pkg.js"; export function f(o) { change(o); return o.x; }',
        copied(),
      ],
      [
        "one of two",
        CHANGES,
        APP("const o = { x: 1 }; const p = { x: 2 }; change(c ? o : p); return o.x;"),
        copied("c ? o : p"),
      ],
      [
        "inside another",
        "export function change(o) { o.list.push(1); }",
        APP("const o = { list: [] }; change(o); return o.list.length;"),
        copied(),
      ],
      [
        "elements of a spread",
        "export function change(a, b) { b.x = 1; }",
        APP("const o = [{ x: 1 }, { x: 2 }]; change(...o); return o[1].x;"),
        copied(),
      ],
      [
        "a typed array",
        "export function change(o) { o.subarray(1).fill(3); }",
        APP("const o = new Uint8Array(3); change(o); return o[1];"),
        copied(),
      ],
      [
        "data of unknown shape",
        "export function change(o) { o.a.b = 1; }",
        APP('const o = JSON.parse("{}"); change(o); return o.a.b;'),
        copied(),
      ],
      [
        "passed on inside the package",
        "const id = (o) => [o].map((x) => x)[0]; export function change(o) { id(o).x = 1; }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "frozen",
        "export function change(o) { Object.freeze(o); }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "by Object.assign",
        "export function change(o) { Object.assign(o, { x: 2 }); }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "by delete",
        "export function change(o) { delete o.x; }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "by a pattern",
        "export function change(o) { [o.x] = [1]; for (o.y of [2]); }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "a list that the package keeps",
        "const list = [1]; export function change() { return list; }",
        APP("const l = change(); l.push(2); return change().length;"),
        { copies: ["change()", "change()"] },
      ],
      [
        "an argument of a callback",
        "export function change(g) { const o = { x: 1 }; g(o); return o.x; }",
        APP("return change((p) => { p.x = 2; });"),
        copied(),
      ],
    ]);

    it("changed later, by another function of the package", () =>
      check(
        {
          "pkg.js":
            "const kept = []; export function keep(o) { kept.push(o); } export function change() { kept[0].x = 2; }",
          "app.js":
            'import { change, keep } from "./pkg.js"; export function f() { const o = { x: 1 }; keep(o); change(); return o.x; }',
        },
        copied(),
      ));

    it.each([
      ["a function", "export default (o) => { o.x = 1; };"],
      ["a function of another file", 'export { default } from "./other.js";', "export default (o) => { o.x = 1; };"],
    ])("of a default export: %s", (_, pkg, other = "export {};") =>
      check(
        {
          "pkg/index.js": pkg,
          "pkg/other.js": other,
          "app.js":
            'import change from "./pkg/index.js"; export function f() { const o = { x: 3 }; change(o); return o.x; }',
        },
        copied(),
        { boxOf: (file) => file.split("/")[0]! },
      ),
    );

    cases([
      [
        "given by a generator in data of unknown shape",
        "export function change(o) { const j = JSON.parse('{}'); j.k = function* () { yield o; }; for (const each of j.k()) each.x = 7; }",
        APP("const o = { x: 3 }; change(o); return o.x === 3 ? 3 : 0;"),
        copied(),
      ],
      [
        "kept in data of unknown shape",
        "export function change(o) { const j = JSON.parse('{}'); j.a = o; const k = Object.create(j); k.a.x = 7; }",
        APP("const o = { x: 3 }; change(o); return o.x;"),
        copied(),
      ],
      [
        "made where instances of the package are made too",
        "export class Model {} export function change(o) { o.x = 7; }",
        'import { change, Model } from "./pkg.js"; const make = (p, x) => { const r = Object.create(p); r.x = x; return r; }; export function f() { make(Model.prototype, 1); const o = make({}, 3); change(o); return o.x; }',
        "an instance of a class",
      ],
      [
        "while an iterator over it lives",
        "export function change(o) { o[0] = 7; }",
        APP("const o = [3]; const it = o.values(); change(o); return it.next().value;"),
        copied(),
      ],
      [
        "in a chain that may stop",
        "const kept = { list: [] }; export function change() { return kept; }",
        APP("change?.().list.push(1); const l = change?.().list; l.push(1); return change().list;"),
        changed,
      ],
    ]);

    it("but not if copies are refused", () =>
      check(
        { "pkg.js": CHANGES, "app.js": APP("const o = { x: 3 }; change(o); return o.x;") },
        "app.js:1: o gives another box an object that both boxes use",
        { refusesCopies: true },
      ));
  });

  describe("refuses what it can neither share nor copy", () => {
    cases([
      [
        "an object with a method",
        CHANGES,
        APP("const o = { g() {} }; change(o); return o.x;"),
        "gives another box a function",
      ],
      [
        "an instance of a class",
        CHANGES,
        `class K { x = 1; } ${APP("const o = new K(); change(o); return o.x;")}`,
        "an instance of a class",
      ],
      [
        "a Map",
        "export function change(o) { o.delete(1); }",
        APP("const o = new Map(); change(o); return o.size;"),
        "of the type Map",
      ],
      ["a variable of the package", "export const change = [1];", APP("change.push(2); return 1;"), changed],
      ["a class of the package", "export class change {}", APP("change.prototype.x = 1; return 1;"), changed],
      [
        "something thrown",
        "export function change(g) { try { g(); } catch (e) { e.x = 1; } }",
        APP("const o = { x: 1 }; change(() => { throw o; }); return o.x;"),
        changed,
      ],
      ["a callback of a built-in", CHANGES, APP("const o = [{ x: 1 }]; o.forEach(change); return o[0].x;"), changed],
      [
        "a namespace of another box",
        CHANGES,
        'import * as pkg from "./pkg.js"; export function f() { pkg.change({}); }',
        "as a namespace",
      ],
      [
        "the name of the copying function",
        CHANGES,
        APP("const js2\\u0024copy0 = 1; return js2$copy0;"),
        "uses a name that starts with js2$",
      ],
    ]);

    const read = "const o = { x: 3 }; change(o); return o.x;";
    const bytes = "const o = new Uint8Array([3]); change(o); return o[0];";
    cases([
      [
        "an object in data of unknown shape",
        "export function change(o) { const j = JSON.parse('{}'); j.a = o; const k = { ...j }; k.a.x = 7; }",
        APP("const o = { g() {}, x: 3 }; change(o); return o.x;"),
        "a function",
      ],
      [
        "an iterator that the maker still uses",
        "export function change(o) { o.next(); }",
        APP("const o = [1, 2].values(); change(o); return [...o];"),
        "an iterator",
      ],
      [
        "the error of a promise that both wait for",
        "export async function change(p) { try { await p; } catch (e) { e.code = 'z'; } }",
        APP("const p = (async () => { null.x; })(); change(p); return p;"),
        changed,
      ],
      ["a change through a proxy", "export function change(o) { new Proxy(o, {}).x = 1; }", APP(read), changed],
      [
        "what a trap of a proxy gives",
        "export function change(o) { new Proxy({}, { get() { return o; } }).z.x = 7; }",
        APP(read),
        changed,
      ],
      [
        "what a reviver gives",
        "export function change(o) { JSON.parse('[1]', (k, v) => (k === '0' ? o : v))[0].x = 7; }",
        APP(read),
        changed,
      ],
      [
        "what a replacer sees",
        "export function change(o) { JSON.stringify([1], function (k, v) { this.x = 7; return o; }); }",
        APP(read),
        changed,
      ],
      [
        "a result of yield*",
        "function* h(o) { return o; } function* g(o) { (yield* h(o)).x = 7; } export function change(o) { g(o).next(); }",
        APP(read),
        { copies: ["o"] },
      ],
      [
        "an array that a view takes the memory of",
        "class V extends Uint8Array {} export function change(o) { new V(o.buffer)[0] = 7; }",
        APP(bytes),
        { copies: ["o"] },
      ],
      [
        "a buffer that the package makes a view of",
        "export function change(b) { new Uint8Array(b)[0] = 7; }",
        APP("const o = new Uint8Array([3]); change(o.buffer); return o[0];"),
        "an object of the type ArrayBuffer",
      ],
      [
        "a buffer of the package",
        "const t = new Uint8Array([3]); export const change = () => t.buffer;",
        APP("new Uint8Array(change())[0] = 7;"),
        "an object of the type ArrayBuffer",
      ],
      [
        "a DataView of the package",
        "const d = new DataView(new ArrayBuffer(1)); export const change = () => d;",
        APP("change().setInt8(0, 7);"),
        "an object of the type DataView",
      ],
      [
        "a view of the class of the package on the memory of the app",
        "export class change extends DataView { set() { this.setInt8(0, 7); } }",
        APP("const o = new Uint8Array([3]); new change(o.buffer).set(); return o[0];"),
        changed,
      ],
      [
        "`buffer` through `super`",
        "class V extends Uint8Array { m() { return super.buffer; } } export function change(o) { new Uint8Array(V.prototype.m.call(o))[0] = 7; }",
        APP(bytes),
        { copies: ["o"] },
      ],
      [
        "the memory that a clone takes over",
        "export function change(o) { structuredClone(0, { transfer: [o.buffer] }); }",
        APP(bytes),
        "a copy does not help",
      ],
      [
        "a pattern without names that takes values",
        "export function change(o) { [,] = o; }",
        APP("const o = [1, 2].values(); change(o); return [...o];"),
        "an iterator",
      ],
      [
        "a method that takes the values of an unknown iterator",
        "export function change(o) { o.forEach(() => {}); }",
        APP("const o = JSON.parse('[1]').values(); change(o); return [...o];"),
        { copies: ["o"] },
      ],
      [
        "`Object.groupBy` of an iterator",
        "export function change(o) { Object.groupBy(o, () => 1); }",
        APP("const o = [1, 2].values(); change(o); return [...o];"),
        "an iterator",
      ],
      [
        "an object that inherits from one of the package",
        "export const proto = {}; export function change(o) { o.x = 7; }",
        `import { change, proto } from "./pkg.js"; export function f() { const o = Object.create(proto); o.x = 3; change(o); return o.x; }`,
        "an instance of a class",
      ],
      [
        "the methods of a class that extends one of the package",
        "export class change { constructor() { Object.getPrototypeOf(this).m = () => 7; } }",
        `class D extends change { m() { return 3; } } ${APP("return new D().m();")}`,
        changed,
      ],
      [
        "a method taken from a typed array",
        "export function change(o) { Uint8Array.prototype.fill.call(o, 7); }",
        APP(bytes),
        { copies: ["o"] },
      ],
      [
        "a global that both use",
        "export function change() { shared.x = 7; }",
        APP("const o = { x: 3 }; globalThis.shared = o; change(); return o.x;"),
        changed,
      ],
      [
        "what a settled promise holds",
        "export async function change(o) { (await Promise.allSettled([Promise.reject(o)]))[0].reason.x = 7; }",
        APP(read),
        changed,
      ],
    ]);

    it("a function from a namespace of the package", () =>
      check(
        {
          "pkg/util.js": CHANGES,
          "pkg/index.js": 'import * as util from "./util.js"; export const go = util.change;',
          "app.js":
            'import { go } from "./pkg/index.js"; export function f() { const o = { x: 1 }; go(o); return o.x; }',
        },
        changed,
        { boxOf: (file) => file.split("/")[0]! },
      ));
  });

  it("knows without boxes that a generator function which others have gets values from them", () => {
    const source = `function* g(p) { use(p); } g.prototype.a = 1; g.prototype.b = 2;
      function use(q) { return q; } export const h = { g };`;
    const options = { allowJs: true, skipSemanticDiagnostics: true };
    const { entryFile, checker } = analyzeMultiSource({ "a.js": source }, "a.js", undefined, options);
    const use = entryFile.statements.filter(ts.isFunctionDeclaration).find(({ name }) => name!.text === "use")!;
    const given = (use.body!.statements[0] as ts.ReturnStatement).expression!;
    expect(knownTypes(entryFile, checker).expression(given).open?.reason).toBe("value from outside the file");
  });

  it("gives copies that run like the original", async () => {
    const values = `{ n: 1.5, text: "a", yes: true, no: null, list: [1, { deep: 2 }], bytes: new Uint8Array([7, 8]) }`;
    const { files } = keepObjectsApart(
      {
        "pkg.js":
          "export function change(o) { o.list[1].deep = 9; o.bytes[0] = 9; o.added = 1; return JSON.stringify(o); }",
        "app.js": `import { change } from "./pkg.js"; export function f() { const o = ${values}; const seen = change(o); return [seen, JSON.stringify(o)]; }`,
      },
      "app.js",
    );
    const url = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
    const app = files["app.js"]!.replace("./js2-copies/0.js", url(files["js2-copies/0.js"]!)).replace(
      "./pkg.js",
      url(files["pkg.js"]!),
    );
    const { f } = await import(/* @vite-ignore */ url(app));
    expect(f()).toEqual([
      '{"n":1.5,"text":"a","yes":true,"no":null,"list":[1,{"deep":9}],"bytes":{"0":9,"1":8},"added":1}',
      '{"n":1.5,"text":"a","yes":true,"no":null,"list":[1,{"deep":2}],"bytes":{"0":7,"1":8}}',
    ]);
  });
});
