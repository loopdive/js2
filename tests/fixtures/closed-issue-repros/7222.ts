var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  #v = 1;
  f = 0;
  static has(o: C | null) {
    return o === null;
  }
}
__log(C.has(JSON.parse("{}"))); // node: false — we: true

var out = __out;
