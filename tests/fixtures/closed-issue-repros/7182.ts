var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const arr = [1, 2];
const keys: string[] = [];
for (const k in { ...arr, z: 1 }) keys.push(k);
__log(keys.join());
// node:  0,1,z
// all 3 lanes: length,toString,toLocaleString,…,z

var out = __out;
