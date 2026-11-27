import sys
import os
import json
import time
import io
import urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from faster_whisper import WhisperModel

PORT = 5001
HOST = "127.0.0.1"

def is_already_running():
    try:
        req = urllib.request.Request(f"http://{HOST}:{PORT}/health", method="GET")
        with urllib.request.urlopen(req, timeout=1.0) as resp:
            if resp.status == 200:
                return True
    except Exception:
        pass
    return False

if is_already_running():
    print(f"[Whisper Server] Another daemon is already healthy on http://{HOST}:{PORT}. Exiting gracefully.")
    sys.exit(0)

print(f"[Whisper Server] Initializing Faster-Whisper base.en on CPU (int8)...")
t0 = time.time()
model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=4)
print(f"[Whisper Server] Model loaded in {time.time() - t0:.2f}s. Ready for real-time transcription.")

class WhisperHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Clean server logging
        sys.stdout.write(f"[Whisper Server] {args[0]} - {args[1]} {args[2]}\n")

    def do_GET(self):
        if self.path in ("/health", "/status"):
            body = json.dumps({"status": "ok", "model": "base.en"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        if self.path == "/transcribe":
            content_length = int(self.headers.get("Content-Length", 0))
            if content_length == 0:
                self.send_response(400)
                self.end_headers()
                return

            audio_data = self.rfile.read(content_length)
            t_start = time.time()
            try:
                # Transcribe from memory buffer
                audio_file = io.BytesIO(audio_data)
                segments, info = model.transcribe(
                    audio_file,
                    beam_size=1,
                    language="en",
                    condition_on_previous_text=False,
                    vad_filter=True,
                    initial_prompt="Interview, coding, algorithms, system design, data structures, Linux, networks, GPU, ML, method overloading, method overriding, polymorphism."
                )
                text = " ".join([s.text for s in segments]).strip()
                elapsed = time.time() - t_start

                response = {
                    "transcript": text,
                    "language": info.language,
                    "confidence": info.language_probability,
                    "durationSec": round(info.duration, 2),
                    "inferenceSec": round(elapsed, 3)
                }
                print(f"[Whisper Server] Transcribed {info.duration:.2f}s in {elapsed:.3f}s: '{text}'")

                body = json.dumps(response).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:
                print(f"[Whisper Server] Transcription error: {e}")
                err_body = json.dumps({"error": str(e)}).encode("utf-8")
                try:
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(err_body)))
                    self.end_headers()
                    self.wfile.write(err_body)
                except Exception:
                    pass
        else:
            self.send_response(404)
            self.end_headers()

class WhisperServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # Suppress routine client disconnects (ECONNRESET, BrokenPipe)
        pass

def run():
    try:
        server = WhisperServer((HOST, PORT), WhisperHandler)
        print(f"[Whisper Server] Listening on http://{HOST}:{PORT}")
        server.serve_forever()
    except OSError as e:
        print(f"[Whisper Server] Port {PORT} notice: {e}. Exiting.")
        sys.exit(0)
    except KeyboardInterrupt:
        print("\n[Whisper Server] Shutting down...")
        try:
            server.server_close()
        except Exception:
            pass

if __name__ == "__main__":
    run()
