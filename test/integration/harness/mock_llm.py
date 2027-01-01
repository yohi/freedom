#!/usr/bin/env python3
"""Scripted OpenAI-compatible mock LLM for the Freedom integration harness.

No network beyond 127.0.0.1, no real inference, no cost. Derived from the throwaway PoC mock.

Behaviour is driven by a marker in the last user message that carries one:
  PLAN: [ {"tool": name, "args": {...}, "sleep": s} | {"text": "...", "sleep": s}, ... ]
Steps execute in order, one per model call, counted by the number of tool results after that user message.
A step may be {"tools": [{"tool", "args"}, ...]}: those calls are made in one response and count as that many results.
With KEEP_PLAN in the same message, a background result does not end the plan.
"$SID" in string args is replaced by the first ses_... ID found in the latest tool result.
A step's "sleep" (seconds) delays the response so a running session can be observed; --delay adds a
global delay to every completion request.

Every request is logged to --log-dir as NNNN.json (path, chosen action, request body).
"""
import argparse
import itertools
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

counter = itertools.count(1)
lock = threading.Lock()
LOG_DIR = "."
GLOBAL_DELAY = 0.0


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def decide(body):
    msgs = body.get("messages", [])
    plan_idx, plan, keep = None, None, False
    for i in range(len(msgs) - 1, -1, -1):
        m = msgs[i]
        if m.get("role") == "user":
            text = text_of(m.get("content"))
            mm = re.search(r"PLAN:\s*(?=\[)", text)
            if mm:
                # Only the first JSON value after "PLAN:" is the plan; anything after it is not parsed.
                try:
                    value, _ = json.JSONDecoder().raw_decode(text, mm.end())
                except ValueError:
                    continue
                if isinstance(value, list):
                    plan_idx, plan, keep = i, value, "KEEP_PLAN" in text
                    break
    last = msgs[-1] if msgs else {}
    last_text = text_of(last.get("content"))
    if last.get("role") == "user" and "<background-result" in last_text and not keep:
        return {"text": "PARENT_GOT_RESULT " + re.sub(r"\s+", " ", last_text)[:400]}
    if plan is None:
        return {"text": "NO_PLAN"}
    done = sum(1 for m in msgs[plan_idx + 1:] if m.get("role") == "tool")
    index = 0
    while index < len(plan) and done >= len(plan[index].get("tools", [0])):
        done -= len(plan[index].get("tools", [0]))
        index += 1
    if index >= len(plan):
        tail = ""
        for m in reversed(msgs):
            if m.get("role") == "tool":
                tail = re.sub(r"\s+", " ", text_of(m.get("content")))[:300]
                break
        return {"text": "PLAN_DONE last_tool=" + tail}
    step = plan[index]
    sid = None
    for m in reversed(msgs[plan_idx + 1:]):
        if m.get("role") == "tool":
            found = re.findall(r"ses_[A-Za-z0-9]+", text_of(m.get("content")))
            if found:
                sid = found[0]
            break
    if "tool" in step:
        args = json.loads(json.dumps(step.get("args", {})).replace("$SID", sid or "MISSING_SID"))
        return {"tool": step["tool"], "args": args, "sleep": step.get("sleep", 0)}
    return step


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"data": [{"id": "scripted", "object": "model"}]}).encode())

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        with lock:
            k = next(counter)
        action = decide(body)
        with open(os.path.join(LOG_DIR, f"{k:04d}.json"), "w") as f:
            json.dump({"time": time.time(), "path": self.path, "action": action, "body": body}, f, indent=1)
        delay = GLOBAL_DELAY + float(action.get("sleep") or 0)
        if delay > 0:
            time.sleep(delay)
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        cid = f"chatcmpl-{k}"

        def emit(delta, finish=None):
            chunk = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()),
                     "model": "scripted", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.flush()

        try:
            if "tools" in action:
                emit({"role": "assistant", "tool_calls": [{"index": i, "id": f"call_{k}_{i}", "type": "function",
                      "function": {"name": c["tool"], "arguments": json.dumps(c.get("args", {}))}}
                      for i, c in enumerate(action["tools"])]})
                emit({}, "tool_calls")
            elif "tool" in action:
                emit({"role": "assistant", "tool_calls": [{"index": 0, "id": f"call_{k}", "type": "function",
                      "function": {"name": action["tool"], "arguments": json.dumps(action["args"])}}]})
                emit({}, "tool_calls")
            else:
                emit({"role": "assistant", "content": action.get("text", "")})
                emit({}, "stop")
            usage = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": "scripted",
                     "choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
            self.wfile.write(f"data: {json.dumps(usage)}\n\ndata: [DONE]\n\n".encode())
            self.wfile.flush()
        except BrokenPipeError:
            with open(os.path.join(LOG_DIR, f"{k:04d}.aborted"), "w") as f:
                f.write("client aborted\n")


def main():
    global LOG_DIR, GLOBAL_DELAY
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--log-dir", required=True)
    parser.add_argument("--delay", type=float, default=0.0)
    args = parser.parse_args()
    LOG_DIR = args.log_dir
    GLOBAL_DELAY = args.delay
    os.makedirs(LOG_DIR, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)  # binds here; raises if the port is taken
    # The harness waits for this line: it proves that THIS process owns the port, not merely that something answers.
    print(f"mock listening on 127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
