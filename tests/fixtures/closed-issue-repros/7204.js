var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  #x = 1;
  static has(v) {
    return #x in v;
  }
}
__log(C.has(Object.create(C.prototype))); // true   (node: false)

var out = __out;
