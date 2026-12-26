var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const a: any[] = new Array(3);
a[0] = "b";
__log(2 in a, 0, 0); // true   (node false)
const b: any[] = ["b", , "a"];
__log(1 in b, b.hasOwnProperty(1)); // true true (node false false)
__log(["b", , "a", undefined].map((v) => typeof v).join()); // "string,undefined,..." (node "string,,...") — all lanes, host included
const c: any[] = [];
c.push("c");
c.push("a");
c.push("b");
delete c[2];
String(c[2]); // native-first traps, standalone "null"
const d: any[] = [];
d.push("b");
d[4] = "a";
__log(2 in d, 0, 0); // true   (node false) — cf. #7164

var out = __out;
