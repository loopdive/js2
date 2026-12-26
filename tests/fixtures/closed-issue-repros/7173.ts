var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const g: any[] = [];
g.push("b");
g.push(1);
g.push(undefined);
__log(g.map((v) => typeof v).join()); // traps "illegal cast"   (node "string,number,undefined")

var out = __out;
