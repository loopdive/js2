function f(k) {
  if (k == 1) return { a: 1 };
  if (k == 2) return [1, 2];
  return "s";
}
var out = "" + f(1).a + f(2).length + f(3).length;
