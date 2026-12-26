"""Values in a format: f-strings, format, %, round."""
import json

numbers = [0.5, 1.5, -2.675, 0.0, 1e22, 123456.789, 5e-324]
for spec in [".2f", "e", "g", ".3g", ",.1f", "+.0f", "#.3g", "010.2f", ".1%", "", ".4", "z.0f"]:
    print(spec, [f"{x:{spec}}" for x in numbers])
for spec in ["d", "x", "#X", "b", "08,d", "_b", "+d", "^9", "*<6", ".1f", "c"]:
    print(spec, [f"{n:{spec}}" for n in [65, 7, 1234567 if spec != "c" else 97]])
for spec in [">5", "*^6", ".2", "<5s", "05"]:
    print(spec, [f"[{t:{spec}}]" for t in ["ab", "abcdef"]])
for spec in ["d", ".2", ",s", "q", "=5", ".", "5x5", ",_"]:
    for part in range(3):
        try:
            print(format(1.5, spec) if part == 0 else format("a", spec) if part == 1 else format(3, spec))
        except ValueError as error:
            print(spec, error)

w = 6
name = "ab"
print(f"{w=} {name = !r:>5} {name!r:>{w}} {{{w * 2 = }}} {True:3}")
print("{} {} {{}}".format(1, name), "{1}-{0}-{x:>{w}}".format("a", "b", x=2, w=4))
print("%s %5s|%-5s|%05d|%+.2f|%x|%5.1f%%|%c|%r" % (name, name, w, 42, 2.345, 255, 12.25, 65, name))
print([round(x) for x in [0.5, 1.5, 2.5, -0.5]], round(2.675, 2), round(1234, -2), round(1250, -2), round(1e300, 3))
print(hex(255), oct(-8), bin(5), hex(0))
values = json.loads('{"price": 9.995, "count": 3, "name": "x", "list": [1]}')
print(f"{values['price']:.2f} {values['count']:>4} {values['name']:>4}", "%d%%" % values["count"])
try:
    print(f"{values['list']:>4}")
except TypeError as error:
    print(error)
