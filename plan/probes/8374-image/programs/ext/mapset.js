var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var m = new Map();
m.set(t, 5);
if (m.get(t) !== 5) throw new Error("m");
var s = new Set([1, 2, 2]);
if (s.size !== 2) throw new Error("s");
