var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
var n = 1;
function set() {
  n = "x";
}
function h(c) {
  return c ? n : 0;
}
__log(h(1), 1);
set();
__log(h(1), "x");

var out = __out;
