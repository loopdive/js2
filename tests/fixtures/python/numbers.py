"""Where Python's numbers and texts differ from JavaScript's."""


def integers(a: int, b: int) -> None:
    print(a // b, a % b, a / b, -a, abs(a), a * b, a ** 2)


def floats(a: float, b: float) -> None:
    print(a // b, a % b, a / b, -a, abs(a), a * b)


for sign in [1, -1]:
    integers(7 * sign, 2)
    integers(7 * sign, -2)
    integers(0, 5 * sign)
    floats(7.5 * sign, 2.0)
    floats(7.5 * sign, -2.0)
    floats(0.0, 5.0 * sign)

for value in [0.0, -0.0, 1.0, 1e15, 1e16, 123456789012345680000.0, 1e22, 0.0001, 0.00001234, 1.5e-7, 5e-324, 1e308 * 10.0]:
    print(value, -value, f"{value}", [value])

nan = 1e308 * 10.0 - 1e308 * 10.0
print(nan, nan == nan, nan != nan, bool(nan))
print(1 == 1.0, True + True, True == 1, 3 > 2 > 1, 1 < 3 < 2, not 0, not "", not [0])
print(0 or 5, 3 and 0, "" or "empty", min(3, 1, 2), max(2.5, -1.0), max(True, False))
print(int(-2.7), int(2.7), int(True), float(3), 7 / 7, 2 ** 10, -2 ** 2, 9007199254740991 // 2)
print(str(1.0) + str(10) + str(False) + str([1.0, 2.5]), "\x41\t\u00e9\101", r"\n" "x" '''a"b''')
