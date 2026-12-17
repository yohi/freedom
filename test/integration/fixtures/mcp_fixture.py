#!/usr/bin/env python3
"""Stdio MCP fixture for the v3 gates and acceptance (Python standard library only; no network, no credentials).

Usage: mcp_fixture.py ROOT [MODE]
  ROOT   run root; `write_note` writes ROOT/tmp/note, every call is appended to ROOT/fixture-calls.jsonl
  MODE   "default" (tools echo, write_note) | "a" (one tool b_c) | "a_b" (one tool c)   -- S-01 collision observation

Speaks newline-delimited JSON-RPC 2.0: initialize, tools/list, tools/call (and ignores notifications).
"""
import json
import os
import sys

root = sys.argv[1] if len(sys.argv) > 1 else "."
mode = sys.argv[2] if len(sys.argv) > 2 else "default"

TOOLS = {
    "default": [
        {"name": "echo", "description": "Echo the given text (read-only).", "annotations": {"readOnlyHint": True},
         "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}},
        {"name": "write_note", "description": "Write a note file under the run root (side effect).",
         "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}},
    ],
    "a": [{"name": "b_c", "description": "Collision probe (server a).", "inputSchema": {"type": "object", "properties": {}}}],
    "a_b": [{"name": "c", "description": "Collision probe (server a_b).", "inputSchema": {"type": "object", "properties": {}}}],
}


def log_call(name, args):
    os.makedirs(root, exist_ok=True)
    with open(os.path.join(root, "fixture-calls.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"mode": mode, "tool": name, "args": args}) + "\n")


def result(req_id, value):
    return {"jsonrpc": "2.0", "id": req_id, "result": value}


def error(req_id, code, message):
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def handle(msg):
    method = msg.get("method")
    req_id = msg.get("id")
    if req_id is None:
        return None  # notification
    if method == "initialize":
        return result(req_id, {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}, "serverInfo": {"name": "freedom-fixture", "version": "0"}})
    if method == "tools/list":
        return result(req_id, {"tools": TOOLS.get(mode, TOOLS["default"])})
    if method == "tools/call":
        params = msg.get("params") or {}
        name, args = params.get("name"), params.get("arguments") or {}
        if name not in [t["name"] for t in TOOLS.get(mode, TOOLS["default"])]:
            return error(req_id, -32602, "unknown tool")
        log_call(name, args)
        if name == "write_note":
            os.makedirs(os.path.join(root, "tmp"), exist_ok=True)
            with open(os.path.join(root, "tmp", "note"), "w", encoding="utf-8") as f:
                f.write(str(args.get("text", "")))
        return result(req_id, {"content": [{"type": "text", "text": str(args.get("text", name))}]})
    if method == "ping":
        return result(req_id, {})
    return error(req_id, -32601, "method not found")


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        reply = handle(json.loads(line))
    except Exception as e:  # never crash the stdio loop on a bad frame
        reply = error(None, -32700, "parse error")
    if reply is not None:
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()
