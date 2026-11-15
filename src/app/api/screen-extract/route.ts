import { NextRequest, NextResponse } from 'next/server';
import {
  extractTextWithLocalOcr,
  inspectOllamaModelCapabilities
} from '@/lib/screenOcr';
import { extractScreenQuestions } from '@/lib/screenQuestionExtractor';

interface ScreenExtractRequestBody {
  imageBase64?: string;
  width?: number;
  height?: number;
  ollamaUrl?: string;
  model?: string;
  defaultLanguage?: string;
  rawTextOverride?: string;
  singleCaptureOnly?: boolean;
  forceOcr?: boolean;
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  try {
    const body = (await req.json()) as ScreenExtractRequestBody;
    const ollamaUrl = body.ollamaUrl || 'http://localhost:11434';
    const model = body.model || 'qwen2.5:3b';

    const modelCapabilities = await inspectOllamaModelCapabilities(ollamaUrl, model);

    if (typeof body.rawTextOverride === 'string' && body.rawTextOverride.trim().length > 0) {
      const extraction = extractScreenQuestions({
        rawText: body.rawTextOverride,
        defaultLanguage: body.defaultLanguage
      });
      return NextResponse.json({
        success: true,
        extractionTimeMs: Date.now() - startedAt,
        ocrEngine: 'manual_text',
        modelCapabilities,
        extraction
      });
    }

    if (!body.imageBase64 || typeof body.imageBase64 !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Missing screen image buffer.' },
        { status: 400 }
      );
    }

    // If configured Ollama model supports direct image input and local OCR wasn't explicitly forced,
    // acknowledge multimodal image readiness cleanly without unnecessary OCR overhead.
    if (modelCapabilities.supportsVision && body.singleCaptureOnly && !body.forceOcr) {
      body.imageBase64 = undefined;
      return NextResponse.json({
        success: true,
        extractionTimeMs: Date.now() - startedAt,
        ocrEngine: 'ollama_vision',
        rawText: '',
        lines: [],
        modelCapabilities
      });
    }

    const ocrResult = await extractTextWithLocalOcr(body.imageBase64);
    body.imageBase64 = undefined;

    if (!ocrResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: ocrResult.error || 'Failed to extract readable text from captured region.',
          ocrEngine: ocrResult.engine,
          extractionTimeMs: Date.now() - startedAt,
          modelCapabilities
        },
        { status: 500 }
      );
    }

    if (body.singleCaptureOnly) {
      return NextResponse.json({
        success: true,
        extractionTimeMs: Date.now() - startedAt,
        ocrEngine: ocrResult.engine,
        rawText: ocrResult.text,
        lines: ocrResult.lines,
        ocrWidth: ocrResult.ocrWidth,
        ocrHeight: ocrResult.ocrHeight,
        modelCapabilities
      });
    }

    const extraction = extractScreenQuestions({
      rawText: ocrResult.text,
      lines: ocrResult.lines,
      screenWidth: ocrResult.ocrWidth ?? body.width,
      screenHeight: ocrResult.ocrHeight ?? body.height,
      defaultLanguage: body.defaultLanguage
    });

    return NextResponse.json({
      success: true,
      extractionTimeMs: Date.now() - startedAt,
      ocrEngine: ocrResult.engine,
      rawText: ocrResult.text,
      lines: ocrResult.lines,
      modelCapabilities,
      extraction
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Screen extraction error';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
