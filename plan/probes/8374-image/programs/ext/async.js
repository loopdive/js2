var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var done = 0;
async function f() {
  await null;
  done = 1;
}
f();
if (done !== 0) throw new Error("a");
