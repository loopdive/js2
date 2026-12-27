# Python in a pipe: echo 3 4 8 | average


def main(args: list[str], text: str) -> str:
    total = 0.0
    count = 0
    for word in text.split():
        total += float(word)
        count += 1
    if count == 0:
        return "no numbers\n"
    return str(total / count) + "\n"
