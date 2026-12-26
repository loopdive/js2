var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function h(p) {
  return "toString" in p;
}
log(
  h({ x: 1 }),
  h([1]),
  h(function () {}),
);
