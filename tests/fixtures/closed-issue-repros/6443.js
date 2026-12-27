function f(a, ...r) {
  return a + "|" + r.join();
}
var s = new Set([1, 2, 3]);
var out = f(...s) + f(0, ...[4, 5]) + f(..."ab");
