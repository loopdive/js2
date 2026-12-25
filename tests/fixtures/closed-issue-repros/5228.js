function f() {
  return JSON.parse('{"year":3,"m":4}');
}
const { year: n, m } = f();
var out = "" + n + m;
