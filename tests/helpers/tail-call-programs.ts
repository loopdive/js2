// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8731, #10013) Programs whose strict functions call in tail position. Each prints its answers with `print`. */

/** A dispatched target that changes all of the state, and functions that tail call it, one called directly. */
export const TARGET = `
var target = { m: function () { "use strict"; return arguments.length; }, name: "target" };
function direct(n) { "use strict"; return target.m(n, 2, 3, 4, 5, 6); }
var viaValue = function (n) { "use strict"; return target.m(n, 2, 3, 4, 5); };
`;

export const AGREEMENT: Record<string, string> = {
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

export const DEPTH = 100000;
export const DEEP = `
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
export const DEEP_LINES = ["self,even,logical,comma,concise", "A,class"];
