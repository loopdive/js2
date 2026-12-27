"""Memory shared with files, which a js2 program has none of: packages can import `mmap`, and a map raises."""

ACCESS_DEFAULT, ACCESS_READ, ACCESS_WRITE, ACCESS_COPY = range(4)
MAP_SHARED, MAP_PRIVATE = 1, 2
PROT_READ, PROT_WRITE, PROT_EXEC = 1, 2, 4
ALLOCATIONGRANULARITY = PAGESIZE = 65536
error = OSError


class mmap:
    def __new__(cls, *arguments, **named):
        raise OSError("a js2 program cannot map files into memory")
