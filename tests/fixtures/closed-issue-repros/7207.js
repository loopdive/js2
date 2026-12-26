var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  x = 1;
}
const p = new Proxy(new C(), {});
__log("x" in p, p.x); // node: true 1 — wasi: wrong

var out = __out;
