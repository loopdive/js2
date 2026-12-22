var w = new WeakMap();
var p = {};
if (w.get(p) !== undefined) throw new Error("a");
w.set(p, 1);
if (w.get(p) !== 1 || w.has(p) !== true) throw new Error("b");
