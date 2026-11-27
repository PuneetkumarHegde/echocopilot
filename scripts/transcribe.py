import sys
import os

if len(sys.argv) < 2:
    sys.exit(0)

wav_path = sys.argv[1]
if not os.path.exists(wav_path):
    sys.exit(0)

# Register CUDA DLLs if present
cuda_dirs = [
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\lib\ollama\cuda_v12"),
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\lib\ollama\cuda_v13"),
]
for cd in cuda_dirs:
    if os.path.isdir(cd):
        try:
            os.add_dll_directory(cd)
            os.environ["PATH"] = cd + ";" + os.environ.get("PATH", "")
        except Exception:
            pass

try:
    from faster_whisper import WhisperModel
    import ctranslate2

    device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
    compute_type = "float16" if device == "cuda" else "int8"
    cpu_threads = 4 if device == "cuda" else min(8, max(4, os.cpu_count() or 4))

    model = WhisperModel("base.en", device=device, compute_type=compute_type, cpu_threads=cpu_threads)
    segments, info = model.transcribe(
        wav_path,
        beam_size=1,
        language="en",
        condition_on_previous_text=False,
        vad_filter=True,
        initial_prompt="Interview, coding, algorithms, system design, data structures, Linux, networks, GPU, ML, method overloading, method overriding, polymorphism."
    )
    text = " ".join([s.text for s in segments]).strip()
    print(text)
except Exception as e:
    sys.stderr.write(str(e) + "\n")
    sys.exit(1)
