//// field-order
class A {
  a = this.b;
  b = 1;
}
var r = new A().a;
var q = r;
//// static-order
class A {
  static a = A.b;
  static b = 1;
}
var r = A.a;
//// ctor-setter
class T {
  constructor(v) {
    this.size = v;
  }
  get size() {
    return this._s + "px";
  }
  set size(v) {
    this._s = v;
  }
}
var r = new T(1).size;
var q = r;
//// field-calls-method-ctor
class A {
  a = this.m();
  constructor() {
    this.x = 1;
  }
  m() {
    return this.x;
  }
}
var r = new A().a;
//// ctor-default
class A {
  constructor(a = this.m()) {
    this.x = 1;
    this.a = a;
  }
  m() {
    return this.x;
  }
}
var r = new A().a;
//// computed-method
var op = ["max", "min"];
for (const o of op) {
  var r = Math[o](1, 2);
  var q = r;
}
//// computed-string-method
var m = "toUpper" + "Case";
var r = "abc"[m]();
var q = r;
//// computed-length
var k = "len" + "gth";
var r = [1, 2][k];
var s = "abc"[k];
var q = r,
  z = s;
var a = ["x"];
var u = a[k];
//// from-length
var a = Array.from({ length: 3 });
for (const v of a) {
  var r = v;
}
var b = Array.from({ length: 3 }, (v, i) => v);
//// delete-elem
var a = [1, 2];
delete a[0];
for (const v of a) {
  var r = v;
}
a.concat();
var [x] = a;
//// length-grow
var a = [1];
a.length = 3;
for (const v of a) {
  var r = v;
}
[...a].map((e) => {
  var z = e;
});
//// negative-key
var o = {};
var i = -1;
o[i] = "s";
var r = o["-1"];
var p = { "-1": 5 };
var s = p[i];
var f = 1.5;
o[f] = true;
var t = o["1.5"];
//// symbol-spread
var s = Symbol();
var a = { [s]: 1 };
var b = { ...a };
var r = b[s];
var c = Object.assign({}, a);
var q = c[s];
//// string-spread
var o = { ..."ab" };
var r = o[0];
var q = o["1"];
//// mapped-args
function f(a) {
  a = "s";
  return arguments[0];
}
var r = f(1);
var q = r;
//// mapped-args2
function f(a) {
  a = "s";
  var x = [].slice.call(arguments);
  return x[0];
}
var r = f(1);
//// defprop-undefined
var o = { x: 1 };
Object.defineProperty(o, "x", { value: undefined });
var r = o.x;
//// reflect-set
var o = { x: 1 };
Reflect.set(o, "x", "s");
var r = o.x;
//// reflect-defprop
var o = { x: 1 };
Reflect.defineProperty(o, "x", { value: "s" });
var r = o.x;
//// definegetter
var o = { x: 1 };
o.__defineGetter__("x", () => "s");
var r = o.x;
//// error-cause
var e = new Error("x", { cause: 5 });
var r = e.cause;
class E extends Error {
  constructor(m, c) {
    super(m, { cause: c });
  }
}
var q = new E("a", 1).cause;
//// aggregate
var e = new AggregateError([1], "m");
var r = e.errors;
//// url-error
try {
  new URL("bad");
} catch (e) {
  var r = e.code;
}
//// iterator-helpers
var r = [1, 2]
  .values()
  .map((x) => x + 1)
  .toArray();
var q = r;
function* g() {
  yield 1;
}
var z = g().take(1);
var y = z;
//// iterator-self
var it = [1].values();
var r = it[Symbol.iterator]();
var q = r;
function* g() {
  yield 1;
}
var z = g()[Symbol.iterator]();
var w = z;
//// generator-proto
function* g() {
  yield 1;
}
g.prototype.hello = function () {
  return 1;
};
var r = g().hello();
var q = r;
