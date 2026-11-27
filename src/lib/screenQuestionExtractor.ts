import {
  ExtractedScreenQuestion,
  ScreenOcrLine,
  ScreenOcrWord,
  ScreenQuestionType,
  ScreenTaskState
} from './types';

export interface ExtractionInput {
  rawText: string;
  lines?: ScreenOcrLine[];
  screenWidth?: number;
  screenHeight?: number;
  defaultLanguage?: string;
}

export interface ScreenExtractionOutput {
  cleanedFullText: string;
  candidates: ExtractedScreenQuestion[];
  selectedCandidate: ExtractedScreenQuestion | null;
  requiresSelection: boolean;
  warnings: string[];
  filteredNoiseCount: number;
}

export type CaptureRelation =
  | { kind: 'none' }
  | { kind: 'identical'; reason: string }
  | { kind: 'continuation_overlap'; mergedText: string; reason: string }
  | { kind: 'different'; reason: string };

const ECHOCOPILOT_CHROME_PATTERNS = [
  /\bechocopilot\b/i,
  /\blive\s+ai\s+answer\b/i,
  /\blive\s+transcript\b/i,
  /\bstreaming\s+real[- ]time\s+answer\b/i,
  /\bscreen\s+privacy:\s*(?:active|off|on)\b/i,
  /\blistening\s+for\s+speech\b/i,
  /\bclick\s+"?start"?\s+above\b/i,
  /\bawaiting\s+interview\s+question\b/i,
  /\b\d+\s*ms\s+to\s+first\s+token\b/i,
  /\bechocopilot\s+floating\s+hud\b/i,
  /\btransparency:\s*\d+%/i,
  /\bdirect\s+speakable\s+answer\b/i,
  /\bkey\s+points\s*&\s*mechanisms\b/i,
];

const NAV_CHROME_PATTERNS = [
  /^(?:https?:\/\/|localhost:\d+)/i,
  /^(?:home|explore|problems|contest|discuss|interview|store|premium|sign\s+in|register|profile|notifications?|settings?|search\.{0,3})$/i,
  /^(?:description|editorial|solutions?|submissions?|test\s*case|test\s*result|accepted|wrong\s+answer|run|submit|notes|companies|related\s+topics|similar\s+questions|sponsored|advertisement)$/i,
  /^(?:\d+\/\d+\s*(?:online|solved|accepted)|easy|medium|hard)$/i,
];

const SIDEBAR_TITLE_HINTS = [
  /^(?:reverse\s+a?\s*linked\s+list|binary\s+search|valid\s+parentheses|merge\s+two\s+sorted\s+lists|maximum\s+subarray|best\s+time\s+to\s+buy|3sum|container\s+with\s+most\s+water|climbing\s+stairs|invert\s+binary\s+tree)$/i,
];

export function isEchoCopilotChromeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return ECHOCOPILOT_CHROME_PATTERNS.some((rx) => rx.test(trimmed));
}

export function isUiNavigationNoise(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (isEchoCopilotChromeLine(trimmed)) return true;
  if (NAV_CHROME_PATTERNS.some((rx) => rx.test(trimmed))) return true;
  // Pure icon/hotkey junk like "[x]" or single symbol not part of code/math
  if (/^[×✕•·|│►▼▲◄→←]+$/.test(trimmed)) return true;
  return false;
}

/**
 * Detects split-screen (two-column) layouts (e.g., problem description on left + code editor on right)
 * using word bounding boxes so left & right column text never gets interleaved onto the same lines.
 */
function uninterleaveSplitColumns(lines: ScreenOcrLine[], W: number): string[] | null {
  const allWords: ScreenOcrWord[] = [];
  for (const ln of lines) {
    if (Array.isArray(ln.words)) {
      for (const w of ln.words) {
        if (w.text && w.text.trim() && w.bbox && w.bbox.x1 > w.bbox.x0) {
          allWords.push(w);
        }
      }
    }
  }
  if (allWords.length < 16) return null;

  const maxWordX1 = Math.max(...allWords.map((w) => w.bbox.x1));
  const effectiveW = W <= 0 || maxWordX1 > W * 1.1 ? maxWordX1 : W;
  if (effectiveW <= 0) return null;

  // Ignore 1-char scrollbar/border OCR artifacts when detecting the vertical gutter
  const isDividerGlyph = (t: string) => /^[|=\-—_\\\/.,:;·•\[\]]{1,2}$/.test(t.trim());

  // Scan candidate split lines in [36% .. 64%] of effective width to find a clean vertical gutter
  let bestSplitX: number | null = null;
  let bestScore = -Infinity;

  for (let frac = 0.36; frac <= 0.64; frac += 0.02) {
    const splitX = effectiveW * frac;
    let crossings = 0;
    let leftCount = 0;
    let rightCount = 0;
    let maxLeftX = 0;
    let minRightX = effectiveW;

    for (const w of allWords) {
      if (isDividerGlyph(w.text) && w.bbox.x0 >= effectiveW * 0.34 && w.bbox.x1 <= effectiveW * 0.66) {
        continue;
      }
      if (w.bbox.x0 < splitX && w.bbox.x1 > splitX) {
        crossings++;
      } else if (w.bbox.x1 <= splitX) {
        leftCount++;
        if (w.bbox.x1 > maxLeftX) maxLeftX = w.bbox.x1;
      } else {
        rightCount++;
        if (w.bbox.x0 < minRightX) minRightX = w.bbox.x0;
      }
    }

    const gutter = Math.max(0, minRightX - maxLeftX);
    if (leftCount >= 6 && rightCount >= 6 && crossings <= 2 && gutter >= effectiveW * 0.025) {
      const score = gutter - crossings * 500 + Math.min(leftCount, rightCount);
      if (score > bestScore) {
        bestScore = score;
        bestSplitX = splitX;
      }
    }
  }

  if (bestSplitX === null) return null;

  const groupColumnLines = (words: ScreenOcrWord[], preserveIndent: boolean): string[] => {
    if (words.length === 0) return [];
    const sortedW = [...words].sort((a, b) => {
      const midA = (a.bbox.y0 + a.bbox.y1) / 2;
      const midB = (b.bbox.y0 + b.bbox.y1) / 2;
      if (Math.abs(midA - midB) > 8) return midA - midB;
      return a.bbox.x0 - b.bbox.x0;
    });

    const rows: ScreenOcrWord[][] = [];
    for (const w of sortedW) {
      const midY = (w.bbox.y0 + w.bbox.y1) / 2;
      const lastRow = rows[rows.length - 1];
      if (lastRow) {
        const refY = (lastRow[0].bbox.y0 + lastRow[0].bbox.y1) / 2;
        const refH = Math.max(10, lastRow[0].bbox.y1 - lastRow[0].bbox.y0);
        if (Math.abs(midY - refY) <= refH * 0.65) {
          lastRow.push(w);
          continue;
        }
      }
      rows.push([w]);
    }

    const colLeftX = Math.min(...sortedW.map((w) => w.bbox.x0));
    const avgCharPx = Math.max(7, effectiveW / 180);
    const out: string[] = [];

    for (const row of rows) {
      row.sort((a, b) => a.bbox.x0 - b.bbox.x0);
      const lineText = row.map((w) => w.text.trim()).join(' ').trim();
      if (!lineText || isUiNavigationNoise(lineText)) continue;
      if (preserveIndent) {
        const indent = Math.max(0, Math.min(16, Math.round((row[0].bbox.x0 - colLeftX) / avgCharPx)));
        out.push(`${' '.repeat(indent)}${lineText}`);
      } else {
        out.push(lineText);
      }
    }
    return out;
  };

  const leftWords = allWords.filter((w) => w.bbox.x1 <= bestSplitX!);
  const rightWords = allWords.filter((w) => w.bbox.x0 >= bestSplitX!);

  const leftLines = groupColumnLines(leftWords, false);
  const rightLines = groupColumnLines(rightWords, true);

  if (leftLines.length === 0 || rightLines.length === 0) return null;
  return [...leftLines, '', ...rightLines];
}

/**
 * Reconstructs clean text lines with preserved indentation when spatial bounding boxes exist.
 */
function reconstructLinesWithSpatialRegions(input: ExtractionInput): {
  mainLines: string[];
  sidebarLines: string[];
  filteredNoiseCount: number;
} {
  if (!input.lines || input.lines.length === 0 || !input.screenWidth || !input.screenHeight) {
    const rawLines = (input.rawText || '').split(/\r?\n/);
    const mainLines: string[] = [];
    let filteredNoiseCount = 0;

    for (const line of rawLines) {
      if (isUiNavigationNoise(line)) {
        filteredNoiseCount++;
        continue;
      }
      mainLines.push(line.replace(/\s+$/, ''));
    }
    return { mainLines, sidebarLines: [], filteredNoiseCount };
  }

  const W = input.screenWidth;

  // Check first for side-by-side two-column layout (e.g. problem statement on left + code editor on right)
  const splitUninterleaved = uninterleaveSplitColumns(input.lines, W);
  if (splitUninterleaved && splitUninterleaved.length > 0) {
    return { mainLines: splitUninterleaved, sidebarLines: [], filteredNoiseCount: 0 };
  }

  // Sort top-to-bottom, then left-to-right
  const sorted = [...input.lines]
    .filter((l) => l.text && l.text.trim().length > 0)
    .sort((a, b) => {
      const dy = a.bbox.y0 - b.bbox.y0;
      if (Math.abs(dy) > 10) return dy;
      return a.bbox.x0 - b.bbox.x0;
    });

  // Compute main body anchor X to preserve indentation relative to the main panel
  const bodyCandidates = sorted.filter(
    (l) => !isUiNavigationNoise(l.text)
  );

  // Detect X-column clusters: far-left narrow sidebar vs main area vs far-right narrow sidebar
  const leftNarrowLines: ScreenOcrLine[] = [];
  const rightNarrowLines: ScreenOcrLine[] = [];
  const centerOrWideLines: ScreenOcrLine[] = [];
  let filteredNoiseCount = 0;

  for (const l of sorted) {
    const text = l.text.trim();
    if (isUiNavigationNoise(text)) {
      filteredNoiseCount++;
      continue;
    }

    const lineW = Math.max(1, l.bbox.x1 - l.bbox.x0);
    const isNarrowLeft = l.bbox.x0 < W * 0.22 && l.bbox.x1 < W * 0.27 && lineW < W * 0.25;
    const isNarrowRight = l.bbox.x0 > W * 0.72 && lineW < W * 0.27;

    if (isNarrowLeft) {
      leftNarrowLines.push(l);
    } else if (isNarrowRight) {
      rightNarrowLines.push(l);
    } else {
      centerOrWideLines.push(l);
    }
  }

  // Decide whether leftNarrow / rightNarrow are sidebar lists vs part of a full-width problem
  const looksLikeSidebarList = (col: ScreenOcrLine[]): boolean => {
    if (col.length === 0) return false;
    // If center column has substantial content (at least 3x chars or 3+ lines), narrow edge columns of short titles are sidebars
    const centerChars = centerOrWideLines.reduce((acc, l) => acc + l.text.trim().length, 0);
    const colAvgLen = col.reduce((acc, l) => acc + l.text.trim().length, 0) / col.length;
    const hasProblemBody = col.some((l) =>
      /\b(given an?|return|example\s*\d*:|constraints?:|find the|calculate|which of the following|output:)\b/i.test(l.text)
    );
    if (centerChars > 120 && !hasProblemBody && colAvgLen < 42) {
      return true;
    }
    // Or if multiple items match well-known sidebar short titles without descriptions
    const shortTitleHits = col.filter((l) => SIDEBAR_TITLE_HINTS.some((rx) => rx.test(l.text.trim()))).length;
    if (shortTitleHits >= 1 && !hasProblemBody && centerChars > 80) {
      return true;
    }
    return false;
  };

  const sidebarLines: string[] = [];
  const mainSpatialLines: ScreenOcrLine[] = [...centerOrWideLines];

  if (looksLikeSidebarList(leftNarrowLines)) {
    sidebarLines.push(...leftNarrowLines.map((l) => l.text.trim()));
  } else {
    mainSpatialLines.push(...leftNarrowLines);
  }

  if (looksLikeSidebarList(rightNarrowLines)) {
    sidebarLines.push(...rightNarrowLines.map((l) => l.text.trim()));
  } else {
    mainSpatialLines.push(...rightNarrowLines);
  }

  mainSpatialLines.sort((a, b) => {
    const dy = a.bbox.y0 - b.bbox.y0;
    if (Math.abs(dy) > 10) return dy;
    return a.bbox.x0 - b.bbox.x0;
  });

  // Preserve leading indentation relative to main panel left margin
  const baseMarginX = mainSpatialLines.length > 0
    ? Math.min(...mainSpatialLines.map((l) => l.bbox.x0))
    : bodyCandidates.length > 0
      ? Math.min(...bodyCandidates.map((l) => l.bbox.x0))
      : 0;

  const avgCharPx = 9;
  const mainLines: string[] = [];
  let prevYBottom: number | null = null;

  for (const l of mainSpatialLines) {
    const lineH = Math.max(12, l.bbox.y1 - l.bbox.y0);
    if (prevYBottom !== null && l.bbox.y0 - prevYBottom > lineH * 1.15) {
      mainLines.push('');
    }
    const deltaX = Math.max(0, l.bbox.x0 - baseMarginX);
    const indentSpaces = deltaX > 14 ? Math.min(16, Math.round(deltaX / avgCharPx)) : 0;
    mainLines.push(`${' '.repeat(indentSpaces)}${l.text.trimEnd()}`);
    prevYBottom = l.bbox.y1;
  }

  return { mainLines, sidebarLines, filteredNoiseCount };
}

/**
 * Splits a block into separate independent questions when multiple standalone
 * questions exist, while keeping subparts (a, b, c / Examples / Constraints) together
 * and stripping trailing/embedded sidebar noise.
 */
function segmentQuestionBlocks(rawLines: string[]): {
  blocks: string[];
  discardedNoise: number;
} {
  let discardedNoise = 0;

  // 1. Check for inline "Sidebar:" / "Similar Questions" / "Related Problems" sections
  const cleanedLines: string[] = [];
  let inTrailingSidebar = false;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (/^(?:similar\s+questions|related\s+problems|sidebar|recommended\s+problems|more\s+questions|navigation|trending)\s*:?\s*$/i.test(trimmed)) {
      inTrailingSidebar = true;
      discardedNoise++;
      continue;
    }

    if (inTrailingSidebar) {
      // Stop skipping if a genuinely full problem begins after sidebar
      if (/\b(?:given an?|find the|what is|which of the following|calculate|explain)\b/i.test(trimmed) && trimmed.length > 38) {
        inTrailingSidebar = false;
      } else {
        discardedNoise++;
        continue;
      }
    }

    if (isUiNavigationNoise(trimmed)) {
      discardedNoise++;
      continue;
    }

    cleanedLines.push(line);
  }

  const fullText = cleanedLines.join('\n').trim();
  if (!fullText) return { blocks: [], discardedNoise };

  // 2. Detect explicit top-level question delimiters (e.g. "Q1.", "Question 1:", "1.", "2.")
  // IMPORTANT: Do NOT split subparts like "(a)", "(b)", "a)", "b)", "i.", "ii.", "Part 1", "Example 1:", "Constraints:"
  // and do NOT split numbered format/requirement bullets (e.g. "1. The first line...", "2. On the second line, print...")
  const explicitTagIndices: number[] = [];
  const numericIndices: Array<{ index: number; num: number }> = [];
  const explicitQuestionStartRegex = /^(?:Q(?:uestion)?\s*#?\s*\d+|Problem\s*#?\s*\d+)\s*(?:[.:)—-]|\s)\s*\S/i;
  const numericStartRegex = /^(\d+)\s*[.)]\s+\S/;
  const subStepOrOptionRegex = /^(?:\(?[a-e]\)|[a-e][.)]|[ivx]+\)|Example\s*\d*|Step\s*\d+|Case\s*\d+|Input\s*\d*|Output\s*\d*|Rule\s*\d+|Approach\s*\d+|Constraint)/i;
  const numericMcqOptionRegex = /^\(?[1-4]\)\s+\S/;
  const subListHeaderRegex = /\b(?:input\s+format|output\s+format|sample\s+input|sample\s+output|function\s+description|constraints?|lines of input|lines of output|provide:|requirements?:|subparts?:|stdin|stdout|in\s+this\s+challenge)\b|^(?:follow[- ]?up|notes?|hints?|rules?|requirements?|steps?|instructions?|specification|explanation|your\s+task|format)\b|:\s*$/i;

  let inSubListSection = false;
  let blankStreak = 0;

  for (let i = 0; i < cleanedLines.length; i++) {
    const t = cleanedLines[i].trim();
    if (!t) {
      blankStreak++;
      if (blankStreak >= 2) inSubListSection = false;
      continue;
    }
    blankStreak = 0;

    if (explicitQuestionStartRegex.test(t)) {
      inSubListSection = false;
      explicitTagIndices.push(i);
      continue;
    }

    if (subListHeaderRegex.test(t)) {
      inSubListSection = true;
      continue;
    }

    if (subStepOrOptionRegex.test(t) || numericMcqOptionRegex.test(t)) {
      // Never start a new independent question on an example/subpart/option
      continue;
    }

    const numMatch = t.match(numericStartRegex);
    if (numMatch) {
      if (inSubListSection) {
        continue;
      }
      const parsedNum = parseInt(numMatch[1], 10);
      const isFormatOrStepLine =
        /\b(?:(?:the|on\s+the)\s+(?:first|second|third|fourth|fifth|next|last)\s+line|line\s+contains|print\s+\w+:?|followed\s+by|unaltered|read\s+from\s+stdin|stdin|stdout|integer|double|string|tokens?|buffer|sample\s+(?:input|output)|return\s+|where\s+|each\s+|for\s+each\s+|output\s+format|input\s+format|constraints?)\b/i.test(t);
      const isShortRequirementBullet = t.length < 38 && !/[?]$/.test(t);

      if (!isFormatOrStepLine && !(numericIndices.length > 0 && isShortRequirementBullet)) {
        numericIndices.push({ index: i, num: parsedNum });
      }
    }
  }

  let candidateBlocks: string[] = [];
  let lineSplitIndices: number[] = [];

  if (explicitTagIndices.length >= 2) {
    lineSplitIndices = explicitTagIndices;
  } else if (
    numericIndices.length >= 2 &&
    numericIndices[0].num <= 1 &&
    !/\b(?:input\s+format|output\s+format|sample\s+input|sample\s+output|function\s+description|stdin|stdout|in\s+this\s+challenge|in\s+this\s+problem|portion\s+of\s+the\s+code)\b/i.test(fullText)
  ) {
    // Only split on bare "1. ... / 2. ..." if there is NO main problem prose before "1."
    // and the numbered items actually look like independent questions (not spec lists).
    const preText = cleanedLines.slice(0, numericIndices[0].index).join('\n').trim();
    const hasProblemIntroBeforeList =
      preText.length > 45 && !/^(?:problems?|questions?|quiz|exam|test|section|part)\b/i.test(preText);

    if (!hasProblemIntroBeforeList) {
      const tentativeBlocks = numericIndices.map((entry, k) => {
        const end = k + 1 < numericIndices.length ? numericIndices[k + 1].index : cleanedLines.length;
        return cleanedLines.slice(entry.index, end).join('\n').trim();
      });
      const independentQuestionStems = tentativeBlocks.filter((blk) => {
        const firstLine = (blk.split(/\r?\n/)[0] || '').replace(/^\d+\s*[.)]\s*/, '').trim();
        const isSpecLine = /\b(?:(?:the|on\s+the)\s+(?:first|second|third|fourth|next|last)\s+line|line\s+contains|print\s+\w+:?|followed\s+by|read\s+from\s+stdin|stdin|stdout|integer|double|string)\b/i.test(firstLine);
        return (
          !isSpecLine &&
          (blk.includes('?') ||
            /^(?:given\s+(?:an?|two|three|\d+)|find\s+the|calculate\s+the|compute\s+the|determine\s+the|what\s+is|why\s+does|how\s+(?:to|do|can)|which\s+of\s+the\s+following|explain\s+how|compare\s+and)\b/i.test(firstLine))
        );
      });
      if (independentQuestionStems.length >= 2) {
        lineSplitIndices = numericIndices.map((n) => n.index);
      }
    }
  }

  if (lineSplitIndices.length >= 2) {
    for (let k = 0; k < lineSplitIndices.length; k++) {
      const start = lineSplitIndices[k];
      const end = k + 1 < lineSplitIndices.length ? lineSplitIndices[k + 1] : cleanedLines.length;
      const chunk = cleanedLines.slice(start, end).join('\n').trim();
      if (chunk) candidateBlocks.push(chunk);
    }
  } else {
    // Also check horizontal dividers (`---`, `===`, blank multi-line gap + new full independent question stem)
    const dividerSplit = fullText.split(/\n\s*(?:[-=_]{4,})\s*\n/).map((s) => s.trim()).filter(Boolean);
    const hasContinuationChunk = dividerSplit.some(
      (chunk, idx) =>
        idx > 0 &&
        /^(?:Example|Constraints?|Input|Output|Sample|Explanation|Note|Follow[- ]?up|Hints?|class\s+|public\s+|def\s+)/i.test(chunk)
    );
    if (dividerSplit.length >= 2 && !hasContinuationChunk && dividerSplit.filter((c) => isSubstantialQuestionBlock(c)).length >= 2) {
      candidateBlocks = dividerSplit;
    } else {
      // Split by double blank lines ONLY if both halves look like complete independent questions
      // (and the second half does NOT start with Example/Constraints/Output/Options/Subparts)
      const paragraphs = fullText.split(/\n\s*\n\s*\n/).map((p) => p.trim()).filter(Boolean);
      if (paragraphs.length >= 2) {
        const merged: string[] = [paragraphs[0]];
        for (let i = 1; i < paragraphs.length; i++) {
          const cur = paragraphs[i];
          const startsAsContinuation = /^(?:Example|Constraints?|Input|Output|Sample|Explanation|Note|Follow[- ]?up|Hints?|\(?[A-E1-4][).]|Part\s+[A-Z0-9]|Subpart|[a-z]\)|\(?\b[ivx]+\)|def\s|class\s|public\s|function\s)/i.test(cur);
          const curLooksIndependentQuestion = isSubstantialQuestionBlock(cur) && !startsAsContinuation;
          const prevLooksComplete = isSubstantialQuestionBlock(merged[merged.length - 1]);
          if (curLooksIndependentQuestion && prevLooksComplete) {
            merged.push(cur);
          } else {
            merged[merged.length - 1] = `${merged[merged.length - 1]}\n\n${cur}`;
          }
        }
        candidateBlocks = merged;
      } else {
        candidateBlocks = [fullText];
      }
    }
  }

  // Filter out tiny non-question titles if we already have at least one substantial full question
  const substantial = candidateBlocks.filter((b) => isSubstantialQuestionBlock(b));
  if (substantial.length >= 1 && substantial.length < candidateBlocks.length) {
    const dropped = candidateBlocks.filter((b) => !isSubstantialQuestionBlock(b));
    // Verify dropped fragments aren't just short standalone questions vs sidebar link lists
    const shortLinksOnly = dropped.every((b) => {
      const lines = b.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      return lines.every((l) => l.length <= 45 && !/[?]/.test(l) && !/\b(find|calculate|what|how|why|which|given|return)\b/i.test(l));
    });
    if (shortLinksOnly) {
      discardedNoise += dropped.length;
      candidateBlocks = substantial;
    }
  }

  return { blocks: candidateBlocks, discardedNoise };
}

function isSubstantialQuestionBlock(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 18) return false;
  const hasQuestionWord = /\b(what|why|how|which|when|where|who|explain|describe|compare|difference|find|calculate|compute|determine|solve|evaluate|write|implement|design|given|return|prove|show)\b/i.test(clean);
  const hasQuestionMark = clean.includes('?');
  const hasOptions = /(?:^|\n)\s*\(?[A-D]\)[ \t]+/m.test(clean);
  const hasCodingMarkers = /\b(Example|Constraints?|Input|Output|Complexity|Array|nums|target)\b/i.test(clean);
  return hasQuestionMark || hasOptions || (hasQuestionWord && clean.length >= 25) || (hasCodingMarkers && clean.length >= 30);
}

export function classifyScreenQuestionType(text: string): ScreenQuestionType {
  const lower = text.toLowerCase();

  // 1. Check MCQ options first: e.g. "A) ... B) ..." or "(a) ... (b) ..." or partial clipped "A) ... \n B)"
  const optionMatches = text.match(/(?:^|\n|\s)(?:\(?[A-Da-d]\)|\b[A-D]\.)\s+\S/g) || [];
  const hasTrailingEmptyOption = /(?:^|\n)\s*\(?[A-D][).]\s*$/m.test(text);
  const hasOptionA = /(?:^|\n)\s*\(?[Aa][).]\s+\S/m.test(text);
  if (optionMatches.length >= 2 || (hasOptionA && hasTrailingEmptyOption) || /\bwhich of the following\b/i.test(lower)) {
    return 'mcq';
  }

  // 2. Check coding / algorithmic problem (broad coverage for LeetCode/HackerRank/OA coding questions)
  if (
    /\b(given an? (?:integer|string|array|list|matrix|tree|graph|linked list|2d|binary)|write a (?:function|program|method|class|algorithm|code)|implement (?:a |an |the )?(?:function|method|class|algorithm|solution)|return (?:the )?(?:indices|maximum|minimum|true|false|number of|length of|list of|array of|sum of)|nums\s*=|target\s*=|time complexity|space complexity|constraints?:|sample input|sample output|standard input|standard output|stdin|stdout|input format|output format|test cases?|class Solution|public class|def \w+\(|public (?:static )?(?:int|boolean|string|void|List)|vector<|O\([n1log\s*^+]+\)|Scanner|System\.out\.println|read an? (?:integer|double|string)|print String:|in this challenge|portion of the code is provided)/i.test(text)
  ) {
    return 'coding';
  }

  // 3. Check technical comparison
  if (
    /\b(difference between|differences between|compare\s+.+\s+(?:and|vs|with)|versus|\bvs\.?\b)\b/i.test(lower)
  ) {
    return 'comparison';
  }

  // 4. Check quantitative aptitude & logical/verbal reasoning
  if (
    /\b(train|speed|km\/h|m\/s|ratio|proportion|percentage|profit|loss|discount|simple interest|compound interest|average|probability|permutation|combination|clock|calendar|series|next number|missing number|syllogism|all .+ are .+|some .+ are .+|conclusions?:|statements?:|blood relation|brother|sister|facing north|facing south|code language|coded as|odd one out|if .+ is written as)\b/i.test(
      lower
    )
  ) {
    return 'aptitude';
  }

  return 'technical_interview';
}

export function detectProgrammingLanguage(text: string, defaultLanguage?: string): string | undefined {
  if (
    /\bjava\b(?!script)/i.test(text) ||
    /\bpublic\s+(?:class|static|int|boolean|String|List|void)\b/.test(text) ||
    /\b(?:Scanner|System\.out\.println|System\.out\.print|nextInt|nextLine|nextDouble)\b/.test(text)
  ) {
    return 'Java';
  }
  if (/\bpython\b/i.test(text) || /\bdef\s+\w+\s*\(/.test(text) || /\blist\[int\]\b/.test(text) || /\bprint\s*\(/.test(text)) {
    return 'Python';
  }
  if (/\btypescript\b/i.test(text)) return 'TypeScript';
  if (/\bjavascript\b/i.test(text) || /\bfunction\s+\w+\s*\(/.test(text) || /\bconsole\.log\b/.test(text)) return 'JavaScript';
  if (/\bc\+\+\b|\bvector<\s*int\s*>|#include\s*</i.test(text)) return 'C++';
  if (/\bgolang\b|\bfunc\s+\w+\s*\(/i.test(text)) return 'Go';
  if (/\bsql\b|\bSELECT\b.+\bFROM\b/i.test(text)) return 'SQL';
  return defaultLanguage;
}

export function deriveShortTitle(text: string, qType: ScreenQuestionType): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return 'Screen Question';

  let first = lines[0]
    .replace(/^(?:Q(?:uestion)?\s*#?\s*\d+|Problem\s*#?\s*\d+|\d+\s*[.)])\s*/i, '')
    .trim();

  // Well-known problem recognition for cleaner concise title
  if (/two numbers.*sum.*target|nums.*target.*return indices/i.test(text)) {
    return 'Two Sum';
  }
  if (first.length > 58) {
    first = first.slice(0, 55).replace(/\s+\S*$/, '') + '...';
  }
  if (first.length >= 6) return first;

  switch (qType) {
    case 'coding': return 'Coding Problem';
    case 'aptitude': return 'Aptitude / Reasoning';
    case 'mcq': return 'Multiple Choice Question';
    case 'comparison': return 'Technical Comparison';
    default: return 'Interview Question';
  }
}

export function detectClipping(
  text: string,
  qType: ScreenQuestionType,
  confidence: number
): { isClipped: boolean; reason?: string } {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 12) {
    return { isClipped: true, reason: 'Captured text is too short or unreadable.' };
  }

  if (confidence > 0 && confidence < 42) {
    return {
      isClipped: true,
      reason: `Low OCR confidence (${Math.round(confidence)}%). Inspect text or capture again more clearly.`
    };
  }

  // Trailing ellipsis / cut-off indicators
  if (/(?:\.\.\.|…)\s*$/.test(trimmed)) {
    return {
      isClipped: true,
      reason: 'Question ends with ellipsis (...) and appears truncated.'
    };
  }

  // Ends abruptly mid-clause on a preposition/conjunction/operator
  if (/\b(?:and|or|but|with|where|when|if|such that|equals?|returns?|from|of|the|a|an)\s*$/i.test(trimmed)) {
    return {
      isClipped: true,
      reason: 'Question ends mid-sentence without completion.'
    };
  }

  // Empty trailing section header like "Output:" or "Constraints:" or "Example:"
  if (/(?:Constraints?|Example\s*\d*|Input|Output)\s*:\s*$/i.test(trimmed)) {
    return {
      isClipped: true,
      reason: 'A required section (Example/Constraints/Output) appears clipped after its header.'
    };
  }

  // MCQ missing options check: e.g. sees A) and B) but missing C)/D) or ends on "D)" with empty option text
  if (qType === 'mcq') {
    const hasA = /(?:^|\s)\(?A[).]/m.test(trimmed);
    const hasB = /(?:^|\s)\(?B[).]/m.test(trimmed);
    const hasC = /(?:^|\s)\(?C[).]/m.test(trimmed);
    const emptyTrailingOpt = /(?:^|\s)\(?[A-D][).]\s*$/m.test(trimmed);
    if (emptyTrailingOpt || (hasA && !hasB) || (hasB && !hasC && !/\btrue\b/i.test(trimmed))) {
      return {
        isClipped: true,
        reason: 'One or more MCQ options appear clipped or empty.'
      };
    }
  }

  return { isClipped: false };
}

export function detectVisualDependency(text: string): {
  hasVisualDependency: boolean;
  reason?: string;
} {
  const patterns: Array<{ rx: RegExp; reason: string }> = [
    {
      rx: /\b(?:in the figure|given figure|following figure|figure\s*(?:below|above|\d+)|shown in the diagram|refer to the diagram|diagram\s*(?:below|above)|flowchart\s*(?:below|above))\b/i,
      reason: 'Question references a visual figure or diagram whose layout/labels may not appear in OCR text.'
    },
    {
      rx: /\b(?:bar\s+graph|pie\s+chart|line\s+graph|histogram|venn\s+diagram|scatter\s+plot|according to the (?:chart|graph|diagram)|shaded region|circuit\s*(?:below|diagram))\b/i,
      reason: 'Question depends on a chart, graph, Venn diagram, or visual geometry.'
    },
    {
      rx: /\b(?:refer to the table|table\s*(?:below|above)|following table)\b/i,
      reason: 'Question references a visual table; verify all rows and columns were captured completely.'
    },
    {
      rx: /[□■]{2,}/,
      reason: 'Screen text contains unrecognized glyphs/symbols (possibly complex math equations).'
    }
  ];

  for (const p of patterns) {
    if (p.rx.test(text)) {
      return { hasVisualDependency: true, reason: p.reason };
    }
  }
  return { hasVisualDependency: false };
}

function hasSubparts(text: string): boolean {
  const subpartMatches = text.match(/(?:^|\n)\s*(?:\([a-c]\)|Part\s+[A-C1-3]|Subpart|\([ivx]{1,3}\))\s+\S/gi) || [];
  // Require at least 2 subparts (and not uppercase MCQ options A)/B)/C)/D))
  const hasUppercaseMcq = /(?:^|\n)\s*[A-D]\)\s+[\s\S]+\n\s*[B-D]\)\s+/m.test(text);
  return !hasUppercaseMcq && subpartMatches.length >= 2;
}

/**
 * Extracts structured questions from OCR lines or raw screen text.
 */
export function extractScreenQuestions(input: ExtractionInput): ScreenExtractionOutput {
  const { mainLines, sidebarLines, filteredNoiseCount: spatialNoise } = reconstructLinesWithSpatialRegions(input);
  const { blocks, discardedNoise: segmentNoise } = segmentQuestionBlocks(mainLines);

  const avgConfidence =
    input.lines && input.lines.length > 0
      ? input.lines.reduce((s, l) => s + (l.confidence ?? 85), 0) / input.lines.length
      : 85;

  const candidates: ExtractedScreenQuestion[] = blocks.map((block, idx) => {
    const cleanBlock = block.trim();
    const qType = classifyScreenQuestionType(cleanBlock);
    const lang = qType === 'coding' ? detectProgrammingLanguage(cleanBlock, input.defaultLanguage) : undefined;
    const clip = detectClipping(cleanBlock, qType, avgConfidence);
    const visual = detectVisualDependency(cleanBlock);
    const shortTitle = deriveShortTitle(cleanBlock, qType);
    const oneLine = cleanBlock.replace(/\s+/g, ' ').trim();
    const preview = oneLine.length > 130 ? oneLine.slice(0, 127) + '...' : oneLine;

    return {
      id: `sq_${idx + 1}`,
      shortTitle,
      questionType: qType,
      programmingLanguage: lang,
      fullText: cleanBlock,
      preview,
      hasSubparts: hasSubparts(cleanBlock),
      isClipped: clip.isClipped,
      clippingReason: clip.reason,
      hasVisualDependency: visual.hasVisualDependency,
      visualDependencyReason: visual.reason,
      confidence: Math.round(avgConfidence),
      region: 'main'
    };
  });

  // Require manual selection whenever >= 2 independent questions appear in the main area
  const requiresSelection = candidates.length >= 2;
  const selectedCandidate = candidates.length === 1 ? candidates[0] : null;

  const warnings: string[] = [];
  if (sidebarLines.length > 0) {
    warnings.push(`Ignored ${sidebarLines.length} sidebar/navigation line(s).`);
  }
  if (selectedCandidate?.isClipped && selectedCandidate.clippingReason) {
    warnings.push(selectedCandidate.clippingReason);
  }
  if (selectedCandidate?.hasVisualDependency && selectedCandidate.visualDependencyReason) {
    warnings.push(selectedCandidate.visualDependencyReason);
  }

  return {
    cleanedFullText: mainLines.join('\n').trim(),
    candidates,
    selectedCandidate,
    requiresSelection,
    warnings,
    filteredNoiseCount: spatialNoise + segmentNoise + sidebarLines.length
  };
}

/**
 * Compares a newly captured question against the active screen task to avoid
 * redundant regeneration on repeated captures while supporting overlapping scrolled
 * captures (e.g. Capture 1 + Capture 2 of the same problem).
 */
export function compareAndMergeScreenCapture(
  activeTask: Pick<ScreenTaskState, 'selectedQuestion' | 'shortTitle'> | null | undefined,
  newQuestionText: string
): CaptureRelation {
  if (!activeTask || !activeTask.selectedQuestion.trim()) {
    return { kind: 'none' };
  }

  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const prevNorm = normalize(activeTask.selectedQuestion);
  const nextNorm = normalize(newQuestionText);

  if (!nextNorm) return { kind: 'none' };

  if (prevNorm === nextNorm || prevNorm.includes(nextNorm)) {
    return {
      kind: 'identical',
      reason: 'Same question captured again; preserving active task without redundant regeneration.'
    };
  }

  // Check line-level overlap between suffix of prev and prefix of next (e.g., scrolled Capture 1 + Capture 2)
  const prevLines = activeTask.selectedQuestion.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nextLines = newQuestionText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (let overlapLen = Math.min(prevLines.length, nextLines.length); overlapLen >= 1; overlapLen--) {
    const prevSuffix = prevLines.slice(prevLines.length - overlapLen).map(normalize).join(' ');
    const nextPrefix = nextLines.slice(0, overlapLen).map(normalize).join(' ');
    if (prevSuffix === nextPrefix && prevSuffix.length >= 16) {
      const appended = nextLines.slice(overlapLen).join('\n');
      const mergedText = appended
        ? `${activeTask.selectedQuestion.trim()}\n${appended}`
        : activeTask.selectedQuestion.trim();
      return {
        kind: 'continuation_overlap',
        mergedText,
        reason: 'Detected scrolled continuation with overlapping lines; merged cleanly with active question.'
      };
    }
  }

  // Also check if new capture contains substantial prefix + adds Examples/Constraints
  if (nextNorm.includes(prevNorm) && nextNorm.length > prevNorm.length + 10) {
    return {
      kind: 'continuation_overlap',
      mergedText: newQuestionText.trim(),
      reason: 'New capture expands existing question with additional constraints or examples.'
    };
  }

  return {
    kind: 'different',
    reason: 'New capture contains a different question.'
  };
}

export interface CaptureTextEntry {
  id: string;
  extractedText: string;
  lines?: ScreenOcrLine[];
  width?: number;
  height?: number;
}

export interface CombinedCapturesResult {
  combinedText: string;
  shortTitle: string;
  questionType: ScreenQuestionType;
  programmingLanguage?: string;
  candidates: ExtractedScreenQuestion[];
  requiresSelection: boolean;
  warnings: string[];
  conflicts: string[];
  isClipped: boolean;
  hasVisualDependency: boolean;
  starterCodePresent: boolean;
  captureBreakdown: Array<{ id: string; index: number; isStarterCode: boolean; cleanedText: string }>;
}

function isStarterCodeCapture(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const codeIndicators = [
    /\bclass\s+Solution\b/,
    /\bpublic\s+(?:static\s+)?(?:int|boolean|void|String|List|double|long)[\[\]<>]*\s+\w+\s*\(/,
    /\bdef\s+\w+\s*\([^)]*\)\s*(?:->|:)/,
    /\bfunction\s+\w+\s*\(/,
    /\bconst\s+\w+\s*=\s*\([^)]*\)\s*=>/,
    /\/\/\s*(?:your\s+code\s+here|write\s+your\s+code|TODO|complete\s+this)/i,
    /#\s*(?:your\s+code\s+here|write\s+your\s+code|TODO)/i,
    /#include\s*</
  ];
  return codeIndicators.some((rx) => rx.test(trimmed));
}

function extractStarterSignatures(text: string): Array<{ lang: string; funcName: string; raw: string }> {
  const sigs: Array<{ lang: string; funcName: string; raw: string }> = [];
  const lines = text.split(/\r?\n/);
  for (const ln of lines) {
    const javaMatch = ln.match(/\b(?:public|private|protected)\s+(?:static\s+)?[\w<>[\]]+\s+(\w+)\s*\([^)]*\)/);
    if (javaMatch && javaMatch[1] !== 'class') {
      sigs.push({ lang: 'Java', funcName: javaMatch[1], raw: ln.trim() });
    }
    const pyMatch = ln.match(/^\s*def\s+(\w+)\s*\([^)]*\)/);
    if (pyMatch) {
      sigs.push({ lang: 'Python', funcName: pyMatch[1], raw: ln.trim() });
    }
    const jsMatch = ln.match(/\bfunction\s+(\w+)\s*\([^)]*\)/);
    if (jsMatch) {
      sigs.push({ lang: 'JavaScript', funcName: jsMatch[1], raw: ln.trim() });
    }
  }
  return sigs;
}

function extractConstraintBounds(text: string): Map<string, Set<string>> {
  const bounds = new Map<string, Set<string>>();
  // Match expressions like "nums.length <= 10^4" or "1 <= n <= 10^5"
  const upperRx = /\b([a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:<=|<)\s*(\d+(?:\^\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = upperRx.exec(text)) !== null) {
    const variable = m[1].toLowerCase();
    const val = m[2];
    if (!bounds.has(variable)) bounds.set(variable, new Set());
    bounds.get(variable)!.add(`<=${val}`);
  }
  return bounds;
}

/**
 * Combines an ordered list of region captures (Capture 1 -> Capture 2 -> Capture 3)
 * belonging to the Read Screen task:
 * - Deduplicates overlapping suffix/prefix boundary lines without dropping distinct examples.
 * - Preserves starter code blocks separately with source capture attribution.
 * - Detects multiple independent problems across captures vs portions of one problem.
 * - Flags conflicting constraints, conflicting starter code versions, and missing starter code.
 */
export function combineScreenCaptures(
  captures: CaptureTextEntry[],
  defaultLanguage?: string
): CombinedCapturesResult {
  const captureBreakdown: Array<{ id: string; index: number; isStarterCode: boolean; cleanedText: string }> = [];
  const warnings: string[] = [];
  const conflicts: string[] = [];

  for (let i = 0; i < captures.length; i++) {
    const cap = captures[i];
    const extracted = extractScreenQuestions({
      rawText: cap.extractedText || '',
      lines: cap.lines,
      screenWidth: cap.width,
      screenHeight: cap.height,
      defaultLanguage
    });
    const cleanedText = extracted.cleanedFullText || (cap.extractedText || '').trim();
    const isCode = isStarterCodeCapture(cleanedText);
    captureBreakdown.push({
      id: cap.id,
      index: i + 1,
      isStarterCode: isCode,
      cleanedText
    });
  }

  // Merge non-empty captures in explicit Capture 1 -> Capture 2 -> Capture 3 order
  const nonEmpty = captureBreakdown.filter((c) => c.cleanedText.trim().length > 0);
  if (nonEmpty.length === 0) {
    return {
      combinedText: '',
      shortTitle: 'Screen Capture',
      questionType: 'technical_interview',
      programmingLanguage: defaultLanguage,
      candidates: [],
      requiresSelection: false,
      warnings: ['Captured region(s) contained no readable text. Inspect/Edit or recapture cleanly.'],
      conflicts: [],
      isClipped: true,
      hasVisualDependency: false,
      starterCodePresent: false,
      captureBreakdown
    };
  }

  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const proseSegments: string[] = [];
  const starterCodeSegments: Array<{ captureIndex: number; code: string }> = [];

  const appendWithBoundaryDedup = (existingList: string[], nextBlock: string) => {
    if (existingList.length === 0) {
      existingList.push(nextBlock);
      return;
    }
    const prevAllLines = existingList.join('\n').split(/\r?\n/).map((l) => l.trimEnd());
    const prevNonEmpty = prevAllLines.filter((l) => l.trim().length > 0);
    const nextLines = nextBlock.split(/\r?\n/).map((l) => l.trimEnd());
    const nextNonEmpty = nextLines.filter((l) => l.trim().length > 0);

    let matchedCount = 0;
    for (let k = Math.min(prevNonEmpty.length, nextNonEmpty.length); k >= 1; k--) {
      const prevTail = prevNonEmpty.slice(prevNonEmpty.length - k).map(normalize).join('\n');
      const nextHead = nextNonEmpty.slice(0, k).map(normalize).join('\n');
      if (prevTail === nextHead && prevTail.length >= 12) {
        matchedCount = k;
        break;
      }
    }

    if (matchedCount > 0) {
      // Remove the matched overlapping prefix non-empty lines from nextLines
      let skipped = 0;
      const remainder: string[] = [];
      for (const ln of nextLines) {
        if (skipped < matchedCount && ln.trim().length > 0) {
          skipped++;
          continue;
        }
        if (skipped >= matchedCount || remainder.length > 0) {
          remainder.push(ln);
        }
      }
      const remText = remainder.join('\n').trim();
      if (remText) {
        existingList.push(remText);
      }
    } else {
      existingList.push(nextBlock);
    }
  };

  for (const item of nonEmpty) {
    if (item.isStarterCode && proseSegments.length > 0) {
      // Keep starter code clearly attributed instead of concatenating unrelated code fragments blindly
      starterCodeSegments.push({ captureIndex: item.index, code: item.cleanedText });
    } else if (item.isStarterCode) {
      starterCodeSegments.push({ captureIndex: item.index, code: item.cleanedText });
    } else {
      appendWithBoundaryDedup(proseSegments, item.cleanedText);
    }
  }

  // Build combined text preserving capture order & starter code blocks
  const parts: string[] = [];
  if (proseSegments.length > 0) {
    parts.push(proseSegments.join('\n\n'));
  }
  for (const sc of starterCodeSegments) {
    parts.push(`[Starter Code — Capture ${sc.captureIndex}]\n${sc.code}`);
  }
  const combinedText = parts.join('\n\n').trim();

  // Check for conflicting starter code versions across captures
  const allSigs: Array<{ captureIndex: number; lang: string; funcName: string; raw: string }> = [];
  for (const item of nonEmpty) {
    const sigs = extractStarterSignatures(item.cleanedText);
    for (const s of sigs) {
      allSigs.push({ captureIndex: item.index, ...s });
    }
  }
  if (allSigs.length >= 2) {
    const langs = Array.from(new Set(allSigs.map((s) => s.lang)));
    const names = Array.from(new Set(allSigs.map((s) => s.funcName)));
    if (langs.length >= 2) {
      conflicts.push(
        `Conflicting starter-code languages across captures (${langs.join(' vs ')}). Remove or replace the unwanted capture.`
      );
    } else if (names.length >= 2) {
      conflicts.push(
        `Multiple distinct starter function signatures detected (${names.join(' vs ')}). Verify whether captures belong to the same problem.`
      );
    }
  }

  // Check for conflicting numeric constraints on the same variable across separate captures
  if (nonEmpty.length >= 2) {
    const perCaptureBounds = nonEmpty.map((c) => ({ index: c.index, map: extractConstraintBounds(c.cleanedText) }));
    const combinedVars = new Map<string, Set<string>>();
    for (const entry of perCaptureBounds) {
      for (const [k, vals] of entry.map.entries()) {
        if (!combinedVars.has(k)) combinedVars.set(k, new Set());
        vals.forEach((v) => combinedVars.get(k)!.add(v));
      }
    }
    for (const [varName, vals] of combinedVars.entries()) {
      if (vals.size >= 2) {
        conflicts.push(
          `Conflicting constraint bounds for "${varName}" (${Array.from(vals).join(' vs ')}). Please clarify or remove the outdated capture.`
        );
      }
    }
  }

  // Check if captures ask to modify/complete starter code when starter code is missing or truncated
  const asksForStarterCode = /\b(?:complete the (?:function|code|method|class|program)|fill in the|starter code|given code|following (?:function|code|program)|modify the (?:code|function))\b/i.test(combinedText);
  const starterCodePresent = starterCodeSegments.length > 0 || allSigs.length > 0;
  if (asksForStarterCode && !starterCodePresent) {
    warnings.push(
      'This problem asks to complete or modify starter code, but no starter code was captured. Use "Add Capture" to capture the starter code or paste it via Inspect/Edit.'
    );
  }

  // Run question extraction on prose/combined text to check multiple independent problems & clipping/visual checks
  // Evaluate prose first if starter code is present so starter code isn't misclassified as a second separate problem
  const analysisTarget = proseSegments.length > 0 ? proseSegments.join('\n\n') : combinedText;
  const fullAnalysis = extractScreenQuestions({
    rawText: analysisTarget,
    defaultLanguage
  });

  const qType = starterCodePresent
    ? 'coding'
    : (fullAnalysis.selectedCandidate?.questionType || classifyScreenQuestionType(combinedText));
  const lang = qType === 'coding' ? detectProgrammingLanguage(combinedText, defaultLanguage) : undefined;
  const shortTitle = fullAnalysis.selectedCandidate?.shortTitle || deriveShortTitle(combinedText, qType);
  const clip = detectClipping(combinedText, qType, 90);
  const visual = detectVisualDependency(combinedText);

  // Multiple captures default to being portions of ONE scrolled problem (statement + constraints/examples + starter code).
  // Coding problems with multiple captures are ALWAYS combined into one solution context without blocking generation.
  // Only split into multiple independent questions if distinct captures contain clearly separate full problems
  // (e.g. explicit "Question 1: ..." and "Question 2: ..."), NEVER for continuations, format lists, or coding problem fragments.
  let requiresSelection = false;
  let candidates: ExtractedScreenQuestion[] = [];

  if (qType === 'coding' || starterCodePresent) {
    requiresSelection = false;
    candidates = [];
  } else if (nonEmpty.length === 1) {
    requiresSelection = fullAnalysis.requiresSelection;
    candidates = fullAnalysis.candidates;
  } else {
    const independentStems: ExtractedScreenQuestion[] = [];
    for (const item of nonEmpty) {
      if (item.isStarterCode) continue;
      const cleaned = item.cleanedText.trim();
      const isScrolledContinuation =
        /^(?:Constraints?:|Example\s*\d*:|Input:|Output:|Explanation:|Follow[- ]?up:|Note:|Hints?:|Your task:|Subtask|Sample\s+(?:Input|Output)|You may assume|You may not|Return\s)/i.test(
          cleaned
        ) ||
        /\b(?:input\s+format|output\s+format|stdin|stdout|read\s+an?\s+(?:integer|double|string))\b/i.test(cleaned) ||
        (classifyScreenQuestionType(cleaned) === 'coding' && !/^(?:Problem|Question|Q)\s*#?\s*\d+/i.test(cleaned) && independentStems.length > 0 && !/^\d+\.\s+[A-Z]/.test(cleaned));

      if (isScrolledContinuation) continue;

      const single = extractScreenQuestions({ rawText: cleaned, defaultLanguage });
      for (const cand of single.candidates) {
        const isBulletOrSpec =
          /^(?:\d+\s*[.)]\s+)?(?:(?:on\s+the\s+|the\s+)?(?:first|second|third|fourth|next|last)\s+line|line\s+contains|print\s+\w+|followed\s+by|read\s+from\s+stdin|stdin|stdout|input\s+format|output\s+format|constraints?|example|sample|note:|hint:)/i.test(cand.fullText);
        const looksStandaloneProblem =
          !isBulletOrSpec &&
          /^(?:Q(?:uestion)?\s*#?\s*\d+|Problem\s*#?\s*\d+)\s*(?:[.:)—-]|\s)/i.test(cand.fullText) &&
          cand.fullText.length >= 28;
        if (looksStandaloneProblem) {
          independentStems.push({ ...cand, id: `${item.id}_${cand.id}` });
        }
      }
    }

    if (independentStems.length >= 2) {
      const distinctTitles = new Set(independentStems.map((s) => s.shortTitle.toLowerCase()));
      // Require genuinely different titled/stemmed problems across captures before blocking generation
      if (distinctTitles.size >= 2) {
        requiresSelection = true;
        candidates = independentStems;
      }
    }
  }

  if (clip.isClipped && clip.reason) {
    warnings.push(clip.reason);
  }
  if (visual.hasVisualDependency && visual.reason) {
    warnings.push(visual.reason);
  }

  return {
    combinedText,
    shortTitle,
    questionType: qType,
    programmingLanguage: lang,
    candidates,
    requiresSelection,
    warnings,
    conflicts,
    isClipped: clip.isClipped,
    hasVisualDependency: visual.hasVisualDependency,
    starterCodePresent,
    captureBreakdown
  };
}
