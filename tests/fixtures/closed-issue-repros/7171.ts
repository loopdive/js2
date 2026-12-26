var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const g: any[] = ["b", , "a", undefined];
__log(1 in g, 0, 0); // true    (node false)
__log(g.map((_, i) => i in g).join()); // all false (node true,,true,true — map skips the hole)

var out = __out;
