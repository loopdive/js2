var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const o = { length: 3, 0: "c", 1: undefined, 2: "a" };
Array.prototype.sort.call(o);
__log(o[0] + o[1] + o[2], 0, 0); // node: acundefined — we print: aca

var out = __out;
