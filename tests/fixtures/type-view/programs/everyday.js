//// const-key1
const FIELD = "name";
const fn = function foo() {};
const s = fn[FIELD];
const e = new Error("m");
const m = e["mess" + "age"],
  nm = e[FIELD];
const q = [s, m, nm];
//// const-key2
const d = "getTime";
const z = [3, 1];
const w = z["so" + "rt"]();
const map = new Map();
map["set"]("a", 1);
const meth = "set";
map[meth]("b", "s");
const g = map.get("b");
const g2 = g;
//// dispatch-table
const handlers = {
  on(x) {
    return x;
  },
  off(x) {
    return !x;
  },
};
const run = (n, v) => handlers[n](v);
const r = run("on", 1),
  s = run("off", 1);
const q = [r, s];
//// class-dispatch
class E {
  on(t, f) {
    (this.l ??= {})[t] ??= [];
    this.l[t].push(f);
    return this;
  }
  emit(t, ...a) {
    for (const f of this.l[t] ?? []) f(...a);
    return this;
  }
}
const e = new E();
let got;
e.on("x", (v) => {
  got = v;
}).emit("x", 5);
const r = got;
const q = r;
//// visitor-dispatch
class V {
  visit(n) {
    return this["visit" + n.type](n);
  }
  visitNum(n) {
    return n.v;
  }
  visitAdd(n) {
    return this.visit(n.l) + this.visit(n.r);
  }
}
const r = new V().visit({ type: "Add", l: { type: "Num", v: 1 }, r: { type: "Num", v: 2 } });
const q = r;
//// reduce-group
const by = ["a", "bb"].reduce((m, w) => {
  (m[w.length] ||= []).push(w);
  return m;
}, {});
const r = by[1],
  s = by["2"];
const q = [r, s];
const cnt = {};
for (const ch of "aab") cnt[ch] = (cnt[ch] || 0) + 1;
const top = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
const n = cnt[top],
  m2 = cnt.a;
const q2 = [n, m2];
//// spread-class-inst
class A {
  x = 1;
  get y() {
    return 2;
  }
  m() {}
}
const o = { ...new A(), z: "s" };
const r = [o.x, o.y, o.z, o.m];
const c = structuredClone({ a: 1 }).a;
const t = { ...null, ...undefined, ..."" };
const arr = { ...[1, 2] };
const u = arr[0],
  v = arr.length;
const w = [u, v, c];
//// async2
const f = async () => {
  await null;
  throw new Error("x");
};
const r = f().catch((e) => e.message);
r.then((v) => {
  const q = v;
});
const p = Promise.resolve({ a: 1 }).then((o) => Promise.resolve(o.a));
p.then((v) => {
  const z = v;
});
Promise.all([p, "s"]).then(([a, b]) => {
  const z = a,
    y = b;
});
(async () => {
  const a = await p;
  const b = await Promise.all([1].map(async (x) => x + "s"));
  const c = b[0];
  try {
    await f();
  } catch ({ message }) {
    const m = message;
  }
  for await (const x of (async function* () {
    const i = yield 1;
    const j = i;
    yield* [Promise.resolve("a")];
  })()) {
    const y = x;
  }
})();
class T {
  async m() {
    return this;
  }
  then2(cb) {
    cb(1);
  }
}
new T().m().then((t) => {
  const u = t;
});
Promise.any([Promise.reject(1)]).catch((e) => {
  const q = e.errors;
});
//// async-return-obj-then
const o = {
  then(res, rej) {
    res({
      then(r) {
        r("deep");
      },
    });
  },
};
(async () => {
  const v = await o;
  const w = v;
})();
const p = new Promise((res) => res(o));
p.then((v) => {
  const z = v;
});
Promise.resolve(1)
  .finally(() => {
    throw "s";
  })
  .catch((e) => {
    const q = e;
  });
Promise.reject(1)
  .finally(() => {})
  .catch((e) => {
    const q = e;
  });
Promise.resolve(1)
  .then(2)
  .then((v) => {
    const q = v;
  });
//// allsettled-reject
const p = Promise.reject("why");
p.catch(() => {});
Promise.allSettled([p]).then(([x]) => {
  const s = x.status,
    r = x.reason;
});
Promise.race([p]).catch((e) => {
  const z = e;
});
//// getter-map
const reg = new Map();
function add(k, f) {
  reg.set(k, f);
}
add("a", (x) => x + 1);
add("b", (x) => x + "s");
const r = reg.get("a")(1);
const q = [r, reg.get("b")(1)];
for (const [k, f] of reg) {
  const z = f(true);
}
const arr = [...reg];
const s = arr[0][1](null);
reg.forEach((f, k) => {
  const u = f(undefined);
});
//// memo
const memo = (f) => {
  const c = new Map();
  return (n) => {
    if (c.has(n)) return c.get(n);
    const v = f(n);
    c.set(n, v);
    return v;
  };
};
const fib = memo((n) => (n < 2 ? n : fib(n - 1) + fib(n - 2)));
const r = fib(10);
const q = r;
//// linked
class Node {
  constructor(v, next = null) {
    this.v = v;
    this.next = next;
  }
}
class L {
  head = null;
  size = 0;
  push(v) {
    this.head = new Node(v, this.head);
    this.size++;
  }
  *[Symbol.iterator]() {
    for (let n = this.head; n; n = n.next) yield n.v;
  }
}
const l = new L();
l.push(1);
l.push("s");
const a = [...l];
const r = a[0];
const q = [r, l.head.next, l.head.next.next, l.size];
const [x, ...ys] = l;
const z = ys;
//// field-arrow-this
class A {
  h = () => this.v;
  v = 1;
  early = this.h();
}
const a = new A();
const r = [a.h(), a.early];
r.map((v) => v);
//// always-delete
class A {
  constructor() {
    this.x = 1;
  }
  drop() {
    delete this.x;
  }
}
const a = new A();
a.drop();
const r = a.x;
const q = r;
//// ctor-return-obj
class A {
  constructor(x) {
    this.x = 1;
    if (x) return { y: 1 };
  }
}
const r = new A(1).x;
const q = r;
class B extends A {
  z = "s";
  constructor() {
    super(1);
  }
}
const b = new B();
const w = [b.y, b.z, b.x];
//// ctor-loop-throw
class A {
  constructor(s) {
    A.last = this;
    this.x = 1;
  }
}
A.prototype.x = "p";
const a = new A();
const r = a.x;
const q = r;
const u = Object.create(A.prototype).x;
const uu = u;
//// ctor-super-field
class P {
  constructor() {
    this.a = this.k();
    this.b = 1;
  }
  k() {
    return this.b;
  }
}
const r = new P().a;
const q = r;
class Q {
  constructor() {
    const h = () => {
      this.z = h2();
    };
    const h2 = () => this.w;
    h();
    this.w = 1;
  }
}
const s = new Q().z;
const t = s;
class R {
  constructor(cb) {
    cb();
    this.w = 1;
  }
}
let rr;
class S extends R {
  constructor() {
    super(() => {});
  }
}
const sw = new S().w;
const st = sw;
//// ctor-static-registry
class N {
  static all = [];
  static last() {
    return N.all[0];
  }
  constructor() {
    N.reg(this);
    this.x = 1;
  }
  static reg(n) {
    N.seen = n.x;
    N.all.push(n);
  }
}
new N();
const r = N.seen;
const q = r;
//// getter-on-instance-literal
const o = {
  get a() {
    return this._a ?? "none";
  },
  set a(v) {
    this._a = v;
  },
};
const r1 = o.a;
o.a = 1;
const r = [r1, o.a];
r.map((v) => v);
const c = { ...o };
const d = c.a;
const e = Object.assign({}, o).a;
const f = [d, e];
//// template-order
const s = `${{
  toString() {
    const z = 1;
    return "a";
  },
}}`;
const n = { a: { b: { c: 1 } } };
const x = n?.a?.["b"]?.c,
  y = n.q?.b.c,
  z = n.f?.(),
  w = n?.a.b.c;
const u = [x, y, z, w];
const v = null?.x;
//// regexp-more
const re = new RegExp("a(b)?", "g");
let m;
while ((m = re.exec("ab a")) !== null) {
  const [w, g] = m;
  const z = g;
}
const t = "ab".replace(/(?<x>a)/, (...a) => {
  const l = a[a.length - 1];
  const f = a[0];
  return f;
});
const sp = "a,b".split(",").map((s) => s.trim());
const [k, v] = "k=v".split("=");
const kk = [k, v];
const r = /a/.test("a");
const src = RegExp("x").source;
const li = re.lastIndex;
//// arr-destr-swap
const a = [1, "s"];
[a[0], a[1]] = [a[1], a[0]];
const r = a[0];
const q = r;
const o = {};
({ x: o.p, ...o.rest } = { x: 1, y: "s" });
const s = [o.p, o.rest.y];
for (o.i of [1, null]) {
  const z = o.i;
}
for ([o.j] of [["a"]]) {
  const z = o.j;
}
for (const { a: { b } = { b: 5 } } of [{}]) {
  const z = b;
}
//// nested-with-array-methods
const d = [{ n: "a", v: 1 }, { n: "b" }];
const r = d.filter((x) => x.v).map(({ n, v }) => [n, v]);
const m = new Map(r);
const g = m.get("a");
const o = d.find((x) => x.n === "z")?.v;
const s = d.some((x) => x),
  l = d.at(-1).v;
const p = d.map((x) => x.v).reduce((a, b) => a + (b ?? 0), 0);
const c = [g, o, s, l, p];
const [h, ...t] = d;
const u = t[0]?.v;
const tt = [u, [..."ba"].sort().join(""), [..."ba"].reverse()[0]];
const e = d.entries().next().value;
const f = e;
//// delete-shift
const a = [1, 2];
a.shift();
a.length = 0;
const r = a[0];
const q = r;
const b = [1];
b[3] = "s";
for (const v of b) {
  const z = v;
}
const c = Array(1).concat([1]);
for (const v of c) {
  const z = v;
}
const e = [1];
e.length++;
e.forEach((v) => v);
const f = e.slice();
for (const v of f) {
  const z = v;
}
const g = [...e];
const h = g.map((v) => {
  const z = v;
  return z;
});
//// concat-class
const u8 = new Uint8Array(2);
const x = u8[0],
  l = u8.length;
for (const b of u8) {
  const z = b;
}
const dv = new ArrayBuffer(8).byteLength;
const te = new TextEncoder().encode("a")[0];
const q = [x, l, dv, te];
const wk = new WeakRef({ a: 1 }).deref().a;
const wq = wk;
const intl = new Intl.NumberFormat("en").format(1);
const iq = intl;
//// comma-in
const o = { a: 1 };
const { ["a"]: r, zz: { y } = { y: "s" } } = o;
const q = [r, y];
const f = function () {
  return typeof this;
};
const g = f.call(1);
const h = (0, o.a);
const gg = [g, h];
const k = +true,
  l = true + 1,
  m = null + 1,
  n = [] + {},
  p = [] * 1,
  w = "3" * "4",
  x = 1n + 2n,
  y2 = "a" + 1n;
const zz2 = [k, l, m, n, p, w, x, y2];
