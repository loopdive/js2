var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function c(o) {
  return o?.f?.();
}
log(
  c({
    f() {
      return 6;
    },
  }),
  c([]),
  c({}),
  c(null),
);
