var orig = Array.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = function* () {
  if (this.length > 0) yield this[0];
  if (this.length > 1) yield this[1];
  if (this.length > 2) yield 42;
};
var [a, b, z] = [1, 2, 3];
var r = [];
for (var [p, q, w] of { [Symbol.iterator]: orig.bind([[4, 5, 6]]) }) r.push(p, q, w);
function g([x, y, v]) {
  return x + y + v;
}
var m, n, l;
[m, n, l] = [7, 8, 9];
var h = g([1, 1, 1]);
Array.prototype[Symbol.iterator] = orig;
var out = [a, b, z, r[0], r[1], r[2], h, m, n, l].join("|");
