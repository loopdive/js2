function f() {
  return "g";
}
function h(f) {
  return typeof f === "function" ? f(1) : f;
}
var out =
  h(function (x) {
    return x + 1;
  }) + h("z");
