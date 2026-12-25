var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var arr = [1, 2, 3];
arr.q = 12;
log(Reflect.deleteProperty(arr, "q"), arr.q);
function f() {}
f.z = 1;
log(Reflect.deleteProperty(f, "z"), f.z, Reflect.deleteProperty(new Date(0), "n"));
