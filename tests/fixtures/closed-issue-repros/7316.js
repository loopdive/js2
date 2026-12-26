var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
var ab = new ArrayBuffer(8);
var log = "";
function f() {
  log += "f";
  return 1;
}
try {
  new DataView(ab, 9, f());
} catch (e) {
  log += e instanceof RangeError ? "R" : "X";
}
__log(log, "fR");

var out = __out;
