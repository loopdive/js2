let r: any = "5";
let t = "5";
(t as any) = 1;
var out = "" + ((t as any) == 1);
var s2 = t;
out += typeof s2;
function ty(x: any) {
  return typeof x;
}
out += ty(t);
function mk() {
  let a = "x";
  (a as any) = 3;
  return () => a;
}
out += typeof mk()();
