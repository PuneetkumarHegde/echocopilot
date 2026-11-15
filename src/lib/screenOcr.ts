/* eslint-disable @typescript-eslint/no-explicit-any */
import { spawn } from 'child_process';
import { ScreenOcrLine, ScreenOcrWord } from './types';

export interface OllamaModelCapabilityReport {
  model: string;
  supportsVision: boolean;
  capabilities: string[];
  family?: string;
  parameterSize?: string;
  checkedAt: number;
  reachable: boolean;
}

export interface ScreenOcrResult {
  success: boolean;
  text: string;
  lines: ScreenOcrLine[];
  engine: 'tesseract.js' | 'windows_winrt_ocr' | 'ollama_vision' | 'unavailable';
  extractionTimeMs: number;
  ocrWidth?: number;
  ocrHeight?: number;
  error?: string;
}

const capabilityCache = new Map<string, OllamaModelCapabilityReport>();
const VISION_FAMILIES_OR_NAMES = [
  'llava',
  'vision',
  'vl',
  'minicpm-v',
  'moondream',
  'bakllava',
  'cogvlm',
  'pixtral'
];

/**
 * Inspects an Ollama model via /api/show to verify whether it supports image/vision input.
 * Never assumes every model is multimodal; falls back to text-only when uncertain.
 */
export async function inspectOllamaModelCapabilities(
  ollamaUrl: string,
  model: string
): Promise<OllamaModelCapabilityReport> {
  const cleanUrl = (ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const cleanModel = (model || 'qwen2.5:3b').trim();
  const cacheKey = `${cleanUrl}|${cleanModel}`;

  const cached = capabilityCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 5 * 60 * 1000) {
    return cached;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const resp = await fetch(`${cleanUrl}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanModel }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!resp.ok) {
      const report: OllamaModelCapabilityReport = {
        model: cleanModel,
        supportsVision: false,
        capabilities: [],
        checkedAt: Date.now(),
        reachable: false
      };
      return report;
    }

    const data = await resp.json();
    const caps: string[] = Array.isArray(data?.capabilities)
      ? data.capabilities.map((c: unknown) => String(c).toLowerCase())
      : [];
    const family = data?.details?.family ? String(data.details.family) : undefined;
    const families: string[] = Array.isArray(data?.details?.families)
      ? data.details.families.map((f: unknown) => String(f).toLowerCase())
      : [];

    const hasVisionCap = caps.includes('vision') || caps.includes('image');
    const hasVisionFamily =
      families.some((f) => f.includes('clip') || f.includes('vision') || f.includes('mllama') || f.includes('qwen2vl')) ||
      VISION_FAMILIES_OR_NAMES.some((hint) => cleanModel.toLowerCase().includes(hint));

    const report: OllamaModelCapabilityReport = {
      model: cleanModel,
      supportsVision: Boolean(hasVisionCap || hasVisionFamily),
      capabilities: caps,
      family,
      parameterSize: data?.details?.parameter_size,
      checkedAt: Date.now(),
      reachable: true
    };
    capabilityCache.set(cacheKey, report);
    return report;
  } catch {
    return {
      model: cleanModel,
      supportsVision: false,
      capabilities: [],
      checkedAt: Date.now(),
      reachable: false
    };
  }
}

// Persistent warm Tesseract worker in server memory (runs in Node worker thread, off UI thread)
let cachedTesseractWorker: any = null;
let tesseractInitPromise: Promise<any> | null = null;
let ocrJobQueue: Promise<unknown> = Promise.resolve();

async function getOrCreateTesseractWorker(): Promise<any | null> {
  if (cachedTesseractWorker) return cachedTesseractWorker;
  if (tesseractInitPromise) return tesseractInitPromise;

  tesseractInitPromise = (async () => {
    try {
      const tesseractMod: any = await import('tesseract.js');
      const createWorker = tesseractMod.createWorker || tesseractMod.default?.createWorker;
      if (typeof createWorker !== 'function') {
        return null;
      }

      let workerOpts: Record<string, any> = { cacheMethod: 'none' };
      try {
        // Optional local traineddata bundle so OCR works 100% offline with no runtime downloads
        const engDataMod: any = await import('@tesseract.js-data/eng');
        const engMeta = engDataMod.default || engDataMod;
        if (engMeta && engMeta.langPath) {
          workerOpts = {
            langPath: engMeta.langPath,
            gzip: Boolean(engMeta.gzip),
            cacheMethod: 'none'
          };
        }
      } catch {
        // Proceed with default tesseract.js options if @tesseract.js-data/eng isn't present
      }

      const worker = await createWorker('eng', 1, workerOpts);
      if (typeof worker.setParameters === 'function') {
        await worker.setParameters({
          preserve_interword_spaces: '1'
        });
      }
      cachedTesseractWorker = worker;
      return worker;
    } catch (err) {
      console.warn('[screenOcr] Tesseract.js unavailable, checking fallback:', err instanceof Error ? err.message : err);
      tesseractInitPromise = null;
      return null;
    }
  })();

  return tesseractInitPromise;
}

/**
 * Fallback local OCR on Windows 10/11 using built-in WinRT OcrEngine strictly in memory
 * via MemoryStream + stdin pipe (zero files written to disk).
 */
async function runWindowsWinRtOcrFallback(imageBase64: string, startedAt: number): Promise<ScreenOcrResult> {
  if (process.platform !== 'win32') {
    return {
      success: false,
      text: '',
      lines: [],
      engine: 'unavailable',
      extractionTimeMs: Date.now() - startedAt,
      error: 'Local OCR dependency (tesseract.js) is missing and WinRT OCR is only available on Windows.'
    };
  }

  return new Promise((resolve) => {
    const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
$b64 = [Console]::In.ReadToEnd().Trim()
if ([string]::IsNullOrWhiteSpace($b64)) { Write-Output '{"error":"empty"}'; exit 0 }
$bytes = [Convert]::FromBase64String($b64)
$ms = New-Object System.IO.MemoryStream(, $bytes)
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
$ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
$sbmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { Write-Output '{"error":"No Windows OCR language pack available"}'; exit 0 }
$res = Await ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
$linesOut = @()
foreach ($ln in $res.Lines) {
  $x0 = [int]999999; $y0 = [int]999999; $x1 = [int]0; $y1 = [int]0
  foreach ($w in $ln.Words) {
    $r = $w.BoundingRect
    if ([int]$r.X -lt $x0) { $x0 = [int]$r.X }
    if ([int]$r.Y -lt $y0) { $y0 = [int]$r.Y }
    if ([int]($r.X + $r.Width) -gt $x1) { $x1 = [int]($r.X + $r.Width) }
    if ([int]($r.Y + $r.Height) -gt $y1) { $y1 = [int]($r.Y + $r.Height) }
  }
  $linesOut += @{ text = $ln.Text; bbox = @{ x0 = $x0; y0 = $y0; x1 = $x1; y1 = $y1 }; confidence = 80 }
}
@{ text = $res.Text; lines = $linesOut } | ConvertTo-Json -Compress -Depth 4
`;

    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({
        success: false,
        text: '',
        lines: [],
        engine: 'windows_winrt_ocr',
        extractionTimeMs: Date.now() - startedAt,
        error: 'Windows OCR fallback timed out.'
      });
    }, 10000);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      clearTimeout(timeout);
      resolve({
        success: false,
        text: '',
        lines: [],
        engine: 'unavailable',
        extractionTimeMs: Date.now() - startedAt,
        error: err.message
      });
    });
    child.on('close', () => {
      clearTimeout(timeout);
      try {
        const parsed = JSON.parse(stdout.trim());
        if (parsed.error) {
          resolve({
            success: false,
            text: '',
            lines: [],
            engine: 'windows_winrt_ocr',
            extractionTimeMs: Date.now() - startedAt,
            error: parsed.error
          });
          return;
        }
        const lines: ScreenOcrLine[] = Array.isArray(parsed.lines) ? parsed.lines : [];
        resolve({
          success: true,
          text: parsed.text || lines.map((l) => l.text).join('\n'),
          lines,
          engine: 'windows_winrt_ocr',
          extractionTimeMs: Date.now() - startedAt
        });
      } catch {
        resolve({
          success: false,
          text: '',
          lines: [],
          engine: 'windows_winrt_ocr',
          extractionTimeMs: Date.now() - startedAt,
          error: stderr.trim() || 'Failed to parse Windows OCR output.'
        });
      }
    });

    child.stdin.write(imageBase64);
    child.stdin.end();
  });
}

function readPngDimensions(buf: Buffer): { width: number; height: number } | null {
  // PNG signature + IHDR width/height at offsets 16..23
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return null;
}

async function maybeUpscaleSmallImageInMemory(imgBuffer: Buffer): Promise<{
  buffer: Buffer;
  width?: number;
  height?: number;
}> {
  const pngDims = readPngDimensions(imgBuffer);
  if (pngDims && pngDims.width >= 1600) {
    return { buffer: imgBuffer, width: pngDims.width, height: pngDims.height };
  }
  if (process.platform !== 'win32') {
    return { buffer: imgBuffer, width: pngDims?.width, height: pngDims?.height };
  }

  return new Promise((resolve) => {
    const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
$msIn = New-Object System.IO.MemoryStream(, $bytes)
$src = [System.Drawing.Image]::FromStream($msIn)
$w = $src.Width; $h = $src.Height
if ($w -lt 1600 -and $h -lt 1000) {
  $nw = $w * 2; $nh = $h * 2
  $dst = New-Object System.Drawing.Bitmap $nw, $nh
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.DrawImage($src, 0, 0, $nw, $nh)
  $g.Dispose(); $src.Dispose(); $msIn.Dispose()
  $msOut = New-Object System.IO.MemoryStream
  $dst.Save($msOut, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()
  Write-Output ("$nw|$nh|" + [Convert]::ToBase64String($msOut.ToArray()))
} else {
  $src.Dispose(); $msIn.Dispose()
  Write-Output ("$w|$h|KEEP")
}
`;
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ buffer: imgBuffer, width: pngDims?.width, height: pngDims?.height });
    }, 3500);

    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ buffer: imgBuffer, width: pngDims?.width, height: pngDims?.height });
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const trimmed = out.trim();
        const parts = trimmed.split('|');
        if (parts.length >= 3) {
          const w = parseInt(parts[0], 10);
          const h = parseInt(parts[1], 10);
          if (parts[2] === 'KEEP') {
            resolve({ buffer: imgBuffer, width: w, height: h });
            return;
          }
          resolve({ buffer: Buffer.from(parts.slice(2).join('|'), 'base64'), width: w, height: h });
          return;
        }
      } catch {}
      resolve({ buffer: imgBuffer, width: pngDims?.width, height: pngDims?.height });
    });

    child.stdin.write(imgBuffer.toString('base64'));
    child.stdin.end();
  });
}

/**
 * Extracts text & bounding boxes from an in-memory PNG base64 string using local OCR.
 * Queue-serialized to avoid thrashing worker threads and never writes images to disk.
 */
export async function extractTextWithLocalOcr(imageBase64: string): Promise<ScreenOcrResult> {
  const cleanB64 = (imageBase64 || '').replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();
  if (!cleanB64) {
    return {
      success: false,
      text: '',
      lines: [],
      engine: 'unavailable',
      extractionTimeMs: 0,
      error: 'No image buffer provided for OCR.'
    };
  }

  const runTask = async (): Promise<ScreenOcrResult> => {
    const startedAt = Date.now();
    const rawBuffer = Buffer.from(cleanB64, 'base64');
    const prepared = await maybeUpscaleSmallImageInMemory(rawBuffer);
    const imgBuffer = prepared.buffer;

    const worker = await getOrCreateTesseractWorker();
    if (worker) {
      try {
        const result = await worker.recognize(imgBuffer, {}, { text: true, blocks: true });
        const rawText = String(result?.data?.text || '').trim();
        const lines: ScreenOcrLine[] = [];

        const blocks = Array.isArray(result?.data?.blocks) ? result.data.blocks : [];
        for (const block of blocks) {
          const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
          for (const para of paragraphs) {
            const paraLines = Array.isArray(para?.lines) ? para.lines : [];
            for (const ln of paraLines) {
              const lnText = String(ln?.text || '').replace(/\r?\n$/, '');
              if (!lnText.trim()) continue;
              const words: ScreenOcrWord[] = Array.isArray(ln?.words)
                ? ln.words.map((w: any) => ({
                    text: String(w.text || ''),
                    bbox: w.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 },
                    confidence: typeof w.confidence === 'number' ? w.confidence : undefined
                  }))
                : [];
              lines.push({
                text: lnText,
                bbox: ln.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 },
                confidence: typeof ln.confidence === 'number' ? ln.confidence : undefined,
                words
              });
            }
          }
        }

        return {
          success: true,
          text: rawText,
          lines,
          engine: 'tesseract.js',
          extractionTimeMs: Date.now() - startedAt,
          ocrWidth: prepared.width,
          ocrHeight: prepared.height
        };
      } catch (err) {
        console.warn('[screenOcr] Tesseract recognition failed, falling back:', err);
      }
    }

    return runWindowsWinRtOcrFallback(cleanB64, startedAt);
  };

  const nextJob = ocrJobQueue.then(runTask, runTask);
  ocrJobQueue = nextJob.catch(() => {});
  return nextJob;
}

/**
 * Evaluates direct multimodal image extraction ONLY when the configured Ollama model
 * is explicitly verified to support vision capabilities.
 */
export async function extractTextWithVisionOllama(
  ollamaUrl: string,
  model: string,
  imageBase64: string
): Promise<ScreenOcrResult> {
  const startedAt = Date.now();
  const cleanUrl = (ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const cleanB64 = (imageBase64 || '').replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const resp = await fetch(`${cleanUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt:
          'Transcribe verbatim any interview, coding, aptitude, or multiple-choice question visible on the main area of this screen. Ignore browser tabs, ads, sidebars, and EchoCopilot overlay panels. Preserve exact numbers, operators, indentation, constraints, examples, and MCQ option labels (A, B, C, D). Return ONLY the extracted question text.',
        images: [cleanB64],
        stream: false,
        options: { temperature: 0.0, num_predict: 900 }
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`Ollama vision returned HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const text = String(data?.response || '').trim();
    return {
      success: text.length > 0,
      text,
      lines: [],
      engine: 'ollama_vision',
      extractionTimeMs: Date.now() - startedAt
    };
  } catch (err: any) {
    return {
      success: false,
      text: '',
      lines: [],
      engine: 'ollama_vision',
      extractionTimeMs: Date.now() - startedAt,
      error: err?.message || 'Vision extraction failed'
    };
  }
}


export async function terminateScreenOcrWorker(): Promise<void> {
  if (cachedTesseractWorker) {
    try {
      await cachedTesseractWorker.terminate();
    } catch {}
    cachedTesseractWorker = null;
    tesseractInitPromise = null;
  }
}
