var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function f(a, b) {
  return arguments.length;
}
log(f.call({}, 1), f.apply({}, [1]), f.call({}, 1, 2, 3));
