//// const-key1
const FIELD = "name";
const fn = function foo() {};
const s = fn[FIELD];
const e = new Error("m");
const m = e["mess" + "age"],
  nm = e[FIELD];
const q = [s, m, nm];
class A {
  constructor() {
    this.name = 1;
  }
}
const r = new A()[FIELD];
//// map-iter-store
const m = new Map([["a", { n: 1 }]]);
for (const [k, o] of m) {
  o.n = "s";
}
const r = m.get("a").n;
const q = r;
//// map-values-store
const m = new Map([["a", { n: 1 }]]);
for (const o of m.values()) {
  o.n = "s";
}
const r = m.get("a").n;
const q = r;
//// entries-store
const c = { a: { n: 1 } };
Object.entries(c).forEach(([k, o]) => {
  o.n = "s";
});
const r = c.a.n;
const q = r;
//// flat-store
const a = [[{ n: 1 }]];
a.flat()[0].n = "s";
const r = a[0][0].n;
const q = r;
//// flatMap-tosorted-store
const a = [{ n: 1 }];
a.toSorted()[0].n = "s";
const r = a[0].n;
const q = r;
//// entries-call
const h = {
  a(x) {
    return x;
  },
};
for (const [k, f] of Object.entries(h)) {
  const r = f("s");
}
h.a(1);
//// map-values-call
const h = new Map();
h.set("a", (x) => {
  const y = x;
  return y;
});
for (const f of h.values()) {
  f("s");
}
//// weakmap-store
const w = new WeakMap();
const k = {};
const p = { n: 1 };
w.set(k, p);
w.get(k).n = "s";
const r = p.n;
const q = r;
//// weakmap-private-pattern
const priv = new WeakMap();
class A {
  constructor() {
    priv.set(this, { cb: null });
  }
  on(f) {
    priv.get(this).cb = f;
    return this;
  }
  fire(x) {
    return priv.get(this).cb(x);
  }
}
const r = new A()
  .on((v) => {
    const z = v;
    return z;
  })
  .fire(1);
//// weakmap-method
const w = new WeakMap();
const k = {};
class N {
  constructor() {
    this.n = 1;
  }
  set(x) {
    this.n = x;
  }
}
const n = new N();
w.set(k, n);
w.get(k).set("s");
const r = n.n;
const q = r;
//// set-iter-method
class O {
  constructor() {
    this.s = 0;
  }
  up(x) {
    this.s = x;
  }
}
const set = new Set([new O()]);
for (const o of set) o.up("a");
const mm = new Map([[1, new O()]]);
const oo = mm.get(1);
for (const [, o] of mm) o.up("a");
const r = oo.s;
const q = r;
//// weakref
const o = { n: 1 };
new WeakRef(o).deref().n = "s";
const r = o.n;
const q = r;
//// proxy-nested
const t = { n: { a: 1 } };
const p = new Proxy(t, {});
p.n.a = "s";
const r = t.n.a;
const q = r;
//// reflect-get
const t = {
  n: { a: 1 },
  f(x) {
    const z = x;
  },
};
Reflect.get(t, "n").a = "s";
const r = t.n.a;
const q = r;
Reflect.get(t, "f")(5);
t.f("s");
//// fromEntries-store
const o = { n: 1 };
const t = Object.fromEntries([["a", o]]);
t.a.n = "s";
const r = o.n;
const q = r;
//// groupby-store
const o = { n: 1 };
const t = Object.groupBy([o], () => "k");
t.k[0].n = "s";
const r = o.n;
const q = r;
//// allsettled-store
const o = { n: 1 };
Promise.allSettled([o]).then(([x]) => {
  x.value.n = "s";
  const r = o.n;
  const q = r;
});
//// descriptors
const t = { f: { n: 1 } };
Object.getOwnPropertyDescriptor(t, "f").value.n = "s";
const r = t.f.n;
const q = r;
//// array-iterator-method
const a = [{ n: 1 }];
for (const it = a[Symbol.iterator](); ; ) {
  const s = it.next();
  if (s.done) break;
  s.value.n = "s";
}
const r = a[0].n;
const q = r;
//// params-open-store
function run(o) {
  o.n = "s";
}
const c = new Map([["k", { n: 1 }]]);
[...c].forEach(([k, v]) => run(v));
const r = c.get("k").n;
const q = r;
//// apply-arraylike
function f(a) {
  return a;
}
const r = Reflect.apply(f, null, ["s"]);
f(1);
const q = r;
//// regexp-groups-ok
const {
  groups: { y },
} = /(?<y>\d)/.exec("1");
const z = y + 1;
const zz = z;
//// intl
const r = [1, 2].toString(),
  s = (5).toString(2),
  t = (1.5).toFixed(1);
const u = [r, s, t];
const i = parseInt("5"),
  v = isNaN(i),
  sy = Symbol("d"),
  d = sy.description,
  ts = sy.toString();
const w = [i, v, sy, d, ts];
//// call-chain-open-this
const m = new Map();
class Reg {
  constructor() {
    this.v = 0;
  }
  bump() {
    this.v = "s";
    return this.v;
  }
}
m.set("r", new Reg());
const first = [...m.values()][0];
const b = first.bump();
const c = m.get("r").v;
const cc = c;
//// regexp-method-on-object
const o = {
  flags: "g",
  global: true,
  get exec() {
    throw 1;
  },
};
try {
  RegExp.prototype[Symbol.match].call(o, "");
} catch (e) {
  const z = e;
}
const r = o.lastIndex;
//// species-behind-proxy
const list = [1];
const Other = function () {
  this.isOther = true;
};
list.constructor = {
  get [Symbol.species]() {
    return Other;
  },
};
const proxy = new Proxy(new Proxy(list, {}), {});
const r = Array.prototype.slice.call(proxy);
const q = r;
