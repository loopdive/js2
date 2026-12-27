var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  #x = 1;
  static read(v) {
    return v.#x;
  }
}
try {
  __log(C.read(C));
} catch (e) {
  __log(e.name, 0, 0);
}
// node: TypeError   — we print a value

var out = __out;
