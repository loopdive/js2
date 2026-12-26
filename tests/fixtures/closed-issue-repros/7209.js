var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function t(o) {
  return o.x;
}
__log(t({ x: 1 }) + ";" + t(5)); // node: 1;undefined — we print: 1;NaN

var out = __out;
