var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  static #st = 1;
  static st() {
    return #st in this;
  }
}
class D extends C {}
__log(D.st()); // node: false — we print: true (all lanes)

var out = __out;
