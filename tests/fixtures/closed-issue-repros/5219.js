function s(a, c) {
  return a.sort(c);
}
var out = s([3, 1, 2]).join();
function u(x) {
  return x === undefined;
}
out += u();
