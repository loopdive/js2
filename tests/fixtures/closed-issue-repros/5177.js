var m = new Map([
  ["a", 1],
  ["b", 2],
]);
var out = "";
m.forEach(function (v, k) {
  out += k + v;
});
