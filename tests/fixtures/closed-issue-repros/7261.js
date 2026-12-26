var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function g3(o) {
  if (o.f()) return true;
  return false;
}
function mk(k) {
  return {
    f: function () {
      return k;
    },
  };
}
log(g3(mk(1)), g3(mk(0)));
