var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): string {
  const a: any = [[1, 2], [3]];
  return a + "";
} // node "1,2,3", wasm "[object Object],[object Object]"

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
