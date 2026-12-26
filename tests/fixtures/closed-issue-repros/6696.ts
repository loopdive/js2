var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run(cb: (s: string) => boolean) {
  const a: string[] = ["a", "bb"];
  return a.filter(cb).length;
}
function test(): number {
  return run((s) => s.length > 1);
}
// standalone: 0   (JS-host: 1, expected 1)

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
