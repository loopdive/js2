// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) What `harden` does to proxies, functions, iterators and buffers, and after a failure.
import "ses";
import { check, frozen, summary } from "./check.mjs";

lockdown({ reporting: "none" });
check("promise", "f", () => {
  const p = harden(Promise.resolve({}));
  return frozen(p);
});
check("gen", "ff1", () => {
  function* g() {
    yield 1;
  }
  const it = harden(g());
  return frozen(it, g.prototype) + it.next().value;
});
check("args", "f", () =>
  (function () {
    const a = harden(arguments);
    return frozen(a);
  })(1, {}),
);
check("proxy", "ffp", () => {
  const log = [];
  const p = new Proxy(
    { a: {} },
    {
      ownKeys(t) {
        log.push("k");
        return Reflect.ownKeys(t);
      },
      preventExtensions(t) {
        log.push("p");
        return Reflect.preventExtensions(t);
      },
    },
  );
  harden(p);
  return frozen(p, p.a) + log.join("")[0];
});
check("proxy refuses", "threw TypeError", () =>
  harden(
    new Proxy(
      {},
      {
        preventExtensions() {
          return false;
        },
      },
    ),
  ),
);
check("failed", "threw TypeError", () => {
  const bad = new Proxy(
    {},
    {
      preventExtensions() {
        throw new Error("no");
      },
    },
  );
  const o = { z: {}, bad };
  try {
    harden(o);
  } catch (e) {
    e;
  }
  const inner = o.z;
  inner.late = 1;
  return "ok";
});
check("again after failure", "ff", () => {
  let ok = false;
  const bad = new Proxy(
    {},
    {
      preventExtensions(t) {
        if (!ok) throw new Error("no");
        return Reflect.preventExtensions(t);
      },
    },
  );
  const o = { bad, z: {} };
  try {
    harden(o);
  } catch (e) {
    ok = true;
  }
  harden(o);
  return frozen(o, o.z);
});
check("ident", "true", () => {
  const o = {};
  return harden(o) === o && harden(harden(o)) === o;
});
check("args none", "undefined", () => harden());
check("bound", "f", () => {
  const f = harden(function () {}.bind({}));
  return frozen(f);
});
check("weak", "1", () => {
  const w = harden(new WeakMap());
  const k = {};
  w.set(k, 1);
  return w.get(k);
});
check("buffer", "f", () => {
  const b = harden(new ArrayBuffer(8));
  return frozen(b);
});
check("dataview", "f3", () => {
  const b = harden(new DataView(new ArrayBuffer(8)));
  b.setInt8(0, 3);
  return frozen(b) + b.getInt8(0);
});
check("async", "f", () => {
  const f = harden(async () => {});
  return frozen(f);
});
check("function objects", "harden,1,false,false", () =>
  [harden.name, harden.length, "prototype" in harden, "prototype" in lockdown].join(),
);
check("proxy in a ring", "true", () => {
  const target = {};
  const proxy = new Proxy(target, {});
  target.me = proxy;
  return Object.isFrozen(harden(proxy));
});
check("harden in a trap", "true", () => {
  let calls = 0;
  const proxy = new Proxy(
    { x: {} },
    {
      ownKeys(target) {
        if (calls++ < 1) harden({ other: {} });
        return Reflect.ownKeys(target);
      },
    },
  );
  return Object.isFrozen(harden({ proxy, z: { y: 1 } }).z);
});
/** A proxy whose handler hardens `value` when it is asked for its keys, and goes on whatever happens. */
const hardens = (value) =>
  new Proxy(
    {},
    {
      ownKeys(target) {
        try {
          harden(value);
        } catch {}
        return Reflect.ownKeys(target);
      },
    },
  );
const refusing = (target) =>
  new Proxy(target, {
    preventExtensions() {
      throw new RangeError("no");
    },
  });
check("a failure that a trap catches", "threw RangeError", () => harden({ a: hardens({}), bad: refusing({ q: 1 }) }));
check("a failure of the inner one that a trap catches", "f", () =>
  frozen(harden({ a: hardens(refusing({})), later: {} }).later),
);
check("no mark after it", "threw RangeError", () => {
  const root = { a: hardens({}), bad: refusing({ q: 1 }) };
  try {
    harden(root);
  } catch {}
  harden(root);
});
check("below a frozen object", "true", () => {
  const o = Object.freeze({ inner: {} });
  harden(o);
  return Object.isFrozen(o.inner);
});
check("below a hardened object", "threw TypeError", () => {
  const child = Object.create(harden({ a: 1 }));
  child.a = 2;
});
check("a global replaced", "ff", () => {
  const { String: text } = globalThis;
  globalThis.String = 1;
  const o = harden({ a: {} });
  globalThis.String = text;
  return frozen(o, o.a);
});

summary();
