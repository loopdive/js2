// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8731) §15.10 proper tail calls on the Prepared path: a call in tail position of strict code gives up its caller's
// frame, and with it the restore of `this`, the argument count and the extra arguments. The agreement programs look
// for a caller that sees its callee's values; the depth programs overflow the stack where one frame per call is kept.
// Each runs twice: alone, and with a class whose construction keeps the invocation state in globals.
import { describe, expect, it, vi } from "vitest";
import { irDynamic, irVal } from "../src/ir/core/nodes.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { IR_CLOSURE_EXTRAS_VECTOR, IR_CLOSURE_TAKE_NEW_TARGET } from "../src/ir/core/closure-invocation-callables.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";
import { preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

vi.setConfig({ testTimeout: 300_000 });

const AMBIENT = "class Ambient { constructor(a) { this.a = a; } }\nprint(new Ambient(1).a);\n";
const MODES = [
  ["alone", "print('start');\n"],
  ["beside a constructed class", AMBIENT],
] as const;

/** A dispatched target that changes all of the state, and functions that tail call it, one called directly. */
const TARGET = `
var target = { m: function () { "use strict"; return arguments.length; }, name: "target" };
function direct(n) { "use strict"; return target.m(n, 2, 3, 4, 5, 6); }
var viaValue = function (n) { "use strict"; return target.m(n, 2, 3, 4, 5); };
`;

const AGREEMENT: Record<string, string> = {
  "a caller's this, arguments and arguments.length after a direct call": `
function caller(a, b) {
  "use strict";
  var before = direct(1);
  print([before, this.name, arguments.length, arguments[0], arguments[1], arguments[2], a, b].join());
  for (var i = 0; i < 2; i++) { viaValue(i); direct(i); print([this.name, arguments.length, arguments[i + 1]].join()); }
}
caller.call({ name: "receiver" }, "x", "y", "z");
function sloppy(a) { direct(1); a = "written"; print([arguments[0], arguments.length, this.name].join()); }
sloppy.call({ name: "loose" }, "x", "y");
function rest(a, ...others) { direct(1); print([a, others.length, others[1]].join()); }
rest(1, 2, 3);
function defaults(a = direct(1), b = arguments.length, c = this) { print([a, b, c.name].join()); }
defaults.call({ name: "d" });
function counted(a) { return arguments.length + ":" + arguments[1]; }
direct(1); print(counted(1)); direct(1); print(counted(1, "extra"));
`,
  "a getter, a setter, a sort callback and a method of a class": `
var object = {
  name: "o",
  get g() { "use strict"; var self = this.name; direct(1); return target.m(self); },
  get own() { "use strict"; direct(1); return this.name; },
  set s(v) { "use strict"; direct(1); print([v, this.name, arguments.length].join()); return target.m(v); },
};
print(object.g); print(object.own); object.s = "v";
var compare = function (a, b) { "use strict"; return minus(a, b); };
var minus = function (a, b) { "use strict"; return a - b; };
print([5, 3, 9, 1].sort(compare).join());
print([1, 2].map(function (v) { "use strict"; direct(v); return this.name + arguments.length; }, object).join());
class Base { constructor(n) { this.n = n; } go(a) { return this.last(a, 2, 3); } last(...all) { return this.n + ":" + all.length; } }
class Derived extends Base { go(a) { return this.last(a, 2); } static make(n) { return new this(n); } }
print(new Derived("d").go(1)); print(Derived.make("e").last());
`,
  "constructors that read new.target": `
function Old(v) { "use strict"; direct(1); this.t = new.target === Old; this.v = v; return target.m(v); }
var old = new Old("v"); print([old.t, old.v, old instanceof Old].join());
function Gives(v) { "use strict"; return box(v); }
function box(v) { "use strict"; return { boxed: v }; }
print(new Gives("b").boxed);
function make(v) { "use strict"; return new Old(v); }
print(make("w").v);
class Named { constructor(a) { direct(1); this.t = new.target === Named; this.a = a; return nothing(); } }
var nothing = function () { "use strict"; return undefined; };
var named = new Named("n"); print([named.t, named.a, named instanceof Named].join());
function called() { "use strict"; return new.target === undefined; }
function fails() { "use strict"; return thrower(); }
var thrower = function () { "use strict"; throw new RangeError("deep"); };
try { new fails(); } catch (e) { print(e.message); }
print(called());
try { Named(); print("no error"); } catch (e) { print(e instanceof TypeError); }
`,
  "derived constructors": `
var nothing = function () { "use strict"; return undefined; };
var one = function () { "use strict"; return 1; };
class Base { constructor(n) { direct(1); this.n = n; return nothing(); } }
class Derived extends Base { constructor(a) { super(a); viaValue(1); this.after = this.n + a; return nothing(); } }
var d = new Derived("d", 2); print([d.after, d.n, d instanceof Derived].join());
class Primitive extends Base { constructor() { super(); return one(); } }
try { new Primitive(); print("no error"); } catch (e) { print(e instanceof TypeError); }
class Early extends Base { constructor() { return nothing(); } }
try { new Early(); print("no error"); } catch (e) { print(e instanceof ReferenceError); }
`,
  "handlers, cleanup and generators": `
var thrower = function (v) { "use strict"; throw v; };
function chain(v) { "use strict"; return thrower(v); }
function caught(v) { "use strict"; try { return thrower(v); } catch (e) { return "caught " + e + this.name + arguments.length; } }
print(caught.call({ name: "c" }, 1, 2));
function outer() { "use strict"; try { chain(1); } catch (e) { print([e, this.name, arguments.length].join()); } }
outer.call({ name: "o" }, 1, 2);
function last(v) { "use strict"; try { return target.m(v); } finally { print("finally " + v); } }
print(last(1));
function handled() { "use strict"; try { thrower(1); } catch (e) { return target.m(e, e); } }
print(handled());
var iterable = {
  [Symbol.iterator]() { return { next() { return { value: 1, done: false }; }, return() { print("closed"); return {}; } }; },
};
var shown = function (v) { "use strict"; print("called"); return v; };
function looped() { "use strict"; for (var v of iterable) { return shown(v); } }
print(looped());
function* generated() { "use strict"; yield 1; return shown(2); }
var g = generated(); g.next(); var step = g.next(); print([step.value, step.done].join());
Promise.resolve(3).then(function (v) { "use strict"; return shown(v); }).then(print);
var arrow = (v) => shown(v);
print(arrow(4));
function arms(v) { "use strict"; return v ? (print("left"), shown(5)) : v ?? shown(6); }
print(arms(1)); print(arms(0)); print(arms(undefined));
function slot(v) { "use strict"; return +target.m(v) + 1; }
print(slot(1)); print(typeof (function (v) { "use strict"; return !target.m(v); })(1));
`,
};

const DEPTH = 100000;
const DEEP = `
function self(n) { "use strict"; if (n === 0) return "self"; return self(n - 1); }
var even = function (n) { "use strict"; return n === 0 ? "even" : odd(n - 1, "extra"); };
var odd = function (n) { "use strict"; return n === 0 ? "odd" : even(n - 1); };
var logical = function (n) { "use strict"; return (n === 0 && "logical") || logical(n - 1); };
var comma = function (n) { "use strict"; if (n === 0) { return "comma"; } else { return n, comma(n - 1); } };
var concise = (() => { "use strict"; var f = (n) => (n === 0 ? "concise" : f(n - 1)); return f; })();
function A() {} function B() {}
A.prototype.go = function (n, other) { "use strict"; if (n === 0) return "A"; return other.go(n - 1, this); };
B.prototype.go = function (n, other) { "use strict"; if (n === 0) return "B"; return other.go(n - 1, this); };
class Walk { constructor() { this.end = "class"; } go(n) { if (n === 0) return this.end; return this.go(n - 1); } }
print([self(${DEPTH}), even(${DEPTH}), logical(${DEPTH}), comma(${DEPTH}), concise(${DEPTH})].join());
print([new A().go(${DEPTH}, new B()), new Walk().go(${DEPTH})].join());
`;
const DEEP_LINES = ["self,even,logical,comma,concise", "A,class"];

describe.each(MODES)("#8731 a program %s", (_mode, prelude) => {
  it.each(Object.entries(AGREEMENT))("keeps the values of %s", (_name, body) => printsAsNode(prelude + TARGET + body));
});

describe("#8731 one frame for a chain of tail calls", () => {
  // `self` alone reads no invocation state; beside `count` only `this` becomes a parameter.
  it.each([
    ["alone", ""],
    ["beside a direct call that counts its arguments", "function count() { return arguments.length; } count(1);\n"],
  ])("reaches a depth no stack holds, %s", async (_name, prelude) => {
    expect(await preparedLines(prelude + DEEP)).toEqual(DEEP_LINES);
  });
  it("keeps the frame of a sloppy function", async () => {
    await expect(
      preparedLines(`var f = function (n) { return n === 0 ? 0 : f(n - 1); }; print(f(3)); print(f(${10 * DEPTH}));`),
    ).rejects.toThrow(RangeError);
  });
});

describe("#8731 a numeric module", () => {
  const compiled = async (target: "standalone" | "wasi"): Promise<(n: number) => number> => {
    const source = "export function f(n: number): number { return n === 0 ? 1 : f(n - 1); }";
    const result = await compileAfterRpc(source, { ...preparedOptions(), target, fileName: "entry.ts" });
    return instantiatePreparedArtifact(result).instance.exports.f as (n: number) => number;
  };
  it("gives up its frames for the standalone target", async () => {
    expect((await compiled("standalone"))(10 * DEPTH)).toBe(1);
  });
  it("keeps them for WASI, whose engines are not tested with tail calls yet", async () => {
    const f = await compiled("wasi");
    expect(f(3)).toBe(1);
    expect(() => f(10 * DEPTH)).toThrow(RangeError);
  });
});

/** Exports whose direct calls tail call a method of `target`, and one that reads what the host's call gives it. */
const ENTRIES = `
var target = { m: function () { return arguments.length; }, e: function () { throw 1; }, k: 7 };
function direct() { return target.m(1, 2, 3); }
function fails() { return target.e(1, 2); }
var seen = 0;
Promise.resolve(1).then(function () { direct(); }).then(function () { seen = this ? 1 : 2; });
export function leave(): number { direct(); return 1; }
export function tail(): number { return target.m(); }
export function abrupt(): number { fails(); return 1; }
export function job(): number { return seen; }
export function read(): number { return this ? this.k : 0; }
export function write(): number { if (this) this.k = 9; return target.k; }
`;
describe("#8731 what the host calls starts clean", () => {
  const CLASS = "class Ambient { constructor(a) { this.a = a; } }\nvar am = new Ambient(1);\n";
  type Exports = Record<string, () => number>;
  const exportsOf = async (source: string, deferTopLevelInit: boolean): Promise<Exports> => {
    const options = { ...preparedOptions(), deferTopLevelInit, fileName: "entry.ts" };
    return instantiatePreparedArtifact(await compileAfterRpc(source, options)).instance.exports as Exports;
  };
  /** Each export that leaves state behind, and `read` and `write` after it. The jobs run at the end of the start. */
  const staysClean = (exports: Exports): void => {
    const clean = () => expect([exports.read!(), exports.write!()]).toEqual([0, 7]);
    clean();
    expect(exports.job!()).toBe(2);
    expect(exports.leave!()).toBe(1);
    clean();
    expect(exports.tail!()).toBe(0);
    clean();
    expect(() => exports.abrupt!()).toThrow();
    clean();
  };
  it.each([
    ["alone", ENTRIES],
    ["beside a constructed class", CLASS + ENTRIES],
    ["beside a rest parameter", `function rest(...all) { return all.length; }\nrest(1, 2);\n${ENTRIES}`],
    ["after a direct call at its top level", `${CLASS + ENTRIES}direct();`],
  ])("in a module %s", async (_name, source) => staysClean(await exportsOf(source, false)));
  it("where the host calls the module's start after an export", async () => {
    const exports = await exportsOf(`${CLASS + ENTRIES}direct();`, true);
    expect(() => exports.leave!()).toThrow();
    exports.__module_init!();
    staysClean(exports);
  });
});

describe("#8731 a function takes its frame at entry", () => {
  const ids = createTestIrFunctionIdentityFactory("issue-8731");
  const externref = irVal({ kind: "externref" });
  const callee = irUnitFuncRef(ids.next("callee"));
  const readers: Record<string, (builder: IrFunctionBuilder) => unknown> = {
    this: (b) => b.emitDynCurrentThis(true),
    "arguments.length": (b) => b.emitDynArgumentsLength(0),
    "the extra arguments": (b) => b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], externref),
    "new.target": (b) =>
      b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_TAKE_NEW_TARGET), [b.emitDynCurrentThis(true)], irDynamic()),
  };
  it.each(Object.entries(readers))("refuses a read of %s after a direct call or in a loop", (_name, read) => {
    const builder = (): IrFunctionBuilder => {
      const b = new IrFunctionBuilder(ids.next("reader"), []);
      b.openBlock();
      return b;
    };
    expect(() => read(builder())).not.toThrow();
    const after = builder();
    after.emitCall(callee, [], irDynamic());
    expect(() => read(after)).toThrow(/after the function's entry/);
    const nested = builder();
    expect(() => nested.collectBodyInstrs(() => void read(nested))).toThrow(/after the function's entry/);
  });
});
