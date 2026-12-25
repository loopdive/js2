var seen = 0;
function u(g) {
  g();
  return typeof g;
}
var out = u(function () {
  seen = 1;
});
out += seen;
