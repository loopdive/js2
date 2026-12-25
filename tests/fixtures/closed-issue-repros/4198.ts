var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function getOwn(this: any): any {
  return this.raw;
}

function test(): number {
  var o: any = { raw: 5 };
  Object.defineProperty(o, "p", { get: getOwn, configurable: true });
  return o.p === 5 ? 1 : 30; // → 30
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
