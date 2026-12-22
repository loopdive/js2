var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
function* g() {
  yield 1;
  yield t.minute;
}
var s = 0;
for (var x of g()) s += x;
if (s !== 3) throw new Error("g");
