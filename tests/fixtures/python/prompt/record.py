"""What CPython answers to each command of session.txt: python3.13 record.py < commands > session.txt"""
import code
import contextlib
import io
import re
import sys

console = code.InteractiveConsole({"__name__": "__main__", "__builtins__": __builtins__})
for command in sys.stdin.read().split("\n====\n"):
    command = command.split("\n-->\n")[0].strip("\n")
    if not command:
        continue
    output, errors = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
        console.runsource(command + "\n" * ("\n" in command), symbol="single")
    last = errors.getvalue().rstrip("\n").split("\n")[-1]
    answer = output.getvalue() + (f"!{last}" if last else "")
    answer = re.sub("0x[0-9a-f]+", "0x", answer)
    print(command, "-->", answer, "====", sep="\n")
