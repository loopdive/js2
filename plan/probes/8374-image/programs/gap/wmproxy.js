var w = new WeakMap();
var p = new Proxy({}, {});
if (w.get(p) !== undefined) throw new Error("a");
w.set(p, 1);
if (w.get(p) !== 1) throw new Error("b");
