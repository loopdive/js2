function f() {
  return c;
}
var g = f;
const c = 5;
var out = "" + g();
