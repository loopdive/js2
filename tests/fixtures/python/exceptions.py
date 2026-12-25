"""`try`, `except`, `else`, `finally` and `raise` (#9607)."""

def parse(text: str) -> int:
    if text == "":
        raise ValueError("empty")
    if text == "x":
        raise IndexError
    return len(text)

def attempt(text: str) -> int:
    try:
        print("try", text)
        return parse(text)
    except ValueError as error:
        print("bad:", error)
        return -1
    except (IndexError, TypeError) as error:
        print("index:", str(error) == "", f"<{error}>")
        raise RuntimeError("again") from error
    else:
        print("never")
    finally:
        print("done", text)

print(attempt("abc"))
print(attempt(""))
try:
    attempt("x")
except Exception as e:
    print("caught", e)
else:
    print("no")

def loop() -> int:
    total = 0
    for i in range(5):
        try:
            if i == 1:
                continue
            if i == 3:
                break
            total += 10 // (i - 2)
        except ZeroDivisionError as e:
            print(i, e)
            total += 100
        else:
            print("else", i)
        finally:
            total += 1
            print("finally", i)
    return total
print(loop())

def override() -> int:
    try:
        raise ValueError("lost")
    finally:
        return 3
print(override())

def again() -> None:
    try:
        try:
            print([1][4])
        except LookupError:
            print("reraise")
            raise
    except IndexError as e:
        kept = e
        print("outer", kept)
        raise kept
try:
    again()
except ArithmeticError:
    print("no")
except:
    print("bare")
error = ValueError("made")
print(error)
try:
    raise error
except ValueError as other:
    print(other is error)
try:
    try:
        raise ValueError
    except TypeError:
        print("no")
    finally:
        print("fin")
except ValueError:
    print("v")
for word in ["a", "", "bc"]:
    try:
        n = parse(word)
    except ValueError:
        n = 0
    print(n)


def first_even(numbers: list[int]) -> int:
    for number in numbers:
        try:
            if number % 2 == 0:
                return number
        finally:
            print("seen", number)
    return -1


def leaves_by_continue() -> int:
    for _ in range(3):
        try:
            return 1
        finally:
            continue
    return 7


def fail(depth: int) -> int:
    if depth == 0:
        raise RuntimeError("deep")
    try:
        return fail(depth - 1)
    except ValueError:
        return 0
    finally:
        print("up", depth)


class Positive:
    def __init__(self, value: int) -> None:
        if value < 0:
            raise ValueError(f"negative: {value}")
        self.value = value

    def __str__(self) -> str:
        if self.value == 0:
            raise TypeError("zero")
        return f"+{self.value}"


def nested(count: int) -> str:
    text = ""
    while count > 0:
        count -= 1
        try:
            try:
                if count % 2:
                    raise ValueError(str(count))
                text += "e"
            except ValueError as error:
                text += str(error)
                if count == 1:
                    continue
                text += "."
            else:
                text += "!"
            finally:
                text += "|"
        finally:
            text += ";"
    return text


print(first_even([1, 3, 4, 6]), first_even([]), leaves_by_continue(), nested(6))
for value in [1, -1, 0]:
    try:
        print(Positive(value))
    except ValueError as problem:
        print("value:", problem)
    except TypeError as problem:
        print("type:", problem)
try:
    fail(3)
except ArithmeticError:
    print("no")
except (LookupError, RuntimeError) as problem:
    print(problem)
try:
    try:
        raise ValueError("first")
    finally:
        raise TypeError("second")
except TypeError as problem:
    kept = problem
print(kept, kept is kept)
try:
    pass
except ValueError:
    print("no")
else:
    print("else")
finally:
    print("finally")
