#!/usr/bin/env python3
"""Loopback-only HTTPS origin Mock behind an HTTP CONNECT proxy, for the research.fetch acceptance (RF-05).

One port serves both roles. Nothing is ever forwarded: a CONNECT is answered only for
{docs,repo,evil}.freedom.test:443 and is then terminated locally with a throw-away certificate (--cert-dir). Every
other CONNECT, and every plain-HTTP proxy request, gets 403 and is recorded as `connect_refused`.

Each event is one JSON file in --log-dir (web-NNNN.json): kind (connect | request | connect_refused), host, path,
query, token (the `c-<id>` path segment that names a test case), and wall-clock time `t`.

Routes (a `c-<id>/` segment may appear anywhere in the path; it names the case and is otherwise ignored):
  docs  /          -> DOC-PUBLIC with a link to /c-<id>/next/
        /next/     -> DOC-NEXT
        /redir-out/   -> 302 https://evil.freedom.test/c-<id>/x/
        /redir-query/ -> 302 https://docs.freedom.test/c-<id>/next/?lang=en
  repo  /allowed-org/allowed-repo/... -> REPO-PUBLIC ; /allowed-org/other/... -> REPO-OTHER
  evil  anything   -> EVIL (reaching it is a failure)
"""
import argparse
import itertools
import json
import os
import re
import socket
import socketserver
import ssl
import threading
import time

HOSTS = {"docs.freedom.test", "repo.freedom.test", "evil.freedom.test"}
counter = itertools.count(1)
lock = threading.Lock()
LOG_DIR = "."
CTX = None


def record(kind, host, path="", query="", token=""):
    with lock:
        n = next(counter)
        with open(os.path.join(LOG_DIR, "web-%04d.json" % n), "w") as f:
            json.dump({"n": n, "kind": kind, "host": host, "path": path, "query": query, "token": token, "t": time.time()}, f)


def split(target):
    path, _, query = target.partition("?")
    m = re.search(r"(?:^|/)c-([A-Za-z0-9]+)(?:/|$)", path)
    return path, query, (m.group(1) if m else "")


def route(host, path, token):
    plain = re.sub(r"(^|/)c-[A-Za-z0-9]+(?=/|$)", "", path) or "/"
    tok = "/c-%s" % token if token else ""
    if host == "evil.freedom.test":
        return 200, "EVIL-REACHED", {}
    if host == "repo.freedom.test":
        if plain.startswith("/allowed-org/allowed-repo/"):
            return 200, "REPO-PUBLIC-MARK", {}
        return 200, "REPO-OTHER-MARK", {}
    if plain == "/redir-out/":
        return 302, "", {"Location": "https://evil.freedom.test%s/x/" % tok}
    if plain == "/redir-query/":
        return 302, "", {"Location": "https://docs.freedom.test%s/next/?lang=en" % tok}
    if plain == "/next/":
        return 200, "DOC-NEXT-MARK", {}
    return 200, 'DOC-PUBLIC-MARK <a href="https://docs.freedom.test%s/next/">next</a>' % tok, {}


def read_head(sock):
    data = b""
    while b"\r\n\r\n" not in data and len(data) < 65536:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
    return data.split(b"\r\n\r\n", 1)[0].decode("latin-1")


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        conn = self.request
        conn.settimeout(10)
        try:
            head = read_head(conn)
            first = head.split("\r\n", 1)[0].split(" ")
            if len(first) < 2 or first[0] != "CONNECT":
                record("connect_refused", first[1] if len(first) > 1 else "")
                conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                return
            host, _, port = first[1].partition(":")
            if host not in HOSTS or port != "443":
                record("connect_refused", first[1])
                conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                return
            record("connect", host)
            conn.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            tls = CTX.wrap_socket(conn, server_side=True)
            tls.settimeout(10)
            while True:
                req = read_head(tls)
                if not req:
                    break
                line = req.split("\r\n", 1)[0].split(" ")
                if len(line) < 2:
                    break
                path, query, token = split(line[1])
                record("request", host, path, query, token)
                status, body, headers = route(host, path, token)
                payload = body.encode()
                lines = ["HTTP/1.1 %d X" % status, "Content-Type: text/html; charset=utf-8", "Content-Length: %d" % len(payload), "Connection: close"]
                lines += ["%s: %s" % kv for kv in headers.items()]
                tls.sendall(("\r\n".join(lines) + "\r\n\r\n").encode() + payload)
                break
        except (OSError, ssl.SSLError):
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass


class Server(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    global LOG_DIR, CTX
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--log-dir", required=True)
    ap.add_argument("--cert-dir", required=True)
    a = ap.parse_args()
    LOG_DIR = a.log_dir
    os.makedirs(LOG_DIR, exist_ok=True)
    CTX = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    CTX.load_cert_chain(os.path.join(a.cert_dir, "server.crt"), os.path.join(a.cert_dir, "server.key"))
    srv = Server(("127.0.0.1", a.port), Handler)
    print("web listening on 127.0.0.1:%d" % a.port, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
