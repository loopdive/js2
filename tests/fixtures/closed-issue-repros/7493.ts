var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let n = 0;
function test(): number {
  const a: bigint[] = [5n, 6n];
  a.forEach(add);
  return n;
}
function add(x: bigint): void {
  if (typeof x === "bigint") n++;
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
