var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var a = [3, 1, 2].sort(function (x, y) {
  return x - y;
});
if (a.join() !== "1,2,3") throw new Error("so");
if (
  [1, 2].reduceRight(function (x, y) {
    return x * 10 + y;
  }) !== 21
)
  throw new Error("rr");
