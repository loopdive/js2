var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
if (JSON.stringify({ a: [1, "x"] }) !== '{"a":[1,"x"]}') throw new Error("j");
