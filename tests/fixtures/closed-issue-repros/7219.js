var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function mk() {
  return class {
    m() {
      return 1;
    }
  };
}
class S extends mk() {}
__log(new S().m()); // node: 1 — we: trap

var out = __out;
