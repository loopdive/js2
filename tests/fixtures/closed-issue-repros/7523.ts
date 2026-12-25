var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let result = 0;
(function (a: number, b: number) {
  result = a + b;
})(1, 2, ...[3, 4, 5]);
function main() {
  return result;
}

try {
  __log(main() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
