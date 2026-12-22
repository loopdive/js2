var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var a = new Uint8Array(4);
a[1] = 257;
if (a[1] !== 1) throw new Error("ta");
