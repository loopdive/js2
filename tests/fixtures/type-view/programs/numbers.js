//// whole numbers
var small = 1;
var minus = -1;
var zero = -0;
var other = 0 * minus;
var large = 2147483647;
var larger = 2147483648;
var least = -2147483648;
var half = 0.5;
var hex = 0xff;
large++;
least--;
[small, minus, zero, other, large, larger, least, half, hex, +small, -small, -zero, small + small, large - minus];

//// bit operations
function bits(a, b) {
  return [a | b, a & b, a ^ b, ~a, a << b, a >> b, a >>> b, a >>> 0, a >>> 1, a >>> 32, Math.imul(a, b), Math.clz32(a)];
}
var some = bits(-1, 31).concat(bits(4294967295, 0.5), bits("7", {}), bits(null, undefined));
var n = 1n;
n <<= 3n;
var m = -5;
m >>>= 0;
var k = 5;
k |= 4294967295;
var u = -1;
u >>>= 4;
[some[0], n, m, k, u, ~n, 5n & 3n];

//// counters
function count(to) {
  var seen = [];
  for (var i = 0; i < to; i++) seen.push(i);
  seen.push(i);
  for (var j = to; j > -3; --j) seen.push(j);
  return seen;
}
var up = count(3);
var half = 0;
for (var a = 0; a < 2; a++) half += a;
for (var b = 0; b < 2.5; b++) half = b;
for (var c = 2147483640; c < 2147483647; c++) half = c;
for (var d = 2147483647; d < 2147483649; d++) half = d;
function skip() {
  e = 2147483647;
}
for (var e = 0; e < 5; e++) if (e === 3) skip();
for (var f = 0; f < 5; f++) if (f === 3) f = 2147483647;
var text = "abc";
for (var g = 0; g < text.length; g++) half = g;
[up[0], up[3], up[4], a, b, c, d, e, f, g, half];

//// fields of counters
function Task(id) {
  this.id = id | 0;
  this.runs = 0;
  this.state = 1;
}
Task.prototype.run = function () {
  this.runs++;
  this.state = this.state | 4;
  this.id = this.id === 0 ? 1 : 0;
  return this.runs;
};
var task = new Task("3");
task.runs = 2147483647;
[task.run(), task.runs, task.state, task.id];

//// arrays of a length
var none = new Array(3);
var one = new Array("3");
var two = Array(3, 4);
var given = none.length > 2 ? 2 : "2";
var either = new Array(given);
[none[0], one[0], two[1], either[0], none.length];
