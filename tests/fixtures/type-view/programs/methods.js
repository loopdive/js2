//// lib-object
export const api = {
  f(x) {
    return x;
  },
};
api.f(1);
//// getter-in-subclass
class V {
  constructor() {
    this.kind = "v";
  }
}
class W extends V {
  get kind() {
    return 5;
  }
  set kind(v) {}
}
const r = new W().kind;
const q = r;
//// getter-proto-assign
function P(x) {
  this.x = x;
}
P.prototype = {
  get x() {
    return "g";
  },
  set x(v) {},
};
const r = new P(1).x;
const q = r;
//// tolocalestring
const o = {
  toLocaleString() {
    const x = 1;
    return "s" + x;
  },
};
const r = [o].toLocaleString();
const n = [1].toLocaleString();
//// obj-tolocale-tostring
const c = { constructor: 1, a: 2 };
const k = "a";
const r = c[k];
//// const-key
const FIELD = "name";
class A {
  constructor() {
    this.name = 1;
  }
}
const a = new A();
const r = a[FIELD];
const fn = function foo() {};
const s = fn[FIELD];
const e = new Error("m");
const m = e["mess" + "age"],
  nm = e[FIELD];
const d = "getTime";
const t = new Date(0)[d]();
const z = [3, 1];
const w = z["so" + "rt"]();
const map = new Map();
map["set"]("a", 1);
const meth = "set";
map[meth]("b", "s");
const g = map.get("b");
const g2 = g;
//// computed-push
const m = "push";
const a = [1];
a[m]("s");
const r = a[1];
const q = r;
//// for-method-names
const a = [];
for (const m of ["push", "unshift"]) {
  a[m]("x");
}
const r = a[0];
const q = r;
for (const v of a) {
  const z = v;
}
//// size-by-key
const s = new Set([1]);
const p = "size";
const r = s[p];
const q = r;
//// switch-fall
function f(x) {
  switch (typeof x) {
    case "number":
      return x + 1;
    case "string":
      return x.length;
  }
}
const r = [f(1), f("a"), f(null)];
r.map((v) => v);
//// iterator-return
const it = {
  i: 0,
  next() {
    return { value: this.i++, done: this.i > 3 };
  },
  return(v) {
    const z = v;
    return {};
  },
  [Symbol.iterator]() {
    return this;
  },
};
for (const x of it) {
  if (x) break;
}
const [a] = it;
//// gen-return-value
function* g() {
  yield 1;
  return "s";
}
const it = g();
const a = it.next().value;
const b = it.next().value;
const c = it.next().value;
function* h() {
  const r = yield* g();
  const z = r;
}
for (const v of h()) {
  const y = v;
}
//// gen-throw
function* g() {
  try {
    yield 1;
  } catch (e) {
    const z = e;
    yield z;
  }
}
const it = g();
it.next();
const r = it.throw("boom").value;
const q = r;
//// class-static-this
class A {
  static n = 1;
  static m = this.n + 1;
  static {
    this.k = "s";
  }
  static get g() {
    return this.k;
  }
}
const r = [A.n, A.m, A.k, A.g];
class B extends A {}
const s = [B.n, B.g];
s.map((v) => v);
//// accessor-inherit-one-side
class A {
  get x() {
    return 1;
  }
}
class B extends A {
  set x(v) {}
}
const r = new B().x;
const q = r;
//// arr-like
const al = { length: 2, 0: "a", 1: 5 };
const r = Array.prototype.map.call(al, (v) => v)[0];
const j = Array.prototype.join.call(al);
const s = [].slice.call(al)[1];
const t = Array.from(al)[0];
Array.prototype.push.call(al, true);
const u = al[2];
const w = [].concat(al)[0];
const x = w;
//// fill-obj
const g = Array.from({ length: 2 }, () => []);
g[0].push(1);
const r = g[0][0];
const a = Array(3);
for (const v of a) {
  const z = v;
}
const b = [...Array(2)].map((_, i) => i);
const c = [...Array(2).keys()];
const d = c[0];
a.forEach((v) => v);
//// spread-iterables
const a = [..."ab", ...new Set([1]), ...new Map([["k", true]]), ...[null]];
for (const v of a) {
  const z = v;
}
const m = Math.max(...a.map((x) => 1));
function f(...r) {
  return r[0];
}
const q = f(...a);
const z = f(...[], "s");
//// arguments-forward
function a() {
  return b.apply(this, arguments);
}
function b(x, y) {
  return [x, y];
}
const r = a(1, "s");
const q = r[0];
function c() {
  const args = Array.prototype.slice.call(arguments, 1);
  return args[0];
}
const z = c(1, "s");
const zz = z;
function d() {
  let s = 0;
  for (let i = 0; i < arguments.length; i++) s += arguments[i];
  return s;
}
const dd = d(1, 2);
//// default-param-scope
let n = 0;
function f(a = n++, b = a + "s", { c = b } = {}) {
  return [a, b, c];
}
f().map((v) => v);
f(undefined, null, { c: true }).map((v) => v);
//// array-sort-default
const a = [
  {
    k: 1,
    toString() {
      const q = this.k;
      return "x" + q;
    },
  },
  2,
];
a.sort();
const r = a[0];
const s = `${a[0]}` + a[1];
const t = a + "";
const v =
  {
    valueOf() {
      return 5;
    },
  } * 2;
const w = {
  [Symbol.toPrimitive](h) {
    const z = h;
    return z;
  },
};
const x = `${w}`,
  y = w + 1,
  y2 = +new Date(5);
//// proxies
const t = { a: 1 };
const p = new Proxy(t, {
  get(o, k, r) {
    const z = k;
    return o[k];
  },
  set(o, k, v) {
    o[k] = v;
    return true;
  },
});
p.a = "s";
const r = t.a;
const q = p.a;
const z2 = r;
//// proxy-default-set
const t = { a: 1 };
const p = new Proxy(t, {});
p.a = "s";
const r = t.a;
const q = r;
//// object-wrapper
const t = { a: 1 };
const w = Object(t);
w.a = "s";
const r = t.a;
const q = r;
//// assign-returns
const t = { a: 1 };
const w = Reflect.construct(function () {
  this.z = 1;
}, []);
const z = w.z;
const u = Reflect.ownKeys(t)[0];
Reflect.set(t, "a", "s");
const r = t.a;
const q = r;
Reflect.setPrototypeOf(t, { late: 5 });
const l = t.late;
const ll = l;
//// toSorted-objs
const a = [{ n: 1 }];
const r = a.toSorted((x, y) => x.n - y.n)[0].n;
const f = a.flatMap((x) => [x.n]);
const ff = f[0];
const e = Object.entries({ a: 1 }).map(([k, v]) => k + v);
const g = Object.groupBy(a, (x) => x.n);
//// timers
let x;
setTimeout(
  function (a) {
    const z = a;
    const t = this;
    x = a;
  },
  0,
  "arg",
);
const later = () => x;
queueMicrotask(() => {
  const u = later();
});
//// getter-define-class
class A {}
Object.defineProperty(A.prototype, "lazy", {
  get() {
    const v = 5;
    Object.defineProperty(this, "lazy", { value: v });
    return v;
  },
  configurable: true,
});
const a = new A();
const r = [a.lazy, a.lazy];
Object.defineProperties(a, { m: { value: "x" }, n: { get: () => true } });
const s = [a.m, a.n];
s.map((v) => v);
//// string-object
const s = new String("ab");
const l = s.length,
  c = s[0],
  v = s.valueOf(),
  t = typeof s;
for (const x of s) {
  const z = x;
}
const n = new Number(5) + 1;
const b = Object("x").length;
String.prototype.shout = function () {
  return this.toUpperCase() + "!";
};
const h = "a".shout();
const hh = h;
//// call-super-obj
const base = {
  hi() {
    return "b";
  },
};
const o = {
  __proto__: base,
  hi() {
    return super.hi() + 1;
  },
};
const r = o.hi();
const q = r;
const o2 = {
  hi() {
    return super.toString();
  },
};
const t = o2.hi();
//// label-fn-return
const r = (() => {
  a: {
    if (1) break a;
    return "s";
  }
})();
const q = r;
const s = (() => {
  try {
    return 1;
  } finally {
    return "f";
  }
})();
const u = (function () {
  for (;;) {
    break;
  }
})();
//// catch-types
const f = (x) => {
  if (x === 1) throw { a: 1 };
  if (x === 2) throw null;
  return x.y.z;
};
for (const i of [1, 2, 3]) {
  try {
    f(i);
  } catch (e) {
    const a = e;
    const b = e?.a;
  }
}
new Promise(() => {
  throw "p";
}).catch((e) => {
  const q = e;
});
Promise.reject(5).then(null, (e) => {
  const q = e;
});
//// uninit-let
let a;
const f = () => a;
const r = f();
a = 1;
const s = f();
class X {
  #p;
  get p() {
    return this.#p;
  }
  q;
}
const t = new X().p,
  u = new X().q;
const w = [r, t, u];
//// tostring-numeric-key
const o = {};
o[1] = "a";
o["1"] = 5;
const r = o[1];
o[-1] = true;
const s = o["-1"];
const i = 0.5;
const p = { 0.5: null };
const t = p[i];
const k = 1e21;
const q = { "1e+21": 1 };
const u = q[k];
const uu = [t, u, s];
//// neg-literal
const at = -1;
const o = { "-1": "left", 0: "mid", 1: "right" };
const r = o[at];
const q = r;
const c = o[Math.sign(-5)];
const d = c;
//// cmp-sort
const o = { "-1": "left" };
const c = o[[1].indexOf(2)];
const d = c;
//// null-proto-map
const d = Object.create(null);
d["constructor"] = 1;
const k = "x" + 1;
d[k] = "s";
const r = d[k],
  z = d.constructor,
  y = d.toString;
const w = [r, z, y];
//// key-constructor
const counts = {};
for (const w of ["constructor", "a"]) {
  const prev = counts[w];
  counts[w] = (prev || 0) + 1;
}
const r = counts["a"];
const q = counts["constructor"];
//// called-by-eval
function f() {
  "use strict";
  const t = this;
  return t === undefined;
}
new f();
eval("f();");
//// name-of-the-browser
class Node {
  constructor(v) {
    this.v = v;
  }
}
let length;
for ([...{ length }] of [[]]) {
  const q = length;
}
const r = new Node(1).v;
