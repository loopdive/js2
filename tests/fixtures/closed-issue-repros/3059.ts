var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): any {
  const x = [0, 1, 2, 3, 4];
  const arr: any = x.slice(3, 5);
  arr.f = function () {
    return 7;
  };
  return arr.f(); // → throws "f is not a function"
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
