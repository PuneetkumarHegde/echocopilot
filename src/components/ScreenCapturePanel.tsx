'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  ExtractedScreenQuestion,
  ScreenCaptureDisplay,
  ScreenCaptureItem,
  ScreenTaskState
} from '@/lib/types';
import {
  MonitorCheck,
  Plus,
  Sparkles,
  Trash2,
  RefreshCw,
  ArrowLeft,
  ArrowRight,
  Eye,
  FileEdit,
  X,
  AlertTriangle,
  Crop
} from 'lucide-react';

export interface BrowserCropFrame {
  dataUrl: string;
  width: number;
  height: number;
  replaceIndex?: number;
}

export interface ScreenCapturePanelProps {
  screenTask: ScreenTaskState;
  compact?: boolean;
  screenDisplays?: ScreenCaptureDisplay[];
  selectedDisplayId?: string;
  onSelectDisplay?: (displayId: string) => void;
  onCaptureArea: (replaceIndex?: number) => void;
  onRemoveCapture: (captureId: string) => void;
  onReorderCapture: (captureId: string, direction: 'left' | 'right') => void;
  onClearCaptures: () => void;
  onGenerateAnswer: (customInstruction?: string) => void;
  onCancelGeneration: () => void;
  onSelectScreenQuestion: (candidate: ExtractedScreenQuestion) => void;
  onAnswerAllScreenQuestions: () => void;
  onUpdateCombinedText: (editedText: string) => void;
  onScreenFollowUp: (followUpPrompt: string) => void;
  onOpenQueuedAnswer: () => void;
  onClosePanel?: () => void;
}

function getStatusLabel(task: ScreenTaskState): string {
  switch (task.status) {
    case 'selecting_area':
    case 'capturing':
      return 'Selecting area…';
    case 'capture_added':
      return 'Capture added';
    case 'extracting':
      return 'Extracting…';
    case 'ready_to_generate':
      return 'Ready to generate';
    case 'selecting':
      return 'Select question';
    case 'generating':
      return 'Generating…';
    case 'queued':
      return 'Queued (audio live)';
    case 'ready':
      return 'Answer ready';
    case 'cancelled':
      return 'Cancelled';
    case 'error':
      return 'Needs attention';
    default:
      return task.captures.length > 0 ? 'Ready to generate' : 'Ready';
  }
}

export const ScreenCapturePanel: React.FC<ScreenCapturePanelProps> = ({
  screenTask,
  compact = true,
  screenDisplays = [],
  selectedDisplayId,
  onSelectDisplay,
  onCaptureArea,
  onRemoveCapture,
  onReorderCapture,
  onClearCaptures,
  onGenerateAnswer,
  onCancelGeneration,
  onSelectScreenQuestion,
  onAnswerAllScreenQuestions,
  onUpdateCombinedText,
  onScreenFollowUp,
  onOpenQueuedAnswer,
  onClosePanel
}) => {
  const [previewCaptureId, setPreviewCaptureId] = useState<string | null>(null);
  const [isInspectOpen, setIsInspectOpen] = useState<boolean>(false);
  const [editDraft, setEditDraft] = useState<string>('');
  const [instructionDraft, setInstructionDraft] = useState<string>('');
  const [followUpDraft, setFollowUpDraft] = useState<string>('');

  const captures = screenTask.captures || [];
  const captureCount = captures.length;
  const isSelecting = screenTask.status === 'selecting_area' || screenTask.status === 'capturing';
  const isGenerating = screenTask.status === 'generating';
  const isAnyExtracting = captures.some((c) => c.ocrStatus === 'extracting');

  const previewItem: ScreenCaptureItem | null =
    previewCaptureId ? captures.find((c) => c.id === previewCaptureId) || null : null;

  const canGenerate = captureCount > 0 && !isGenerating && !isSelecting;

  const handleToggleInspect = () => {
    const next = !isInspectOpen;
    if (next) {
      const combinedFromCaptures =
        screenTask.selectedQuestion ||
        screenTask.rawExtractedText ||
        captures
          .map((c, idx) =>
            c.extractedText.trim()
              ? `[Capture ${idx + 1}]\n${c.extractedText.trim()}`
              : ''
          )
          .filter(Boolean)
          .join('\n\n');
      setEditDraft(combinedFromCaptures);
    }
    setIsInspectOpen(next);
  };

  return (
    <div
      className={`${
        compact
          ? 'px-3 py-2 border-b border-indigo-500/30 bg-indigo-950/40 text-[11px] shrink-0'
          : 'p-3 rounded-xl bg-indigo-950/35 border border-indigo-500/35 text-xs'
      } space-y-2`}
    >
      {/* Top Status & Primary Actions Bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 font-bold text-[10px] uppercase">
            <MonitorCheck className="w-3 h-3 text-indigo-300" />
            <span>Screen</span>
          </span>

          <span className="font-semibold text-zinc-100 truncate max-w-[200px]" title={screenTask.shortTitle}>
            {screenTask.shortTitle || (captureCount > 0 ? `${captureCount} Capture${captureCount > 1 ? 's' : ''}` : 'Read Screen')}
          </span>

          <span className="text-[10px] font-mono text-indigo-200 px-1.5 py-0.5 rounded bg-black/35 border border-white/10">
            {isAnyExtracting && !isGenerating ? 'Extracting…' : getStatusLabel(screenTask)}
          </span>

          {captureCount > 0 && (
            <span className="text-[10px] font-mono text-cyan-300 px-1.5 py-0.5 rounded bg-cyan-950/40 border border-cyan-500/30">
              {captureCount} capture{captureCount === 1 ? '' : 's'}
            </span>
          )}

          {screenTask.metrics && (screenTask.metrics.firstTokenMs !== undefined || screenTask.metrics.totalTimeMs !== undefined) && (
            <span className="text-[9px] font-mono text-zinc-400 hidden sm:inline">
              {screenTask.metrics.firstTokenMs !== undefined ? `TTFT ${screenTask.metrics.firstTokenMs}ms` : ''}
              {screenTask.metrics.totalTimeMs !== undefined ? ` • Total ${screenTask.metrics.totalTimeMs}ms` : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {screenDisplays.length > 1 && onSelectDisplay && (
            <select
              value={selectedDisplayId || ''}
              onChange={(e) => onSelectDisplay(e.target.value)}
              disabled={isSelecting || isGenerating}
              className="bg-zinc-900/90 border border-white/15 rounded px-1.5 py-0.5 text-[10px] text-zinc-200 focus:outline-none"
              title="Select display for region capture"
            >
              {screenDisplays.map((d) => (
                <option key={d.id} value={d.id} className="bg-zinc-900">
                  {d.label}
                </option>
              ))}
            </select>
          )}

          {/* Capture Area / Add Capture Button */}
          <button
            type="button"
            onClick={() => onCaptureArea()}
            disabled={isSelecting || isGenerating}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-100 font-semibold text-[10px] disabled:opacity-45 cursor-pointer"
            title="Select a screen region to add to this task (never auto-generates)"
          >
            {captureCount > 0 ? <Plus className="w-3 h-3" /> : <Crop className="w-3 h-3" />}
            <span>{captureCount > 0 ? 'Add Capture' : 'Capture Area'}</span>
          </button>

          {/* Explicit Generate Answer Button (Disabled until >= 1 capture exists) */}
          <button
            type="button"
            onClick={() => onGenerateAnswer(instructionDraft.trim() || undefined)}
            disabled={!canGenerate}
            className={`flex items-center gap-1 px-2.5 py-0.5 rounded font-bold text-[10px] cursor-pointer disabled:opacity-40 transition-colors ${
              canGenerate
                ? 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 border border-emerald-400 shadow-sm'
                : 'bg-emerald-500/20 border border-emerald-500/30 text-emerald-200'
            }`}
            title={
              captureCount === 0
                ? 'Capture at least one screen region first'
                : `Combine ${captureCount} capture(s) in order and generate answer`
            }
          >
            <Sparkles className="w-3 h-3" />
            <span>
              {isGenerating
                ? 'Generating…'
                : screenTask.answer
                  ? captureCount > 1
                    ? `Regenerate Answer (${captureCount} Combined)`
                    : 'Regenerate Answer'
                  : captureCount > 1
                    ? `Generate Answer (${captureCount} Combined)`
                    : 'Generate Answer'}
            </span>
          </button>

          {captureCount > 0 && (
            <button
              type="button"
              onClick={handleToggleInspect}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-900/70 border border-white/15 text-zinc-200 hover:text-white text-[10px] cursor-pointer"
              title="Preview or edit combined text before generating"
            >
              <FileEdit className="w-2.5 h-2.5" />
              <span>{isInspectOpen ? 'Hide Text' : 'Inspect/Edit'}</span>
            </button>
          )}

          {screenTask.queuedAnswer && (
            <button
              type="button"
              onClick={onOpenQueuedAnswer}
              className="px-2 py-0.5 rounded bg-emerald-500/30 border border-emerald-400 text-emerald-100 font-bold text-[10px] cursor-pointer"
            >
              Screen answer ready — Open
            </button>
          )}

          {isGenerating ? (
            <button
              type="button"
              onClick={onCancelGeneration}
              className="px-2 py-0.5 rounded bg-rose-500/25 border border-rose-500/50 text-rose-200 hover:bg-rose-500/35 text-[10px] font-semibold cursor-pointer"
            >
              Cancel
            </button>
          ) : (
            <>
              {captureCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewCaptureId(null);
                    setIsInspectOpen(false);
                    setInstructionDraft('');
                    onClearCaptures();
                  }}
                  className="px-1.5 py-0.5 rounded bg-zinc-900/60 border border-white/10 text-zinc-300 hover:text-rose-200 text-[10px] cursor-pointer"
                  title="Clear all captures and free temporary images"
                >
                  Clear
                </button>
              )}
              {onClosePanel && (
                <button
                  type="button"
                  onClick={onClosePanel}
                  className="p-0.5 rounded text-zinc-400 hover:text-white cursor-pointer"
                  title="Collapse Read Screen panel (keeps captures)"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Empty Hint Before First Capture */}
      {captureCount === 0 && !isSelecting && !screenTask.error && (
        <div className="text-[10px] text-zinc-300 bg-zinc-950/50 border border-white/10 rounded px-2.5 py-1.5 flex items-center justify-between gap-2">
          <span>
            Click <strong>Capture Area</strong> to select the question region. If the question doesn&apos;t fit in one capture, scroll and click <strong>Add Capture</strong> — then click <strong>Generate Answer</strong> to solve using all captures combined.
          </span>
        </div>
      )}

      {/* Prompt / Language Specification Bar */}
      {captureCount > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap bg-zinc-950/70 border border-indigo-500/30 rounded-md px-2.5 py-1.5 shadow-inner">
          <span className="text-[10px] font-semibold text-indigo-300 shrink-0 flex items-center gap-1">
            Prompt / Lang:
          </span>
          <input
            type="text"
            value={instructionDraft}
            onChange={(e) => setInstructionDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && canGenerate) {
                e.preventDefault();
                onGenerateAnswer(instructionDraft.trim() || undefined);
              }
            }}
            disabled={isGenerating}
            placeholder='e.g. "Solve this question using Java", "Solve in Python", "Optimal C++ code"...'
            className="flex-1 min-w-[200px] bg-zinc-900/60 border border-white/10 rounded px-2 py-0.5 text-[10.5px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-400 disabled:opacity-50"
          />
          <div className="flex items-center gap-1 shrink-0">
            {(['Java', 'Python', 'C++', 'JavaScript', 'SQL'] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                disabled={isGenerating}
                onClick={() => {
                  const prefix = instructionDraft.trim();
                  if (!prefix) {
                    setInstructionDraft(`Solve this question using ${lang}`);
                  } else if (!new RegExp(`\\b${lang}\\b`, 'i').test(prefix)) {
                    setInstructionDraft(`${prefix} in ${lang}`);
                  }
                }}
                className={`px-1.5 py-0.5 rounded border text-[9px] cursor-pointer disabled:opacity-45 transition-colors ${
                  instructionDraft.toLowerCase().includes(lang.toLowerCase())
                    ? 'bg-indigo-500/40 border-indigo-400 text-indigo-100 font-bold'
                    : 'bg-zinc-800/80 hover:bg-indigo-500/30 border-white/10 text-zinc-300 hover:text-indigo-200'
                }`}
                title={`Set instruction to solve using ${lang}`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Numbered Capture Collection Strip (Capture 1 -> Capture 2 -> Capture 3) */}
      {captureCount > 0 && (
        <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
          {captures.map((cap, idx) => {
            const isPreviewing = previewCaptureId === cap.id;
            return (
              <div
                key={cap.id}
                className={`flex flex-col gap-1 p-1.5 rounded-lg border shrink-0 w-36 bg-zinc-950/75 transition-colors ${
                  isPreviewing ? 'border-cyan-400/70' : 'border-white/15'
                }`}
              >
                <div className="flex items-center justify-between text-[9px] font-mono">
                  <span className="font-bold text-indigo-300">Capture {idx + 1}</span>
                  <span
                    className={
                      cap.ocrStatus === 'ready'
                        ? 'text-emerald-400'
                        : cap.ocrStatus === 'extracting'
                          ? 'text-amber-300 animate-pulse'
                          : cap.ocrStatus === 'error'
                            ? 'text-rose-400'
                            : 'text-zinc-400'
                    }
                  >
                    {cap.ocrEngine === 'ollama_vision'
                      ? 'Vision'
                      : cap.ocrStatus === 'ready'
                        ? 'OCR ✓'
                        : cap.ocrStatus === 'extracting'
                          ? 'OCR…'
                          : cap.ocrStatus === 'error'
                            ? 'OCR !'
                            : 'Queued'}
                  </span>
                </div>

                {/* Clickable Thumbnail */}
                <button
                  type="button"
                  onClick={() => setPreviewCaptureId(isPreviewing ? null : cap.id)}
                  className="relative w-full h-12 rounded overflow-hidden border border-white/10 bg-black/50 flex items-center justify-center group cursor-pointer"
                  title="Click to preview captured region & text"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`data:${cap.mimeType};base64,${cap.imageBase64}`}
                    alt={`Capture ${idx + 1}`}
                    className="w-full h-full object-contain"
                  />
                  <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/75 text-[8px] font-mono text-zinc-200 flex items-center gap-0.5">
                    <Eye className="w-2 h-2" />
                    {cap.width}×{cap.height}
                  </span>
                </button>

                {/* Reorder / Replace / Remove Controls */}
                <div className="flex items-center justify-between gap-1 pt-0.5">
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0 || isSelecting}
                      onClick={() => onReorderCapture(cap.id, 'left')}
                      className="p-0.5 rounded bg-zinc-900 border border-white/10 text-zinc-300 hover:text-white disabled:opacity-30 cursor-pointer"
                      title="Move earlier"
                    >
                      <ArrowLeft className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === captures.length - 1 || isSelecting}
                      onClick={() => onReorderCapture(cap.id, 'right')}
                      className="p-0.5 rounded bg-zinc-900 border border-white/10 text-zinc-300 hover:text-white disabled:opacity-30 cursor-pointer"
                      title="Move later"
                    >
                      <ArrowRight className="w-2.5 h-2.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={isSelecting}
                      onClick={() => onCaptureArea(idx)}
                      className="p-0.5 px-1 rounded bg-zinc-900 border border-white/10 text-cyan-300 hover:bg-cyan-500/20 text-[8px] flex items-center gap-0.5 disabled:opacity-30 cursor-pointer"
                      title={`Replace Capture ${idx + 1}`}
                    >
                      <RefreshCw className="w-2.5 h-2.5" />
                      <span>Replace</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (previewCaptureId === cap.id) setPreviewCaptureId(null);
                        onRemoveCapture(cap.id);
                      }}
                      className="p-0.5 rounded bg-zinc-900 border border-white/10 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                      title={`Remove Capture ${idx + 1}`}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Thumbnail Enlarged Preview */}
      {previewItem && (
        <div className="p-2 rounded bg-zinc-950/85 border border-cyan-500/40 space-y-1.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-semibold text-cyan-300">
              Preview: Capture {captures.findIndex((c) => c.id === previewItem.id) + 1} ({previewItem.width}×{previewItem.height}px)
            </span>
            <button
              type="button"
              onClick={() => setPreviewCaptureId(null)}
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              Close Preview
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="bg-black/60 rounded border border-white/10 max-h-32 overflow-hidden flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`data:${previewItem.mimeType};base64,${previewItem.imageBase64}`}
                alt="Selected region preview"
                className="max-h-32 w-auto object-contain"
              />
            </div>
            <div className="bg-zinc-900/80 rounded border border-white/10 p-1.5 text-[10px] font-mono text-zinc-200 max-h-32 overflow-y-auto whitespace-pre-wrap">
              {previewItem.ocrStatus === 'extracting'
                ? 'Extracting text from this region…'
                : previewItem.ocrError
                  ? `OCR Error: ${previewItem.ocrError}`
                  : previewItem.extractedText || (previewItem.ocrEngine === 'ollama_vision' ? 'Multimodal image ready for vision model.' : '(No text extracted yet)')}
            </div>
          </div>
        </div>
      )}

      {/* Warnings / Conflicts / Actionable Errors */}
      {(screenTask.error || (screenTask.conflicts && screenTask.conflicts.length > 0) || (screenTask.warnings && screenTask.warnings.length > 0)) && (
        <div className="text-[10px] text-amber-200 bg-amber-500/15 border border-amber-500/35 rounded px-2 py-1 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-300 mt-0.5" />
          <div className="space-y-0.5">
            {screenTask.error && <div className="text-rose-200 font-semibold">{screenTask.error}</div>}
            {screenTask.conflicts?.map((c, i) => (
              <div key={`cf_${i}`} className="text-rose-200">Conflict: {c}</div>
            ))}
            {screenTask.warnings?.map((w, i) => (
              <div key={`wn_${i}`}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {/* Multiple Independent Questions Selection Prompt */}
      {screenTask.requiresSelection && screenTask.candidates.length >= 2 && (
        <div className="space-y-1 bg-zinc-950/75 border border-indigo-400/35 rounded p-2">
          <div className="flex items-center justify-between text-[10px] text-indigo-200 font-semibold gap-2">
            <span>Captures contain multiple questions:</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onGenerateAnswer(instructionDraft.trim() || undefined)}
                disabled={isGenerating}
                className="px-2 py-0.5 rounded bg-emerald-500/30 border border-emerald-400 text-emerald-100 hover:bg-emerald-500/40 text-[9px] font-bold cursor-pointer disabled:opacity-40"
              >
                Solve All Combined
              </button>
              <button
                type="button"
                onClick={onAnswerAllScreenQuestions}
                disabled={isGenerating}
                className="px-2 py-0.5 rounded bg-indigo-500/25 border border-indigo-400/40 text-indigo-100 hover:bg-indigo-500/35 text-[9px] cursor-pointer disabled:opacity-40"
              >
                Answer All Separately
              </button>
            </div>
          </div>
          <div className="max-h-24 overflow-y-auto space-y-1">
            {screenTask.candidates.map((cand, idx) => (
              <button
                key={cand.id}
                type="button"
                disabled={isGenerating}
                onClick={() => onSelectScreenQuestion(cand)}
                className="w-full text-left px-2 py-1 rounded bg-zinc-900/80 hover:bg-indigo-500/25 border border-white/10 hover:border-indigo-400/50 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="truncate text-zinc-100">
                  <strong className="text-indigo-300">{idx + 1}.</strong> [{cand.questionType}] {cand.shortTitle} — <span className="text-zinc-400">{cand.preview}</span>
                </span>
                <span className="text-[9px] text-indigo-300 shrink-0 font-semibold">Solve</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Combined-Text Preview & Edit Before Generation */}
      {isInspectOpen && (
        <div className="space-y-1.5 bg-zinc-950/75 border border-white/15 rounded p-2">
          <div className="text-[10px] text-zinc-400">
            Combined extracted text (captures {captureCount}, ordered 1 → {captureCount}). Edit if OCR missed a symbol, then Generate:
          </div>
          <textarea
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            rows={4}
            className="w-full bg-zinc-900 border border-white/15 rounded px-2 py-1 text-[11px] font-mono text-zinc-100 focus:outline-none focus:border-indigo-400 resize-y"
            placeholder="Inspect or correct combined screen text..."
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={!editDraft.trim() || isGenerating}
              onClick={() => {
                onUpdateCombinedText(editDraft);
                setIsInspectOpen(false);
              }}
              className="px-2.5 py-0.5 rounded bg-emerald-500/30 hover:bg-emerald-500/40 border border-emerald-400/50 text-emerald-100 font-semibold text-[10px] disabled:opacity-40 cursor-pointer"
            >
              Generate from Edited Text
            </button>
          </div>
        </div>
      )}

      {/* Screen-Scoped Follow-Up Bar (Only after an answer exists / active problem selected; never touches Ask/audio) */}
      {(screenTask.selectedQuestion || screenTask.answer) && !screenTask.requiresSelection && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!followUpDraft.trim() || isGenerating) return;
            onScreenFollowUp(followUpDraft.trim());
            setFollowUpDraft('');
          }}
          className="flex items-center gap-1.5 pt-0.5"
        >
          <input
            type="text"
            value={followUpDraft}
            onChange={(e) => setFollowUpDraft(e.target.value)}
            placeholder={`Screen follow-up on "${screenTask.shortTitle || 'active problem'}" (e.g. Optimize it, Why not option B?)...`}
            className="flex-1 bg-zinc-900/80 border border-indigo-400/30 rounded px-2 py-1 text-[11px] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-400"
          />
          <button
            type="submit"
            disabled={!followUpDraft.trim() || isGenerating}
            className="px-2.5 py-1 rounded bg-indigo-500/30 hover:bg-indigo-500/40 border border-indigo-400/50 text-indigo-100 font-semibold text-[10px] disabled:opacity-40 cursor-pointer"
          >
            Follow-up
          </button>
        </form>
      )}
    </div>
  );
};

/**
 * Browser-mode fallback region selector modal (when desktop Electron IPC isn't available).
 * Lets user click-and-drag a rectangle on the single captured frame and press Esc to cancel.
 */
export const BrowserRegionCropModal: React.FC<{
  frame: BrowserCropFrame;
  onComplete: (croppedBase64: string, width: number, height: number) => void;
  onCancel: () => void;
}> = ({ frame, onComplete, onCancel }) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCur, setDragCur] = useState<{ x: number; y: number } | null>(null);
  const [hint, setHint] = useState<string>('Drag a rectangle around the question • Press Esc to cancel');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const rect =
    dragStart && dragCur
      ? {
          x: Math.min(dragStart.x, dragCur.x),
          y: Math.min(dragStart.y, dragCur.y),
          w: Math.abs(dragCur.x - dragStart.x),
          h: Math.abs(dragCur.y - dragStart.y)
        }
      : null;

  const handleMouseUp = () => {
    if (!rect || !imgRef.current) {
      setDragStart(null);
      setDragCur(null);
      return;
    }
    if (rect.w < 12 || rect.h < 12) {
      setDragStart(null);
      setDragCur(null);
      setHint('Selection too small (min 12×12 px). Drag again or press Esc to cancel.');
      return;
    }
    const imgEl = imgRef.current;
    const dispRect = imgEl.getBoundingClientRect();
    const scaleX = imgEl.naturalWidth / Math.max(1, dispRect.width);
    const scaleY = imgEl.naturalHeight / Math.max(1, dispRect.height);

    const sx = Math.max(0, Math.round(rect.x * scaleX));
    const sy = Math.max(0, Math.round(rect.y * scaleY));
    const sw = Math.max(1, Math.min(imgEl.naturalWidth - sx, Math.round(rect.w * scaleX)));
    const sh = Math.max(1, Math.min(imgEl.naturalHeight - sy, Math.round(rect.h * scaleY)));

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);
      const b64 = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
      onComplete(b64, sw, sh);
    } else {
      onCancel();
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex flex-col items-center justify-center p-4 select-none">
      <div className="mb-2 flex items-center gap-3 text-xs text-zinc-200 bg-zinc-900 border border-indigo-400/50 rounded-full px-4 py-1.5">
        <span>{hint}</span>
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-0.5 rounded bg-rose-500/25 border border-rose-400/40 text-rose-200 text-[11px] cursor-pointer"
        >
          Cancel (Esc)
        </button>
      </div>
      <div
        className="relative max-w-[95vw] max-h-[85vh] overflow-hidden border border-white/20 cursor-crosshair"
        onMouseDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const pt = { x: e.clientX - r.left, y: e.clientY - r.top };
          setDragStart(pt);
          setDragCur(pt);
        }}
        onMouseMove={(e) => {
          if (!dragStart) return;
          const r = e.currentTarget.getBoundingClientRect();
          setDragCur({
            x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
            y: Math.max(0, Math.min(r.height, e.clientY - r.top))
          });
        }}
        onMouseUp={handleMouseUp}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imgRef}
          src={frame.dataUrl}
          alt="Select capture region"
          className="max-w-[95vw] max-h-[85vh] object-contain pointer-events-none block"
        />
        {rect && (
          <div
            style={{
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              width: `${rect.w}px`,
              height: `${rect.h}px`
            }}
            className="absolute border-2 border-cyan-400 bg-cyan-400/15 pointer-events-none"
          >
            <span className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-zinc-950/90 border border-cyan-400/50 text-[10px] font-mono text-cyan-200">
              {Math.round(rect.w)} × {Math.round(rect.h)} px
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
