var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function K() {}
K.prototype.k = function () {
  return 3;
};
function f(o) {
  return o.k();
}
log(f(new K()));
