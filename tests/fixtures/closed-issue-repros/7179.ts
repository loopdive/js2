var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  toString() {
    return "c";
  }
}
__log(String([new C()])); // node: c   wasi: [object Object]
__log([new C(), 1].join("-")); // node: c-1 wasi: [object Object]-1

var out = __out;
