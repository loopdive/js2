var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const s = JSON.stringify({ x: undefined, y: 1 });
__log(s, 0, 0);
// wasi: {"x":null,"y":1}
// node: {"y":1}

var out = __out;
