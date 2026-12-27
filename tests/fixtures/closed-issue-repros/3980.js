var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function* g(a, b) {
  b = a;
  yield 0;
  yield b;
}
log([...g(3)][1]);
