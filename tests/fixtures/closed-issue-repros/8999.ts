var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
interface Item {
  id: number;
  name: string;
}
const it: Item = { id: 5, name: "x" };
__log(JSON.stringify(it)); // node: {"id":5,"name":"x"}   ours: null

var out = __out;
