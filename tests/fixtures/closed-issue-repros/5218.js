function s(a, c) {
  return a.sort(c);
}
var out = s([3, 1, 2], function (a, b) {
  return b - a;
}).join();
