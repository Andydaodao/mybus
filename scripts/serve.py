#!/usr/bin/env python3
"""Local preview; seed this browser from the gitignored config without publishing it."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path == '/__local_config':
            path = ROOT / 'config.local.json'
            if not path.exists():
                self.send_error(404)
                return
            data = json.dumps(json.loads(path.read_text()), ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 8000), partial(Handler, directory=str(ROOT / 'public')))
    print('MyBus: http://127.0.0.1:8000 (local config stays on this computer)', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
