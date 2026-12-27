"""
nanoGPT in PyTorch. model.py is github.com/karpathy/nanoGPT, unchanged.
It writes letters on the graphics processor and then on the CPU, and both
write the same ones. Nobody has trained it, so they mean nothing.
A browser without WebGPU runs it on the CPU alone.
"""
import time

import torch
from model import GPT, GPTConfig

config = GPTConfig(
    block_size=64, vocab_size=27, n_layer=4, n_head=4, n_embd=256, dropout=0.0
)
letters = "abcdefghijklmnopqrstuvwxyz "
index_of = {letter: index for index, letter in enumerate(letters)}


def write(device):
    torch.manual_seed(1337)
    model = GPT(config).to(device)
    model.eval()
    hello = [index_of[letter] for letter in "hello"]
    prompt = torch.tensor([hello], dtype=torch.long, device=device)
    model.generate(prompt, 1)  # the first run also prepares the kernels
    start = time.perf_counter()
    written = model.generate(prompt, 40, temperature=0.8, top_k=5)
    text = "".join([letters[index] for index in written[0].tolist()])
    milliseconds = int((time.perf_counter() - start) * 1000)
    print(text)
    print(f"{device}: {milliseconds} ms")


if torch.accelerator.is_available():
    write(torch.accelerator.current_accelerator())
else:
    print("This browser has no WebGPU for the program.")
write("cpu")

# model.py has this licence:
#
# MIT License
#
# Copyright (c) 2022 Andrej Karpathy
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
