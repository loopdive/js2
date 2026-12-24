//// cjs-exports-object
const api = {
  parse(x) {
    return x;
  },
};
module.exports = api;
api.parse(1);
//// cjs-callbacks
const { EventEmitter } = require("events");
const e = new EventEmitter();
e.on("x", function (d) {
  var z = d;
  return z;
});
e.emit("x", 5);
//// cjs-object-callbacks
const { Writable } = require("stream");
const w = new Writable({
  write(chunk, enc, cb) {
    var z = chunk;
    cb();
  },
});
w.write("abc");
//// cjs-nested
const util = require("util");
const o = {
  [util.inspect.custom](d, opts) {
    return "X" + d;
  },
};
util.inspect(o);
//// cjs-nested2
const { pipeline } = require("events");
const u = require("util");
class A {
  toJSON() {
    return 1;
  }
  visit(n) {
    return n;
  }
}
const c = u.callbackify;
const vm = require("vm");
const ctx = {
  log(v) {
    var q = v;
    return q;
  },
};
vm.runInNewContext("log('s')", ctx);
//// cjs-vm-class
const vm = require("vm");
class C {
  log(v) {
    var q = v;
    return q;
  }
}
const c = new C();
c.log(1);
vm.runInNewContext("c.log('s')", { c });
//// classes
class Shape {
  constructor(n) {
    this.name = n;
  }
  area() {
    return 0;
  }
  toString() {
    return `${this.name}:${this.area()}`;
  }
  static make(...a) {
    return new this(...a);
  }
}
class Sq extends Shape {
  #s;
  static count = 0;
  constructor(s) {
    super("sq");
    this.#s = s;
    Sq.count++;
  }
  area() {
    return this.#s ** 2;
  }
  get side() {
    return this.#s;
  }
  set side(v) {
    this.#s = v;
  }
  static #p() {
    return "p";
  }
  static q() {
    return Sq.#p();
  }
  clone() {
    return new this.constructor(this.#s);
  }
  has(o) {
    return #s in o;
  }
}
const q = Sq.make(3);
q.side = 4;
const a = q.area(),
  b = String(q),
  c = q.clone().side,
  d = Sq.q(),
  e = q.has(q),
  f = Sq.count,
  g = q.constructor.name,
  h = `${q}`;
const all = [a, b, c, d, e, f, g, h, q instanceof Shape, q.clone()];
all.forEach((x) => {
  const y = x;
});
//// field-method-order
class A {
  a = this.m();
  b = 1;
  m() {
    return this.b;
  }
}
const r = new A().a;
const q = r;
//// field-method-order-sub
class Base {
  constructor() {
    this.init();
    this.done = true;
  }
  init() {}
}
class D extends Base {
  items = [1];
  init() {
    this.n = this.items;
  }
}
const d = new D();
const r = d.n;
const q = r;
//// closures
function counter() {
  let c;
  return {
    inc() {
      c = (c ?? 0) + 1;
      return c;
    },
    get v() {
      return c;
    },
    reset: () => {
      c = null;
    },
  };
}
const c = counter();
const u = c.v;
c.inc();
c.reset();
const w = c.v;
const z = [u, w];
z.map((x) => x);
//// destruct
const { a = 1, b: { c = "s", ...rest } = {}, ...others } = { b: { d: 1, e: "x" }, f: true, g: null };
const r = [a, c, rest.d, rest.e, others.f, others.g];
let [x, , y = 5, ...zs] = [1, 2, undefined, "a", null];
[x, y] = [y, x];
for (const { length } of ["ab"]) {
  const l = length;
}
const { length, 0: first } = "hey";
const p = first,
  p2 = length;
function f({ q, w = q } = {}, [s] = "t") {
  return [q, w, s];
}
f().map((v) => v);
f({ q: 1 }).map((v) => v);
for (const v of zs) {
  const t = v;
}
//// var-cond
function f(c) {
  if (c) {
    var x = 1;
  }
  return x;
}
const r = f(0);
function g(n) {
  switch (n) {
    case 0:
      var y = "s";
      break;
    default:
      return y;
  }
  return y;
}
const s = g(1);
function h() {
  for (var i = 0; i < 0; i++) {
    var t = 1;
  }
  return t;
}
const u = h();
const all = [r, s, u];
//// var-topcond
if (Math.random() > 2) {
  var x = 1;
}
var y = x;
try {
  throw 1;
  var z = 1;
} catch {}
var w = z;
//// arrays
const a = [3, 1, 2];
a.push("s");
const m = a.map((v, i, arr) => [v, i, arr.length]);
const f = m.flatMap((v) => v);
const g = f[0];
const s = a.sort((p, q) => (p > q ? 1 : -1));
const e = [];
for (const [i, v] of a.entries()) {
  e.push(i, v);
}
const rr = a.reduce((x, y) => x + y);
const r2 = a.reduce((x, y) => ({ ...x, [y]: 1 }), {});
const r3 = r2["1"];
const j = a.join(),
  l = a.lastIndexOf(1),
  at = a.at(-1),
  inc = a.includes(3),
  fl = a.findLast((v) => v === 9),
  c = a.concat([null], true);
c.forEach((v) => v);
const sp = a.splice(1, 2, true, null);
sp.forEach((v) => v);
a.forEach((v) => v);
const un = a.unshift(null),
  sh = a.shift(),
  po = a.pop();
const fi = new Array(3).fill(0).map((v) => v);
const h = [, 1];
for (const v of h) {
  const b = v;
}
const k = a[a.length],
  ks = [...a.keys()][0],
  ts = a.toSorted?.()[0],
  w = a.with?.(0, "q")[0],
  fr = Array.from("abc", (ch) => ch),
  fr2 = Array.from(new Set([1, "s"])),
  o = Array.of(1, 2)[0];
const n = [[1, ["s"]]].flat(2)[1];
//// maps
const m = new Map([
  ["a", 1],
  ["b", "s"],
]);
m.set("c", null);
const g = m.get("z"),
  h = m.has("a"),
  z = m.size;
for (const [k, v] of m) {
  const x = k,
    y = v;
}
m.forEach((v, k, mm) => [v, k, mm]);
const ks = [...m.keys()],
  vs = [...m.values()];
const s = new Set([1, "a"]);
s.add(true);
for (const v of s) {
  const q = v;
}
const d = s.delete(1);
s.forEach((v, k) => [v, k]);
const w = new WeakMap();
const key = {};
w.set(key, 1);
const wg = w.get(key);
const cp = new Set(s);
for (const v of cp) {
  const e = v;
}
const cm = new Map(m);
const cg = cm.get("a");
const c2 = new Map(Object.entries({ a: 1 })).get("a");
const st = s.union?.(new Set([5]));
//// strings
const s = "a-b";
const p = s.split("-");
const [x, y, zz] = p;
const m = s.match(/(a)(x)?/);
const m2 = m && m[2];
const r = s.replace(/(a)/g, (w, g1, off, str) => {
  const t = [w, g1, off, str];
  return off;
});
const c = s.charAt(0),
  cc = s.charCodeAt(9),
  cp = s.codePointAt(9),
  i = s[9],
  at = s.at(9),
  l = s.length;
for (const ch of s) {
  const h = ch;
}
const all = [...s.matchAll(/./g)].map((q) => [q[0], q.index]);
const re = /(?<n>a)/y;
const e = re.exec(s);
const n = e.groups.n,
  li = re.lastIndex,
  src = re.source,
  fl = re.flags,
  gl = re.global;
const nn = e.index;
const spl = "a1b".split(/(\d)|(x)/);
const tr = s.trim().padStart(9).toUpperCase();
const raw = String.raw`a\n${1}`;
const cmp = s.localeCompare("b");
const sw = s.startsWith("a");
const nrm = s.normalize();
const srch = s.search(/b/);
const none = "z".match(/a/);
const g = s.match(/a/g);
//// json
const o = JSON.parse('{"a":1}');
const a = o.a;
const t = JSON.stringify({
  toJSON(k) {
    return k;
  },
});
const u = JSON.stringify(undefined);
const v = JSON.stringify(
  { a: 1 },
  (k, x) => {
    const q = x;
    return x;
  },
  2,
);
const w = JSON.stringify([1], null, "  ");
//// objects
const o = {
  a: 1,
  get b() {
    return "s";
  },
  ["c" + 1]: true,
  d() {
    return this.a;
  },
  __proto__: { z: null },
};
const r = [o.a, o.b, o.c1, o.d(), o.z, o.zz];
const ks = Object.keys(o);
for (const [k, v] of Object.entries(o)) {
  const x = k,
    y = v;
}
for (const v of Object.values(o)) {
  const y = v;
}
const fe = Object.fromEntries([["a", 1]]);
const q = fe.a;
const cr = Object.create(
  { p: 1 },
  {
    q: { value: "s", enumerable: true },
    g: {
      get() {
        return this.p;
      },
    },
  },
);
const cc = [cr.p, cr.q, cr.g];
for (const k in cr) {
  const v = cr[k];
}
const fz = Object.freeze({ ...o });
const g = Object.getPrototypeOf(cr).p;
const d = Object.getOwnPropertyDescriptor(o, "a");
const dv = d.value;
const h = o.hasOwnProperty("a"),
  h2 = "a" in o,
  h3 = delete o.a;
const after = o.a;
const ts = o.toString(),
  vo = o.valueOf();
Object.setPrototypeOf(o, { late: 1 });
const lt = o.late;
//// generators
function* g(a) {
  try {
    const x = yield a;
    const y = yield* inner(x);
    return y;
  } finally {
    yield null;
  }
}
function* inner(v) {
  const got = yield "in";
  return v;
}
const it = g(1);
const a = it.next().value;
const b = it.next("sent").value;
const c = it.next(true).value;
const d = it.return({ z: 1 });
const e = d.value;
const f = it.next();
for (const v of g(2)) {
  const w = v;
}
const sp = [...inner(1)];
const [ff] = g("q");
const o = {
  *[Symbol.iterator]() {
    yield 1;
    yield "s";
  },
};
for (const v of o) {
  const w = v;
}
const mx = Math.max(...[1, 2]);
//// async
const sleep = (v, f) => new Promise((res, rej) => setTimeout(() => (f ? rej(v) : res(v)), 1));
async function f(x) {
  try {
    const r = await sleep(x, x === 2);
    return r;
  } catch (e) {
    const z = e;
    return "caught" + z;
  } finally {
    await null;
  }
}
const a = await f(1),
  b = await f(2);
const all = await Promise.all([1, sleep("s"), f(1)]);
all.forEach((v) => v);
const st = await Promise.allSettled([sleep(1), sleep(2, 1)]);
const s0 = st[0].value;
const rc = await Promise.race([sleep(1), sleep("a")]);
const ch = await sleep(1)
  .then((v) => ({ v }))
  .then(({ v }) => v + "x")
  .catch((e) => null)
  .finally(() => 5);
const th = await {
  then(r) {
    r(7);
  },
};
async function* ag() {
  yield 1;
  yield Promise.resolve("s");
}
for await (const v of ag()) {
  const w = v;
}
for await (const v of [sleep(1), 2]) {
  const w = v;
}
const cc = await Promise.reject(new TypeError("x")).catch((e) => e.message);
const nn = await ag().next();
const nv = nn.value;
await new Promise((r) => queueMicrotask(r));
const wr = Promise.withResolvers();
wr.resolve(1);
const wv = await wr.promise;
export {};
//// tagged
function tag(st, ...v) {
  const r = st.raw[0],
    s = st[0];
  return v[0] ?? s;
}
const a = tag`x${1}y`,
  b = tag`z`,
  c = tag`\u0041${null}`;
const o = {
  t(s, v) {
    return this.k + v;
  },
  k: 1,
};
const d = o.t`a${"b"}`;
//// labels
outer: for (let i = 0; i < 3; i++) {
  for (var j = 0; ; j++) {
    if (j > i) continue outer;
    if (i === 2) break outer;
  }
}
const r = j;
let k = 0;
do {
  var last = k;
  k++;
} while (k < 2);
const l = last;
let sw = 5;
switch (sw) {
  case 1:
    sw = "s";
  case 5:
    sw = null;
  default:
    sw = sw === null ? true : 0;
}
const t = sw;
const cm = (1, "s");
let n;
n ??= "s";
n &&= 1;
n ||= null;
const nn = n;
const vv = void 0;
let bi = 1n;
bi++;
const bb = bi * 2n,
  neg = -bi,
  pl = +"3",
  inv = ~5,
  ty = typeof bi;
//// exceptions
class MyErr extends Error {
  constructor(m) {
    super(m);
    this.name = "MyErr";
    this.code = 5;
  }
}
function t(x) {
  try {
    if (x) throw new MyErr("a");
    null.foo;
  } catch ({ name, message, code, stack }) {
    const r = [name, message, code, stack];
    return code;
  } finally {
    t.count = (t.count || 0) + 1;
  }
}
const a = t(1),
  b = t(0),
  c = t.count;
try {
  undefinedFn();
} catch (e) {
  const q = e.name,
    m = e.message,
    cn = e.constructor.name,
    ts = e.toString(),
    i = e instanceof ReferenceError;
}
try {
  JSON.parse("{");
} catch (e) {
  const n = e.name;
}
//// fnprops
function f(a, b = 2, ...c) {
  f.last = a;
  return arguments.length;
}
const n = f.name,
  l = f.length,
  r = f(1),
  s = f.call(null, "x"),
  t = f.apply(null, [true, 1]),
  la = f.last;
const b = f.bind(null, 1);
const bn = b.name,
  br = b(5);
const cur = (a) => (b) => (c) => [a, b, c];
const cr = cur(1)("s")(null)[1];
const fp = f.prototype,
  fc = f.prototype.constructor;
const ap = (() => 1).prototype;
const ts = f.toString();
const comp =
  (...fs) =>
  (x) =>
    fs.reduceRight((v, g) => g(v), x);
const cv = comp(
  (x) => x + "s",
  (x) => x * 2,
)(4);
const ho = [1, 2].map(String),
  hb = ["", "a"].filter(Boolean),
  hp = ["1", "2"].map(Number),
  hq = ["1"].map(parseInt);
//// hoist
const r = f();
function f() {
  return typeof g === "undefined" ? v : g();
}
var v = 1;
function g() {
  return v;
}
const h = f();
var i;
const j = i;
var i = 3;
{
  function blk() {
    return 1;
  }
}
const b = blk();
//// proto-old
function A(x) {
  if (!(this instanceof A)) return new A(x);
  this.x = x;
}
A.prototype.get = function () {
  return this.x;
};
function B(x) {
  A.call(this, x);
  this.y = "s";
}
B.prototype = Object.create(A.prototype);
B.prototype.constructor = B;
const b = new B(1),
  a = A("q");
const r = b.get(),
  s = b.y,
  t = a.get(),
  u = a.y,
  v = b.constructor === B,
  w = b.__proto__;
//// date
const d = new Date(0);
const y = d.getFullYear(),
  t = d.getTime(),
  n = Date.now(),
  i = d.toISOString(),
  df = new Date() - d,
  ds = d + 1,
  pd = +d,
  j = d.toJSON(),
  ds2 = Date(),
  sh = d.setHours(1);
//// mixin
const M = (B) =>
  class extends B {
    m() {
      return super.m ? super.m() + "x" : 1;
    }
  };
class P {
  m() {
    return "p";
  }
}
class C extends M(P) {}
class D extends M(Object) {}
const a = new C().m(),
  b = new D().m();
class Arr extends Array {
  sum() {
    return this.reduce((x, y) => x + y, 0);
  }
  last() {
    return this[this.length - 1];
  }
}
const ar = new Arr();
ar.push(1, 2);
const s = ar.sum(),
  l = ar.last(),
  ln = ar.length,
  mm = ar.map((x) => x + "").last(),
  ff = ar.filter(Boolean).sum();
const fr = Arr.from([1]).sum(),
  i0 = ar[0];
for (const v of ar) {
  const q = v;
}
class Mp extends Map {
  get(k) {
    return super.get(k) ?? "none";
  }
}
const mp = new Mp([["a", 1]]);
const g1 = mp.get("a"),
  g2 = mp.get("b");
class St extends Set {
  add(v) {
    return super.add(v + "!");
  }
}
const st = new St([1]);
st.forEach((v) => v);
//// accessor-of-argument
const util = require("util");
let seen, set;
const o = {
  get x() {
    seen = this;
    return 1;
  },
  set y(v) {
    set = v;
  },
};
util.inspect(o, { getters: true });
Object.assign(o, { y: "s" });
const r = [seen, set];
const late = () => seen;
const s = late();
//// getter-run-by-built-in
let seen;
const o = {
  get length() {
    seen = 1;
    return 0;
  },
};
Array.prototype.includes.call(o, 1);
const r = seen;
//// push-from-outside
const list = [1];
const map = new Map();
const table = new Set();
module.exports = { list, map, table };
const same = require("vm").runInNewContext("(x) => x");
same(list).push("s");
same(map).set("k", true);
same(table).add(null);
const r = list[1];
const t = map.get("k");
for (const v of table) {
  const w = v;
}
//// yield-star-return
let ended;
const steps = { [Symbol.iterator]: () => ({ next: () => ({ done: false }), return(x) { ended = x; return { done: true }; } }) };
function* over() { yield* steps; }
const running = over();
running.next();
running.return(2222);
ended;
