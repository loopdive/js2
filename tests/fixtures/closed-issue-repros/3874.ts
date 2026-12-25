var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class Registry extends Map<string, number> {}
const plain = new Map<string, number>();
plain.set("x", 1);
const r = new Registry();
function test(): number {
  return (plain.has("x") ? 1 : 0) + (r.has("a") ? 1 : 0);
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
