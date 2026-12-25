var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function add(this: any, a: number, b: number): number {
  return (this ? this.base : 0) + a + b;
}
function dbl(x: number): number {
  return x * 2;
}
function t1(): number {
  return Reflect.apply(add, { base: 100 }, [1, 2]) as number;
} // 103 ✓
function t2(): number {
  return Reflect.apply(Math.max, undefined, [3, 9, 4]) as number;
} // 9 ✓
function t3(): number {
  return Reflect.apply(dbl, null, [21]) as number;
} // throws, want 42
function t4(): number {
  const f = (x: number) => x * 2;
  return Reflect.apply(f, undefined, [21]) as number;
} // throws, want 42

try {
  __log(t1() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t2() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t3() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t4() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
