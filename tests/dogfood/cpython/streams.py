# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Run inside the threaded guest. The process deadline also covers blocking calls."""
import errno
import fcntl
import os
import select
import socket
import threading
import time
import unittest
from contextlib import contextmanager


@contextmanager
def worker(action):
    failures = []

    def run():
        try:
            time.sleep(0.03)
            action()
        except BaseException as exc:
            failures.append(exc)

    thread = threading.Thread(target=run)
    thread.start()
    try:
        yield
    finally:
        thread.join()
    if failures:
        raise failures[0]


class Streams(unittest.TestCase):
    def pipe(self):
        r, w = os.pipe()
        self.addCleanup(os.close, r)
        self.addCleanup(os.close, w)
        return r, w

    def fifo(self):
        path = "/tmp/stream"
        os.mkfifo(path)
        self.addCleanup(os.unlink, path)
        return path

    def test_fifo_reader_first(self):
        path = self.fifo()

        def send():
            with open(path, "wb", buffering=0) as writer:
                writer.write(b"buffered before close")

        with worker(send), open(path, "rb") as reader:
            self.assertEqual(reader.read(), b"buffered before close")

    def test_fifo_writer_first(self):
        path = self.fifo()

        def receive():
            with open(path, "rb", buffering=0) as reader:
                self.assertEqual(select.select([reader], [], [])[0], [reader])
                self.assertEqual(reader.readall(), b"ab" * 50000)

        with worker(receive), open(path, "wb", buffering=0) as writer:
            remaining = memoryview(b"ab" * 50000)
            while remaining:
                n = writer.write(remaining)
                self.assertGreater(n, 0)
                remaining = remaining[n:]

    def test_final_close_unlocks(self):
        with open("/tmp/flock", "w+b") as owner, open("/tmp/flock", "rb") as waiter:
            fcntl.flock(owner, fcntl.LOCK_EX)
            alias = os.dup(owner.fileno())
            owner.close()
            with self.assertRaises(BlockingIOError):
                fcntl.flock(waiter, fcntl.LOCK_SH | fcntl.LOCK_NB)
            with worker(lambda: os.close(alias)):
                fcntl.flock(waiter, fcntl.LOCK_SH)

    def test_resize_wakes_writer(self):
        r, w = self.pipe()
        self.assertEqual(fcntl.fcntl(r, fcntl.F_SETPIPE_SZ, 4096), 4096)
        os.write(w, b"a" * 4096)
        with worker(lambda: fcntl.fcntl(r, fcntl.F_SETPIPE_SZ, 8192)):
            self.assertEqual(os.write(w, b"more"), 4)
        self.assertEqual(os.read(r, 8192), b"a" * 4096 + b"more")

    def test_pipe(self):
        r, w = self.pipe()
        with worker(lambda: os.write(w, b"one")):
            self.assertEqual(os.read(r, 8), b"one")
        os.set_blocking(r, False)
        with self.assertRaises(BlockingIOError):
            os.read(r, 1)
        os.set_blocking(r, True)
        with worker(lambda: os.write(w, b"two")):
            self.assertEqual(select.select([r], [], []), ([r], [], []))
        self.assertEqual(os.read(r, 3), b"two")

    def test_atomic_write(self):
        r, w = self.pipe()
        os.write(w, b"x" * 65536)

        def drain():
            self.assertEqual(os.read(r, 4095), b"x" * 4095)
            time.sleep(0.02)
            self.assertEqual(os.read(r, 1), b"x")

        with worker(drain):
            self.assertEqual(os.writev(w, [b"a", b"b" * 4095]), 4096)
        parts = [bytearray(512) for _ in range(128)]
        self.assertEqual(os.readv(r, [bytearray(), *parts, bytearray()]), 65536)
        self.assertEqual(b"".join(parts), b"x" * 61440 + b"a" + b"b" * 4095)

    def test_close(self):
        r, w = os.pipe()
        self.addCleanup(os.close, r)
        other = os.dup(w)
        os.close(w)
        with worker(lambda: os.close(other)):
            self.assertEqual(os.read(r, 1), b"")

    def test_reuse(self):
        r, original = self.pipe()
        new, writer = self.pipe()

        def replace():
            os.dup2(new, r)
            os.write(writer, b"x")
            os.write(original, b"y")

        with worker(replace):
            self.assertEqual(os.read(r, 1), b"y")
        self.assertEqual(os.read(r, 1), b"x")

    def test_poll_replaced(self):
        r, _ = self.pipe()
        new, writer = self.pipe()
        os.write(writer, b"x")
        with worker(lambda: os.dup2(new, r)):
            with self.assertRaises(OSError) as exc:
                select.select([r], [], [], 5)
            self.assertEqual(exc.exception.errno, errno.EBADF)
        self.assertEqual(os.read(r, 1), b"x")

    def test_accept_replaced(self):
        with socket.socket() as listener, socket.socket() as other:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            with worker(lambda: os.dup2(other.fileno(), listener.fileno())):
                with self.assertRaises(OSError) as exc:
                    listener.accept()
                self.assertEqual(exc.exception.errno, errno.EBADF)

    def test_deadline(self):
        r, _ = self.pipe()
        other, writer = self.pipe()
        done = threading.Event()

        def noise():
            while not done.wait(0.01):
                os.write(writer, b"x")
                os.read(other, 1)

        with worker(noise):
            start = time.monotonic()
            try:
                self.assertEqual(select.select([r], [], [], 0.15), ([], [], []))
                self.assertGreaterEqual(time.monotonic() - start, 0.12)
            finally:
                done.set()

    def test_listener(self):
        with socket.socket() as server:
            server.bind(("127.0.0.1", 0))
            server.listen()
            for poll in (True, False):
                with socket.socket() as client, worker(lambda: client.connect(server.getsockname())):
                    if poll:
                        start = time.monotonic()
                        self.assertEqual(select.select([server], [], [server], 5), ([server], [], []))
                        self.assertLess(time.monotonic() - start, 4)
                    with server.accept()[0] as peer:
                        self.assertEqual(peer.getpeername(), client.getsockname())

    def test_waitall(self):
        left, right = socket.socketpair()
        payload = b"abc" * 30000
        with left, right, worker(lambda: left.sendall(payload)):
            self.assertEqual(right.recv(3, socket.MSG_WAITALL | socket.MSG_PEEK), b"abc")
            self.assertEqual(right.recv(len(payload), socket.MSG_WAITALL), payload)

    def test_shutdown(self):
        left, right = socket.socketpair()
        with left, right, worker(lambda: left.shutdown(socket.SHUT_WR)):
            self.assertEqual(right.recv(1), b"")
            right.sendall(b"x")
            self.assertEqual(left.recv(1), b"x")

    def test_datagram(self):
        with socket.socket(type=socket.SOCK_DGRAM) as receiver, socket.socket(type=socket.SOCK_DGRAM) as sender:
            receiver.bind(("127.0.0.1", 0))
            with worker(lambda: sender.sendto(b"", receiver.getsockname())):
                self.assertEqual(receiver.recvfrom(4), (b"", sender.getsockname()))


result = unittest.TestResult()
unittest.defaultTestLoader.loadTestsFromTestCase(Streams).run(result)
if not result.wasSuccessful() or result.skipped:
    raise RuntimeError(result.errors, result.failures, result.skipped)
print(result.testsRun)
