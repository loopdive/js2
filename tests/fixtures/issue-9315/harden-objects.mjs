// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) What `harden` does to objects and to what they lead to.
import "ses";
import { check, frozen, summary } from "./check.mjs";

check("before lockdown", "undefined", () => typeof harden);
lockdown({ reporting: "none" });
check("prim", "1,a,,,true,10,symbol", () =>
  [
    harden(1),
    harden("a"),
    harden(undefined),
    harden(null),
    harden(true),
    harden(10n),
    typeof harden(Symbol("x")),
  ].join(),
);
check("deep", "ffff", () => {
  const o = {
    a: [1, { b: 2 }],
    get g() {
      return 1;
    },
  };
  harden(o);
  return frozen(o, o.a, o.a[1], Object.getOwnPropertyDescriptor(o, "g").get);
});
check("cycle", "ff", () => {
  const o = {};
  o.me = o;
  o.k = [o];
  harden(o);
  return frozen(o, o.k);
});
check("proto", "fff", () => {
  const p = { m() {} };
  const o = Object.create(p);
  harden(o);
  return frozen(o, p, p.m);
});
check("class", "ffff5", () => {
  class A {
    x = 1;
    #p = 2;
    get p() {
      return this.#p;
    }
    set p(v) {
      this.#p = v;
    }
    static s = {};
  }
  const a = harden(new A());
  a.p = 5;
  return frozen(a, A, A.prototype, A.s) + a.p;
});
check("class write", "threw TypeError", () => {
  class A {
    x = 1;
  }
  const a = harden(new A());
  a.x = 2;
});
check("sub", "ffff", () => {
  class A {}
  class B extends A {}
  harden(B);
  return frozen(B, A, A.prototype, B.prototype);
});
check("map", "f-2", () => {
  const v = {};
  const m = harden(new Map([[1, v]]));
  m.set(2, 3);
  return frozen(m, v) + m.size;
});
check("set", "f2", () => {
  const m = harden(new Set([1]));
  m.add(2);
  return frozen(m) + m.size;
});
check("array", "ff", () => {
  const a = harden([1, [2]]);
  return frozen(a, a[1]);
});
check("push", "threw TypeError", () => harden([1]).push(2));
check("typed", 'false,9,f-{"value":{},"writable":false,"enumerable":true,"configurable":false}', () => {
  const u = new Uint8Array([1, 2]);
  u.tag = {};
  harden(u);
  u[0] = 9;
  return (
    Object.isExtensible(u) +
    "," +
    u[0] +
    "," +
    frozen(u.tag, u) +
    JSON.stringify(Object.getOwnPropertyDescriptor(u, "tag"))
  );
});
check("typed new", "threw TypeError", () => {
  const u = harden(new Uint8Array(2));
  u.x = 1;
});
check("symbol", "ff", () => {
  const s = Symbol("k");
  const o = harden({ [s]: {} });
  return frozen(o, o[s]);
});
check("fn", "fff", () => {
  const f = function () {};
  f.x = {};
  harden(f);
  return frozen(f, f.x, f.prototype);
});
check("nonenum", "f", () => {
  const o = {};
  const h = {};
  Object.defineProperty(o, "h", { value: h });
  harden(o);
  return frozen(h);
});
check("date", "f5", () => {
  const d = harden(new Date(0));
  d.setTime(5);
  return frozen(d) + d.getTime();
});
check("regexp", "fa", () => {
  const r = harden(/a/g);
  return frozen(r) + r.source;
});
check("regexp exec", "threw TypeError", () => harden(/a/g).exec("a"));
check("error", "f", () => frozen(harden(new Error("x"))));

summary();
