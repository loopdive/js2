var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class K {
  static id(x) {
    return x;
  }
}
const A: any = K;
__log(A.id(5) === K); // true   (node: false; A.id(5) is 5)

var out = __out;
