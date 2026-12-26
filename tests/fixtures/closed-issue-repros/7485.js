var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
/** @param {string=} s */ function h(s) {
  return s + "!";
}
function g0() {
  return h();
}
function g() {
  return String(g0()) === "undefined!";
}
function s() {
  return String(g0());
}

try {
  __log(g(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(s(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
