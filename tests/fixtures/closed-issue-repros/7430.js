var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
class A {
  f;
  g = () => 4;
}
var o = new A();
var n = null;
log(o?.f?.(), o?.g?.(), n?.f?.());
