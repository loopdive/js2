var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): number {
  const a: any = { v: 1 };
  const arr: any[] = [a];
  const m = new Map<any, number>();
  m.set(a, 7);
  let code = 0;
  if (m.get(a) == 7) code += 1; // direct loose  — FALSE (wrong)
  if (m.get(a) === 7) code += 2; // direct strict — FALSE (wrong)
  const g = m.get(a);
  if (g == 7) code += 10; // local loose  — true
  if (g === 7) code += 20; // local strict — true
  if (arr.length === 1) code += 100;
  return code; // node/gc: 133 · standalone: 130
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
