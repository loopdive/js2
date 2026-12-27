from typing import Any, Iterator


# Arguments whose type only the run knows.
values: list[Any] = ["b", 5, None, True, 1.5, [1]]
for value in values:
    for place in range(8):
        try:
            if place == 0:
                print("abab".find(value), "abab".split(value))
            elif place == 1:
                print("abab".startswith(value))
            elif place == 2:
                print("abab".replace("a", value))
            elif place == 3:
                print("abab".strip(value))
            elif place == 4:
                print("abab".ljust(7, value), "abab".removeprefix(value))
            elif place == 5:
                print("abab".zfill(value))
            elif place == 6:
                print("abab".find("b", value))
            else:
                print("-".join(value), "%c" % value)
        except TypeError as error:
            print(error)


def shown(value: int | None, spec: str) -> str:
    return format(value, spec)


print(shown(None, ""), shown(3, "5"))
for spec in [",,", ",_", "__", "é", ", ", "_é", "9223372036854775808", ".2147483648f", ".", ",,d", "0000005"]:
    try:
        print(repr(format(1, spec)))
    except ValueError as error:
        print(error)


# What a list takes grows it one by one.
def lengths(numbers: list[int]) -> Iterator[int]:
    for _ in range(3):
        yield len(numbers)


numbers = [1, 2]
numbers.extend(lengths(numbers))
numbers += (len(numbers) for _ in range(2))
numbers += [len(numbers) for _ in range(2)]
numbers.extend(numbers)
print(numbers, numbers.index(numbers[-1], -5), numbers.index(3, -100, -1))

anything: Any = [1]
anything.extend(anything)
anything += anything
anything += "xy"
print(anything, anything + anything)

x = 5
nothing = None if x == 1 else None if x == 2 else None if x == 3 else None if x == 4 else None if x == 6 else 7
some = [] if x == 1 else [] if x == 2 else [] if x == 3 else [] if x == 4 else [] if x == 6 else [7]
print(nothing, some, {} if x == 1 else {1: 2})
