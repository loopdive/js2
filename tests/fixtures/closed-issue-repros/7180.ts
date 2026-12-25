var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
__log(String([[, 3]])); // node: ,3    wasi: [object Object],3
const x = [[, 3]];
__log(x[0].join("-")); // node: -3    wasi: NaN-3

var out = __out;
