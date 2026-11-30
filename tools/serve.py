"""Serve the demo and one local release checkpoint on loopback."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from whittle_paths import default_model

ROOT = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, default=8765)
parser.add_argument('--directory', type=Path, default=ROOT)
parser.add_argument('--model', type=Path, default=default_model(),
                    help='the model to serve (default: $WHITTLE_MODELS/whittle-9b-WTG2_0.whittlebin, '
                         'where WHITTLE_MODELS defaults to ~/models/whittle)')
options = parser.parse_args()

class DemoHandler(SimpleHTTPRequestHandler):
    def translate_path(self, url):
        if urlsplit(url).path == '/checkpoints/whittle-9b.whittlebin':
            return str(options.model.expanduser().resolve())
        return super().translate_path(url)

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass

if __name__ == '__main__':
    handler = partial(DemoHandler, directory=str(options.directory.resolve()))
    with ThreadingHTTPServer(('127.0.0.1', options.port), handler) as server:
        print(f'Whittle is available at http://localhost:{server.server_port}/', flush=True)
        server.serve_forever()
