export type ModuleType = 'copilot' | 'profile' | 'projects' | 'mock' | 'resume' | 'questions' | 'history';

export type AnswerMode = 'coding' | 'system_design' | 'behavioral' | 'general';

export type AudioSourceMode = 'mic_only' | 'device_only' | 'both';

export type AnswerTriggerPolicy = 'meeting_only' | 'mic_only' | 'both';

export type AudioPipelineStatus = 
  | 'idle' 
  | 'listening' 
  | 'speech_detected'
  | 'paused'
  | 'transcribing' 
  | 'question_detected'
  | 'generating_answer' 
  | 'answer_ready' 
  | 'no_speech'
  | 'error';

export interface AudioInputDevice {
  deviceId: string;
  label: string;
  groupId?: string;
}

import type { TermCorrection } from './technicalTermNormalizer';

export interface TranscriptTurn {
  id: string;
  speaker: 'interviewer' | 'candidate';
  source?: 'mic' | 'meeting' | 'manual';
  text: string;
  rawText?: string;
  corrections?: TermCorrection[];
  timestamp: number;
  isFinal?: boolean;
  triggeredAnswer?: boolean;
}

export interface CopilotAnswer {
  id: string;
  question: string;
  mode: AnswerMode;
  source?: 'audio' | 'manual' | 'screen';
  screenTaskId?: string;
  screenTaskVersion?: number;
  screenShortTitle?: string;
  screenQuestionType?: ScreenQuestionType;
  screenMetrics?: ScreenLatencyMetrics;
  directAnswer?: string;
  summary: string;
  spokenScript?: string;
  bullets: string[];
  codeSnippet?: {
    language: string;
    code: string;
    explanation?: string;
    timeComplexity?: string;
    spaceComplexity?: string;
  };
  complexity?: {
    time: string;
    space: string;
  };
  tradeoffs?: string[];
  starExample?: {
    situation: string;
    task: string;
    action: string;
    result: string;
  };
  rawText?: string;
  isIncomplete?: boolean;
  doneReason?: string;
  timestamp: number;
}

export type ScreenQuestionType =
  | 'coding'
  | 'aptitude'
  | 'mcq'
  | 'comparison'
  | 'technical_interview';

export type ScreenTaskStatus =
  | 'idle'
  | 'selecting_area'
  | 'capturing'
  | 'capture_added'
  | 'extracting'
  | 'ready_to_generate'
  | 'selecting'
  | 'generating'
  | 'queued'
  | 'ready'
  | 'cancelled'
  | 'error';

export type ScreenCaptureOcrStatus = 'pending' | 'extracting' | 'ready' | 'error';

export interface ScreenCaptureItem {
  id: string;
  captureVersion: number;
  imageBase64: string;
  mimeType: string;
  width: number;
  height: number;
  region?: { x: number; y: number; width: number; height: number };
  displayId?: string;
  captureTimeMs?: number;
  extractionTimeMs?: number;
  ocrStatus: ScreenCaptureOcrStatus;
  extractedText: string;
  lines?: ScreenOcrLine[];
  ocrEngine?: string;
  ocrError?: string;
  createdAt: number;
}

export interface ScreenCaptureDisplay {
  id: string;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  isPrimary: boolean;
}

export interface ScreenOcrWord {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence?: number;
}

export interface ScreenOcrLine {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence?: number;
  words?: ScreenOcrWord[];
}

export interface ExtractedScreenQuestion {
  id: string;
  shortTitle: string;
  questionType: ScreenQuestionType;
  programmingLanguage?: string;
  fullText: string;
  preview: string;
  hasSubparts: boolean;
  isClipped: boolean;
  clippingReason?: string;
  hasVisualDependency: boolean;
  visualDependencyReason?: string;
  confidence: number;
  region: 'main' | 'sidebar' | 'header' | 'unknown';
}

export interface ScreenLatencyMetrics {
  captureTimeMs?: number;
  extractionTimeMs?: number;
  firstTokenMs?: number;
  totalTimeMs?: number;
}

export interface ScreenFollowUpTurn {
  id: string;
  prompt: string;
  answerSummary?: string;
  timestamp: number;
}

export interface ScreenTaskState {
  taskId: string;
  version: number;
  isPanelOpen: boolean;
  status: ScreenTaskStatus;
  captures: ScreenCaptureItem[];
  shortTitle: string;
  selectedQuestion: string;
  questionType: ScreenQuestionType;
  programmingLanguage?: string;
  rawExtractedText: string;
  candidates: ExtractedScreenQuestion[];
  requiresSelection: boolean;
  warnings: string[];
  conflicts: string[];
  followUps: ScreenFollowUpTurn[];
  answer?: CopilotAnswer | null;
  queuedAnswer?: CopilotAnswer | null;
  streamingText?: string;
  metrics: ScreenLatencyMetrics;
  modelName?: string;
  modelSupportsVision?: boolean;
  extractionMethod?: string;
  error?: string | null;
}

export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  durationSeconds: number;
  mode: AnswerMode;
  targetRole?: string;
  transcript: TranscriptTurn[];
  answers: CopilotAnswer[];
  notes?: string;
}

export interface QuestionItem {
  id: string;
  title: string;
  category: 'Java' | 'SQL' | 'Data Structures & Algorithms' | 'Cybersecurity' | 'Behavioral' | 'System Design' | string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  companies: string[];
  roles: string[];
  question: string;
  answerSummary: string;
  keyPoints: string[];
  codeSnippet?: {
    language: string;
    code: string;
  };
  complexity?: {
    time: string;
    space: string;
  };
  pitfalls?: string[];
  isCustom?: boolean;
}

export interface MockQuestion {
  id: string;
  question: string;
  category: string;
  context?: string;
}

export interface MockTurnFeedback {
  turnIndex: number;
  question: string;
  userAnswer: string;
  scores: {
    correctness: number;
    clarity: number;
    completeness: number;
    communication: number;
  };
  feedback: string;
  strengths: string[];
  improvements: string[];
  suggestedFollowUp?: string;
}

export interface MockInterviewReport {
  id: string;
  role: string;
  difficulty: string;
  overallScore: number;
  categoryScores: {
    correctness: number;
    clarity: number;
    completeness: number;
    communication: number;
  };
  summary: string;
  keyStrengths: string[];
  priorityFixes: string[];
  turns: MockTurnFeedback[];
  createdAt: number;
}

export interface ResumeBulletImprovement {
  original: string;
  improved: string;
  explanation: string;
  metricsAdded: string;
}

export interface ResumeAnalysisResult {
  overallScore: number;
  verdict: string;
  matchedSkills: string[];
  missingSkills: string[];
  keywordsDetected: string[];
  missingKeywords: string[];
  strengths: string[];
  weaknesses: string[];
  bulletImprovements: ResumeBulletImprovement[];
  disclaimer: string;
}

export interface ApiHealthStatus {
  hasOpenAi: boolean;
  hasAnthropic: boolean;
  hasDeepgram: boolean;
  activeProvider: string;
}
