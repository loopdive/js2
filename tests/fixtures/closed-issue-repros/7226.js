var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let a;
[a = 5] = [];
__log(a, 0, 0); // node: 5 — we: NaN

var out = __out;
