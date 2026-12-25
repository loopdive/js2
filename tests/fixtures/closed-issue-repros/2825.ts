var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): number {
  {
    let s = 42;
    class C {
      m(): number {
        return s;
      }
    }
    return new C().m();
  }
}
// => 0   (should be 42)

// arrow inside the method — the method's capture channel never fires at all
function t3(): number {
  {
    let s = 42;
    class C {
      m(): number {
        const g = () => s;
        return g();
      }
    }
    return new C().m();
  }
}
// => 0   (should be 42)

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t3() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
