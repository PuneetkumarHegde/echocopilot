/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import {
  buildScreenAnswerPrompts,
  parseScreenResponseIntoAnswer
} from '@/lib/screenPromptBuilder';
import { inspectOllamaModelCapabilities } from '@/lib/screenOcr';
import { ScreenFollowUpTurn, ScreenLatencyMetrics, ScreenQuestionType } from '@/lib/types';

interface ScreenAnswerRequestBody {
  taskId: string;
  taskVersion: number;
  questionText: string;
  shortTitle?: string;
  questionType?: ScreenQuestionType;
  programmingLanguage?: string;
  followUpPrompt?: string;
  followUpHistory?: ScreenFollowUpTurn[];
  previousAnswerSummary?: string;
  isClipped?: boolean;
  clippingReason?: string;
  hasVisualDependency?: boolean;
  visualDependencyReason?: string;
  conflicts?: string[];
  starterCodePresent?: boolean;
  captureCount?: number;
  images?: string[];
  provider?: 'ollama' | 'groq' | 'openai' | 'builtin';
  model?: string;
  ollamaUrl?: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  captureTimeMs?: number;
  extractionTimeMs?: number;
}

function buildLocalScreenFallbackResponse(body: ScreenAnswerRequestBody): string {
  const q = (body.questionText || '').trim();
  const title = body.shortTitle || 'Screen Question';
  if (body.conflicts && body.conflicts.length > 0) {
    return `Conflicting details detected across captures for **${title}**:\n- ${body.conflicts.join('\n- ')}\nPlease remove or replace the conflicting capture before generating.`;
  }
  if (body.isClipped) {
    return `The captured text for **${title}** appears incomplete or clipped (${body.clippingReason || 'missing lines/options'}). Use **Add Capture** or **Inspect/Edit** to supply the missing details.`;
  }
  if (body.hasVisualDependency) {
    return `This question references visual diagram/table information (${body.visualDependencyReason || 'visual context missing from OCR'}). Verify all necessary values or add another capture.`;
  }
  return `Configured AI provider (${body.provider || 'ollama'}) could not be reached for **${title}**. Verify that Ollama is running locally or inspect the extracted text:\n\n${q.slice(0, 260)}`;
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  try {
    const body = (await req.json()) as ScreenAnswerRequestBody;
    const taskId = body.taskId || `scr_${Date.now()}`;
    const taskVersion = Number(body.taskVersion) || 1;
    const questionText = (body.questionText || '').trim();
    const shortTitle = body.shortTitle || 'Screen Question';
    const questionType: ScreenQuestionType = body.questionType || 'technical_interview';

    const rawImages = Array.isArray(body.images)
      ? body.images
          .filter((img): img is string => typeof img === 'string' && img.trim().length > 0)
          .map((img) => img.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim())
      : [];
    // Clear input array reference quickly
    body.images = undefined;

    if (!questionText && rawImages.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Missing screen question text or captured region images.' },
        { status: 400 }
      );
    }

    const provider = body.provider || 'ollama';
    const model = body.model || 'qwen2.5:3b';
    const ollamaUrl = (body.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
    const temperature = typeof body.temperature === 'number' ? body.temperature : 0.2;
    const baseMaxTokens = typeof body.maxTokens === 'number' && body.maxTokens > 0 ? body.maxTokens : 280;
    const numPredict = questionType === 'coding' ? Math.max(baseMaxTokens, 750) : Math.max(baseMaxTokens, 450);

    let supportsVision = false;
    if (provider === 'ollama' && rawImages.length > 0) {
      const cap = await inspectOllamaModelCapabilities(ollamaUrl, model);
      supportsVision = cap.supportsVision;
    }

    const effectiveQuestionText =
      questionText ||
      (rawImages.length > 0
        ? `Solve the single problem shown across these ${rawImages.length} ordered screen capture image(s) (Capture 1 to Capture ${rawImages.length}). Preserve exact identifiers, constraints, options, and starter code.`
        : '');

    const { systemPrompt, userPrompt } = buildScreenAnswerPrompts({
      questionText: effectiveQuestionText,
      questionType,
      programmingLanguage: body.programmingLanguage,
      followUpPrompt: body.followUpPrompt,
      followUpHistory: body.followUpHistory,
      previousAnswerSummary: body.previousAnswerSummary,
      isClipped: body.isClipped,
      clippingReason: body.clippingReason,
      hasVisualDependency: body.hasVisualDependency,
      visualDependencyReason: body.visualDependencyReason,
      conflicts: body.conflicts,
      starterCodePresent: body.starterCodePresent,
      captureCount: body.captureCount || rawImages.length || 1
    });

    const displayQuestion = body.followUpPrompt?.trim()
      ? `[${shortTitle}] ${body.followUpPrompt.trim()}`
      : effectiveQuestionText;

    const encoder = new TextEncoder();
    const sendSse = (
      controller: ReadableStreamDefaultController,
      event: string,
      payload: Record<string, any>
    ) => {
      controller.enqueue(
        encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
      );
    };

    const stream = new ReadableStream({
      async start(controller) {
        let firstTokenMs: number | undefined;
        let accumulated = '';
        let doneReason: string | undefined;
        let upstreamAbort: AbortController | null = null;

        const onReqAbort = () => {
          try { upstreamAbort?.abort(); } catch {}
        };
        req.signal?.addEventListener('abort', onReqAbort, { once: true });

        try {
          if (provider === 'ollama') {
            upstreamAbort = new AbortController();
            const timer = setTimeout(() => upstreamAbort?.abort(), 60000);

            const userMessage: Record<string, any> = {
              role: 'user',
              content: userPrompt
            };
            if (supportsVision && rawImages.length > 0) {
              userMessage.images = rawImages;
            }

            const resp = await fetch(`${ollamaUrl}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                model,
                messages: [
                  { role: 'system', content: systemPrompt },
                  userMessage
                ],
                stream: true,
                options: {
                  temperature,
                  num_predict: numPredict,
                  num_gpu: 99
                }
              }),
              signal: upstreamAbort.signal
            });
            clearTimeout(timer);

            // Release image copies right after request dispatch
            rawImages.length = 0;

            if (!resp.ok || !resp.body) {
              throw new Error(`Ollama returned HTTP ${resp.status}`);
            }

            const reader = resp.body.getReader();
            const decoder = new TextDecoder();
            let lineBuf = '';

            while (true) {
              if (req.signal?.aborted) {
                try { await reader.cancel(); } catch {}
                return;
              }
              const { done, value } = await reader.read();
              if (done) break;

              lineBuf += decoder.decode(value, { stream: true });
              const lines = lineBuf.split('\n');
              lineBuf = lines.pop() || '';

              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line) continue;
                try {
                  const chunkJson = JSON.parse(line);
                  const tokenText = chunkJson?.message?.content || '';
                  if (tokenText) {
                    if (firstTokenMs === undefined) {
                      firstTokenMs = Date.now() - startedAt;
                      sendSse(controller, 'first_token', {
                        taskId,
                        taskVersion,
                        timeToFirstTokenMs: firstTokenMs
                      });
                    }
                    accumulated += tokenText;
                    sendSse(controller, 'chunk', {
                      taskId,
                      taskVersion,
                      text: tokenText,
                      accumulated
                    });
                  }
                  if (chunkJson?.done) {
                    doneReason = chunkJson.done_reason;
                  }
                } catch {}
              }
            }
          } else if ((provider === 'groq' || provider === 'openai') && body.apiKey) {
            upstreamAbort = new AbortController();
            const endpoint =
              provider === 'groq'
                ? 'https://api.groq.com/openai/v1/chat/completions'
                : 'https://api.openai.com/v1/chat/completions';
            const remoteModel = provider === 'groq' ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';

            const resp = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${body.apiKey}`
              },
              body: JSON.stringify({
                model: remoteModel,
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt }
                ],
                temperature,
                max_tokens: numPredict,
                stream: false
              }),
              signal: upstreamAbort.signal
            });

            if (!resp.ok) {
              throw new Error(`${provider} returned HTTP ${resp.status}`);
            }
            const json = await resp.json();
            accumulated = String(json?.choices?.[0]?.message?.content || '').trim();
            firstTokenMs = Date.now() - startedAt;
            sendSse(controller, 'first_token', { taskId, taskVersion, timeToFirstTokenMs: firstTokenMs });
            sendSse(controller, 'chunk', { taskId, taskVersion, text: accumulated, accumulated });
          } else {
            accumulated = buildLocalScreenFallbackResponse(body);
            firstTokenMs = Date.now() - startedAt;
            sendSse(controller, 'first_token', { taskId, taskVersion, timeToFirstTokenMs: firstTokenMs });
            sendSse(controller, 'chunk', { taskId, taskVersion, text: accumulated, accumulated });
          }

          if (req.signal?.aborted) return;

          const totalTimeMs = Date.now() - startedAt;
          const metrics: ScreenLatencyMetrics = {
            captureTimeMs: body.captureTimeMs,
            extractionTimeMs: body.extractionTimeMs,
            firstTokenMs,
            totalTimeMs
          };

          const answer = parseScreenResponseIntoAnswer({
            rawResponse: accumulated,
            question: displayQuestion,
            shortTitle,
            questionType,
            programmingLanguage: body.programmingLanguage,
            taskId,
            taskVersion,
            metrics,
            isIncomplete: doneReason === 'length',
            doneReason
          });

          sendSse(controller, 'done', {
            taskId,
            taskVersion,
            answer,
            metrics
          });
        } catch (err: unknown) {
          if (req.signal?.aborted) return;
          const message = err instanceof Error ? err.message : 'Screen answer generation failed';
          const fallbackText = buildLocalScreenFallbackResponse(body);
          const totalTimeMs = Date.now() - startedAt;
          const metrics: ScreenLatencyMetrics = {
            captureTimeMs: body.captureTimeMs,
            extractionTimeMs: body.extractionTimeMs,
            firstTokenMs: firstTokenMs ?? totalTimeMs,
            totalTimeMs
          };
          const answer = parseScreenResponseIntoAnswer({
            rawResponse: `${fallbackText}\n\n_(Error detail: ${message})_`,
            question: displayQuestion,
            shortTitle,
            questionType,
            programmingLanguage: body.programmingLanguage,
            taskId,
            taskVersion,
            metrics,
            isIncomplete: true
          });
          sendSse(controller, 'error', { taskId, taskVersion, error: message, answer, metrics });
        } finally {
          rawImages.length = 0;
          req.signal?.removeEventListener('abort', onReqAbort);
          try { controller.close(); } catch {}
        }
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      }
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Screen answer endpoint error';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
