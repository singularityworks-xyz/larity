"""Local replay only. Private stdin/stdout, no downloads or transcript logging."""

import hashlib
import json
import os
import resource
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


def checked(name, expected):
    path = Path(sys.argv[1]) / name
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected {name} digest")
    return str(path)


model = checked("model.onnx", "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1")
vocab = checked("tokenizer.json", "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0")
tokenizer = Tokenizer.from_file(vocab)
tokenizer.padding = None
tokenizer.truncation = None
encoder = tokenizer.compile()
options = ort.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
options.add_session_config_entry("session.intra_op.allow_spinning", "0")
session = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])


def embed(text):
    start = time.process_time_ns()
    ids = encoder.encode(text).ids
    # Preserve the final separator when truncating to the trained sentence limit.
    truncated = len(ids) > 256
    if truncated:
        ids = ids[:255] + ids[-1:]
    tokens = np.asarray([ids], dtype=np.int64)
    states = session.run(None, {
        "input_ids": tokens,
        "attention_mask": np.ones_like(tokens),
        "token_type_ids": np.zeros_like(tokens),
    })[0]
    vector = states[0].mean(axis=0)
    norm = np.linalg.norm(vector)
    if vector.shape != (384,) or not np.isfinite(norm) or norm <= 0:
        raise ValueError("Invalid embedding")
    return {
        "vector": (vector / norm).tolist(),
        "truncated": truncated,
        "cpuMs": (time.process_time_ns() - start) / 1e6,
        "rssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }


os.set_blocking(sys.stdin.fileno(), True)
os.set_blocking(sys.stdout.fileno(), True)
for line in sys.stdin:
    request = json.loads(line)
    print(json.dumps({"id": request["id"], **embed(request["text"])}), flush=True)
