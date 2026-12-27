class C {
  s: any = "x";
  u: number | string = 1;
  o: string | undefined = "q";
  b: any = true;
  static z: any = "a";
  e?: number;
}
const c = new C();
c.s -= 1;
c.u += "t" as any;
c.o &&= "r";
c.b += 1;
C.z += 5;
var out = String(c.s) + c.u + c.o + c.b + C.z;
const f: any = Object.freeze(new C());
try {
  f.u += 1;
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
