import sys
import os
import json
import time
import io
import urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

PORT = 5001
HOST = "127.0.0.1"

# Dynamically locate and register CUDA DLLs if present (e.g. Ollama or CUDA toolkit)
cuda_dirs = [
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\lib\ollama\cuda_v12"),
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\lib\ollama\cuda_v13"),
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.0\bin",
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.1\bin",
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.2\bin",
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.3\bin",
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.4\bin",
]
for cd in cuda_dirs:
    if os.path.isdir(cd):
        try:
            os.add_dll_directory(cd)
            os.environ["PATH"] = cd + ";" + os.environ.get("PATH", "")
        except Exception:
            pass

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

from faster_whisper import WhisperModel

def load_accelerated_model():
    # 1. Try NVIDIA GPU (CUDA float16) for sub-500ms lightning-fast inference
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() > 0:
            print("[Whisper Server] Detecting NVIDIA GPU... Initializing Faster-Whisper base.en on CUDA (float16)...")
            t0 = time.time()
            m = WhisperModel("base.en", device="cuda", compute_type="float16")
            print(f"[Whisper Server] Loaded on NVIDIA GPU in {time.time() - t0:.2f}s. Warming up CUDA context...")
            # Warm up CUDA kernels with empty/dummy audio buffer
            try:
                import numpy as np
                dummy_audio = np.zeros(16000, dtype=np.float32)
                _ = list(m.transcribe(dummy_audio, beam_size=1, language="en"))
            except Exception:
                pass
            print(f"[Whisper Server] GPU warmup complete. Real-time inference ready.")
            return m, "cuda"
    except Exception as e:
        print(f"[Whisper Server] GPU init notice ({e}). Falling back to multi-threaded CPU.")

    # 2. Multi-threaded CPU fallback
    cpu_threads = min(8, max(4, os.cpu_count() or 4))
    print(f"[Whisper Server] Initializing Faster-Whisper base.en on CPU (int8, {cpu_threads} threads)...")
    t0 = time.time()
    m = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=cpu_threads)
    print(f"[Whisper Server] CPU model loaded in {time.time() - t0:.2f}s. Ready.")
    return m, "cpu"

model, active_device = load_accelerated_model()

class WhisperHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Clean server logging
        sys.stdout.write(f"[Whisper Server] {args[0]} - {args[1]} {args[2]}\n")

    def do_GET(self):
        if self.path in ("/health", "/status"):
            body = json.dumps({"status": "ok", "model": "base.en", "device": active_device}).encode("utf-8")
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
                # Transcribe from memory buffer with optimized real-time parameters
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
                    "inferenceSec": round(elapsed, 3),
                    "device": active_device
                }
                print(f"[Whisper Server] [{active_device}] Transcribed {info.duration:.2f}s in {elapsed:.3f}s: '{text}'")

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
        print(f"[Whisper Server] Listening on http://{HOST}:{PORT} (Active accelerator: {active_device})")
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
