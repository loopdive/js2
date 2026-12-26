var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  valueOf() {
    return 21;
  }
  toString() {
    return "c";
  }
}
const p = new Proxy(new C(), {});
__log(p * 2, "[" + p + "]"); // node: 42 [c] — we print NaN [object Object]

var out = __out;
