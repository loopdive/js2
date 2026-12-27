function fac(n) {
  return n < 2 ? 1 : n * fac(n - 1);
}
var g = fac;
var out = "" + g(5);
