/**
 * Generates reports/AI-USAGE.docx from the content of AI-USAGE.md
 * Run from repo root:  node scripts/generate-ai-usage-docx.js
 */

'use strict';

const path = require('path');
const fs   = require('fs');

const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  HeadingLevel, AlignmentType, WidthType, BorderStyle,
  ShadingType, convertInchesToTwip, Header, Footer,
  PageNumber, NumberFormat, UnderlineType,
} = require(path.resolve(__dirname, '..', 'backend', 'node_modules', 'docx'));

// ─── colour palette ───────────────────────────────────────────────────────────
const C = {
  darkBlue : '1F3864',
  midBlue  : '2E75B6',
  lightBlue: 'DEEAF1',
  accent   : '2E75B6',
  white    : 'FFFFFF',
  black    : '1F2328',
  muted    : '57606A',
  codeBg   : 'F6F8FA',
  codeBorder:'D1D5DB',
  rowAlt   : 'F7F8FA',
  green    : '166534',
  greenBg  : 'DCFCE7',
  amber    : '92400E',
  amberBg  : 'FEF3C7',
  red      : '991B1B',
  redBg    : 'FEE2E2',
};

// ─── helpers ──────────────────────────────────────────────────────────────────

function pt(n) { return n * 2; } // half-points → Word units

function solidBorder(color = C.midBlue, sz = 4) {
  return { style: BorderStyle.SINGLE, size: sz, color };
}

function noBorder() {
  return { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
}

/** Thin all-sides border for normal table cells */
function thinBorder(color = 'D1D5DB') {
  return { style: BorderStyle.SINGLE, size: 2, color };
}

/** Plain paragraph spacer */
function spacer(before = 80, after = 80) {
  return new Paragraph({ spacing: { before, after } });
}

/** Horizontal rule */
function hRule() {
  return new Paragraph({
    border: { bottom: solidBorder(C.midBlue, 6) },
    spacing: { before: 80, after: 80 },
  });
}

/** Cover-page title run */
function coverTitle(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 400, after: 120 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: pt(28),
        color: C.white,
        font: 'Calibri',
      }),
    ],
  });
}

/** Cover-page subtitle run */
function coverSub(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 40, after: 40 },
    children: [
      new TextRun({
        text,
        size: pt(13),
        color: 'BDD7EE',
        font: 'Calibri',
        italics: true,
      }),
    ],
  });
}

/** Section heading (H1) */
function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 320, after: 120 },
    shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
    indent: { left: convertInchesToTwip(0.1), right: convertInchesToTwip(0.1) },
    children: [
      new TextRun({
        text,
        bold: true,
        size: pt(14),
        color: C.white,
        font: 'Calibri',
      }),
    ],
  });
}

/** Sub-section heading (H2) */
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 200, after: 80 },
    border: { bottom: solidBorder(C.midBlue, 4) },
    children: [
      new TextRun({
        text,
        bold: true,
        size: pt(13),
        color: C.midBlue,
        font: 'Calibri',
      }),
    ],
  });
}

/** Normal body paragraph */
function body(text, opts = {}) {
  return new Paragraph({
    spacing: { before: 60, after: 60 },
    children: [
      new TextRun({
        text,
        size: pt(11),
        color: opts.color || C.black,
        bold: opts.bold || false,
        italics: opts.italic || false,
        font: 'Calibri',
      }),
    ],
  });
}

/** Inline-code styled paragraph (monospace, shaded) */
function codePara(text) {
  return new Paragraph({
    spacing: { before: 40, after: 40 },
    indent: { left: convertInchesToTwip(0.2), right: convertInchesToTwip(0.2) },
    shading: { type: ShadingType.SOLID, color: C.codeBg, fill: C.codeBg },
    border: {
      left: solidBorder(C.codeBorder, 8),
      top: { style: BorderStyle.SINGLE, size: 1, color: C.codeBorder },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: C.codeBorder },
      right: { style: BorderStyle.SINGLE, size: 1, color: C.codeBorder },
    },
    children: [
      new TextRun({
        text,
        size: pt(10),
        color: '24292E',
        font: 'Consolas',
      }),
    ],
  });
}

/** Bullet point */
function bullet(text, level = 0) {
  return new Paragraph({
    bullet: { level },
    spacing: { before: 40, after: 40 },
    indent: { left: convertInchesToTwip(0.35 + level * 0.25), hanging: convertInchesToTwip(0.2) },
    children: [
      new TextRun({
        text,
        size: pt(11),
        color: C.black,
        font: 'Calibri',
      }),
    ],
  });
}

/** Key–value label + value inline */
function kvLine(label, value) {
  return new Paragraph({
    spacing: { before: 50, after: 50 },
    children: [
      new TextRun({ text: `${label}: `, bold: true, size: pt(11), color: C.darkBlue, font: 'Calibri' }),
      new TextRun({ text: value, size: pt(11), color: C.black, font: 'Calibri' }),
    ],
  });
}

/** Info-box paragraph (light blue background) */
function infoBox(text) {
  return new Paragraph({
    spacing: { before: 80, after: 80 },
    indent: { left: convertInchesToTwip(0.15), right: convertInchesToTwip(0.15) },
    shading: { type: ShadingType.SOLID, color: C.lightBlue, fill: C.lightBlue },
    border: { left: solidBorder(C.midBlue, 10) },
    children: [
      new TextRun({ text, size: pt(11), color: C.darkBlue, italics: true, font: 'Calibri' }),
    ],
  });
}

/** Build a styled table with a header row */
function makeTable(headers, rows, colWidths) {
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);

  const headerCells = headers.map((h, i) => new TableCell({
    width: { size: colWidths[i], type: WidthType.DXA },
    shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
    borders: {
      top: solidBorder(C.darkBlue), bottom: solidBorder(C.midBlue, 6),
      left: noBorder(), right: noBorder(),
    },
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    children: [new Paragraph({
      children: [new TextRun({ text: h, bold: true, size: pt(10.5), color: C.white, font: 'Calibri' })],
    })],
  }));

  const dataRows = rows.map((row, rowIdx) => {
    const isAlt = rowIdx % 2 === 1;
    const cells = row.map((cell, i) => new TableCell({
      width: { size: colWidths[i], type: WidthType.DXA },
      shading: isAlt
        ? { type: ShadingType.SOLID, color: C.rowAlt, fill: C.rowAlt }
        : { type: ShadingType.SOLID, color: C.white, fill: C.white },
      borders: {
        top: thinBorder(), bottom: thinBorder(),
        left: noBorder(), right: noBorder(),
      },
      margins: { top: 60, bottom: 60, left: 120, right: 120 },
      children: [new Paragraph({
        children: [new TextRun({ text: String(cell), size: pt(10.5), color: C.black, font: 'Calibri' })],
      })],
    }));
    return new TableRow({ children: cells });
  });

  return new Table({
    width: { size: totalWidth, type: WidthType.DXA },
    rows: [new TableRow({ children: headerCells, tableHeader: true }), ...dataRows],
    borders: {
      insideH: thinBorder(), insideV: noBorder(),
      top: solidBorder(C.darkBlue, 6), bottom: solidBorder(C.midBlue, 4),
      left: noBorder(), right: noBorder(),
    },
  });
}

// ─── cover page ───────────────────────────────────────────────────────────────

function coverPage() {
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  return [
    new Paragraph({
      spacing: { before: 0, after: 0 },
      shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
      children: [new TextRun({ text: '', size: pt(4) })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 800, after: 40 },
      shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
      children: [new TextRun({ text: 'QA CoE', size: pt(12), color: 'BDD7EE', font: 'Calibri', bold: true })],
    }),
    coverTitle('AI Usage Reference'),
    coverTitle('Sign-Off Generator'),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 80, after: 40 },
      shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
      children: [new TextRun({ text: '─────────────────────────────', size: pt(11), color: '4472C4' })],
    }),
    coverSub('LLM Provider · Token Usage · Active AI Integration Points'),
    coverSub(`Generated: ${today}`),
    new Paragraph({
      spacing: { before: 600, after: 0 },
      shading: { type: ShadingType.SOLID, color: C.darkBlue, fill: C.darkBlue },
      children: [new TextRun({ text: '', size: pt(4) })],
    }),
    // page break after cover
    new Paragraph({ pageBreakBefore: true, children: [] }),
  ];
}

// ─── section 1 ───────────────────────────────────────────────────────────────

function section1() {
  return [
    h1('1. LLM Provider & Access'),
    spacer(60, 60),
    makeTable(
      ['Property', 'Value'],
      [
        ['Provider',          'GitHub Models API (Azure-hosted OpenAI via GitHub)'],
        ['Endpoint (baseURL)','https://models.inference.ai.azure.com'],
        ['Authentication',    'GitHub Personal Access Token (GITHUB_COPILOT_PAT env var)\nRequires a GitHub Copilot license'],
        ['SDK',               'openai npm package v4 — OpenAI-compatible, pointed at GitHub Models gateway'],
        ['Primary model',     'gpt-4o  (configurable via COPILOT_MODEL env var)'],
        ['Fallback model',    'gpt-4o-mini  (configurable via AI_FALLBACK_MODELS env var, comma-separated)'],
        ['Source file',       'backend/src/services/aiService.ts  ·  lines 11–24'],
      ],
      [2600, 6600]
    ),
  ];
}

// ─── section 2 ───────────────────────────────────────────────────────────────

function section2() {
  return [
    h1('2. Retry & Resilience Configuration'),
    spacer(60, 60),
    makeTable(
      ['Setting', 'Default', 'Env var override'],
      [
        ['Max retries per AI call',    '3',      'AI_QUESTION_RETRIES'],
        ['Base retry delay',           '600 ms', 'AI_RETRY_BASE_DELAY_MS'],
        ['Retry strategy',             'Exponential back-off with jitter:\nmin(5000, baseDelay × 2^(attempt-1))', '—'],
        ['Model fallback',             'On transient failure, switches to next model\nin AI_FALLBACK_MODELS list', 'AI_FALLBACK_MODELS'],
        ['Transient error codes',      'HTTP 408, 409, 425, 429, 500, 502, 503, 504\n+ ECONNRESET, ETIMEDOUT, network errors', '—'],
      ],
      [3200, 4200, 1800]
    ),
    spacer(80),
    infoBox('All AI calls gracefully degrade to a deterministic rule-based fallback if the LLM is unavailable — the application never hard-fails due to an AI error.'),
  ];
}

// ─── section 3 ───────────────────────────────────────────────────────────────

function section3() {
  return [
    h1('3. Token Usage'),
    spacer(60),
    body('No explicit max_tokens limit is set in any call. The GitHub Models API applies its own default context window limits per model.'),
    spacer(80),
    h2('3.1  Model Context Windows'),
    spacer(40),
    makeTable(
      ['Model', 'Context window', 'Typical output tokens per call'],
      [
        ['gpt-4o',      '128,000 tokens', '~300–800  (questions / checklist / narratives)'],
        ['gpt-4o-mini', '128,000 tokens', '~200–500  (fallback)'],
      ],
      [2200, 2400, 4600]
    ),
    spacer(80),
    h2('3.2  Estimated Tokens per User Action'),
    spacer(40),
    makeTable(
      ['AI Use Case', 'Approx. prompt tokens', 'Approx. output tokens', 'Total est. per call'],
      [
        ['Question generation',      '~600–900',  '~400–700', '~1,000–1,600'],
        ['Structured draft payload', '~400–700',  '~500–900', '~900–1,600'],
        ['Narrative refinement',     '~500–800',  '~300–600', '~800–1,400'],
        ['Resubmission checklist',   '~200–400',  '~150–300', '~350–700'],
      ],
      [3000, 1900, 1900, 2400]
    ),
    spacer(60),
    infoBox('These are estimates. Actual token counts vary with Jira story size, number of linked test cases, and length of user-provided narrative content.'),
  ];
}

// ─── section 4 ───────────────────────────────────────────────────────────────

function aiUsageBlock(number, title, route, fn, calledFrom, description, model, temperature, fallback, extraBullets) {
  const items = [
    h2(`4.${number}  ${title}`),
    spacer(40),
    kvLine('Route',       route),
    kvLine('Function',    fn),
    kvLine('Called from', calledFrom),
    spacer(40),
    body(description),
    spacer(60),
    body('Model Call Configuration', { bold: true }),
    codePara(`model:       ${model}`),
    codePara(`temperature: ${temperature}`),
    codePara('max_tokens:  (not set — model default applies)'),
    spacer(40),
  ];

  if (extraBullets && extraBullets.length) {
    items.push(body('Fields refined by AI:', { bold: true }));
    extraBullets.forEach(b => items.push(bullet(b)));
    items.push(spacer(40));
  }

  items.push(body('Fallback (no AI / AI fails):', { bold: true }));
  items.push(body(fallback, { color: C.muted }));
  items.push(hRule());

  return items;
}

function section4() {
  return [
    h1('4. Active AI Usage Points'),
    spacer(60),
    ...aiUsageBlock(
      1,
      'Dynamic Question Generation',
      'POST /api/signoff/generate-questions',
      'generateQuestions(jiraData)  →  aiService.ts:548',
      'signoff.ts:266',
      'After Jira data is fetched, the AI analyses which sign-off template fields are still missing and generates context-aware, targeted questions for the user to answer. Questions include field type hints (text, select, multiselect, textarea) and options where applicable.',
      "process.env.COPILOT_MODEL || 'gpt-4o'",
      '0.3',
      "generateFallbackQuestions() — a hardcoded rule-based question set covering all mandatory fields. Returns questions with meta.source = 'fallback'.",
      null
    ),
    ...aiUsageBlock(
      2,
      'Structured Sign-Off Draft Generation',
      'POST /api/signoff/generate-draft',
      'generateStructuredSignoffPayload(jiraData, existingAnswers)  →  aiService.ts:1249',
      'signoff.ts:286',
      'Given Jira data and any answers already collected from the user, the AI generates a complete, validated JSON payload for the sign-off document. This pre-fills all fields so the user can review and adjust before submission.',
      "process.env.COPILOT_MODEL || 'gpt-4o'",
      '0.2',
      'Returns the deterministic buildBaseDraftFromJira() baseline — fields derived directly from Jira data with no AI enrichment.',
      null
    ),
    ...aiUsageBlock(
      3,
      'Narrative Refinement for Document Template',
      'Called internally during POST /api/signoff/generate',
      'refineNarrativesForTemplate(input, options)  →  aiService.ts:1427',
      'signoff.ts:531',
      'Before rendering the .docx template, long free-text narrative fields are passed to the AI to be compacted and reworded for clean template fit. This prevents layout overflow in the Word document. The flag preserveJiraTestCaseContent (set when a Jira story key is present) instructs the AI NOT to paraphrase test-case-level content.',
      "process.env.COPILOT_MODEL || 'gpt-4o'",
      '0.2',
      "applyNarrativeConstraints() — deterministic character/line clamping. Sets usedAI: false. The audit log records whether AI was used via the narrativeCompactionWithAI metadata field.",
      ['projectDescription', 'inScopeItems', 'outOfScopeItems', 'outstandingIssues', 'additionalComments', 'defectSummary', 'deliverablesCompleted (array)']
    ),
    ...aiUsageBlock(
      4,
      'Resubmission Update Checklist Generation',
      'Called internally during POST /api/signoff/generate  (resubmission path only)',
      'generateResubmissionUpdateChecklist(input)  →  aiService.ts:338',
      'signoff.ts:767',
      'When a previously rejected sign-off is being resubmitted, the AI reads the original rejection reason and the creator\'s resubmission notes, then generates a focused action checklist (4–6 items) that is embedded in the approval-request email. This helps approvers immediately see what was fixed.',
      "process.env.COPILOT_MODEL || 'gpt-4o'",
      '0.3',
      'buildFallbackResubmissionUpdates() — returns 4–6 hardcoded checklist items adjusted by keyword detection in the rejection reason (adds security / defect-specific items if those keywords are present). Sets usedAI: false.',
      null
    ),
  ];
}

// ─── section 5 ───────────────────────────────────────────────────────────────

function section5() {
  return [
    h1('5. Non-AI (Rule-Based) Components'),
    spacer(60),
    body('These features appear "smart" but use no LLM at all — they are pure rule/regex engines:'),
    spacer(60),
    makeTable(
      ['Component', 'File', 'What it does'],
      [
        ['Risk assessment',               'riskService.ts',                  'Scores sign-off risk (low/medium/high) from defect counts, signoff response, evidence presence'],
        ['Rejection taxonomy',            'rejectionTaxonomyService.ts',     'Classifies rejection comments into categories via regex pattern matching'],
        ['Resubmission checklist builder','resubmissionChecklistService.ts', 'Builds static checklist items based on rejection category and severity'],
        ['Narrative clamping',            'aiService.ts:1379',               'applyNarrativeConstraints() — deterministic character/line limits on text fields'],
        ['Fallback question generation',  'aiService.ts:920',                'generateFallbackQuestions() — hardcoded question set for all mandatory sign-off fields'],
      ],
      [2600, 2800, 3800]
    ),
  ];
}

// ─── section 6 ───────────────────────────────────────────────────────────────

function section6() {
  return [
    h1('6. AI On/Off Behaviour'),
    spacer(60),
    body('AI features are silently optional — if GITHUB_COPILOT_PAT is not set in .env:'),
    spacer(40),
    bullet("refineNarrativesForTemplate() returns deterministic output immediately (usedAI: false)"),
    bullet("generateResubmissionUpdateChecklist() skips the LLM call and returns rule-based items"),
    bullet("generateQuestions() catches the missing-key error and returns fallback questions"),
    spacer(60),
    infoBox('The application is fully functional without a Copilot PAT — AI only enhances output quality.'),
  ];
}

// ─── section 7 ───────────────────────────────────────────────────────────────

function section7() {
  return [
    h1('7. Audit Trail'),
    spacer(60),
    body('Every AI invocation leaves a record in the audit_events database table via auditService.ts:'),
    spacer(60),
    makeTable(
      ['Audit event', 'AI metadata captured'],
      [
        ['signoff.generated',                          'narrativeCompactionWithAI: boolean'],
        ['signoff.resubmission-checklist-generated',   'usedAI: boolean,  modelUsed: string,  itemCount: number'],
      ],
      [3800, 5400]
    ),
  ];
}

// ─── section 8 ───────────────────────────────────────────────────────────────

function section8() {
  const envLines = [
    '# GitHub Copilot PAT (required for AI features)',
    'GITHUB_COPILOT_PAT=ghp-your-token-here',
    '',
    '# Primary LLM model (default: gpt-4o)',
    'COPILOT_MODEL=gpt-4o',
    '',
    '# Fallback models if primary fails (comma-separated)',
    'AI_FALLBACK_MODELS=gpt-4o-mini',
    '',
    '# Max retry attempts per AI call (default: 3)',
    'AI_QUESTION_RETRIES=3',
    '',
    '# Base delay in ms between retries (exponential back-off)',
    'AI_RETRY_BASE_DELAY_MS=600',
  ];

  return [
    h1('8. Configuration Summary (.env keys)'),
    spacer(60),
    ...envLines.map(line => codePara(line || ' ')),
  ];
}

// ─── footer ──────────────────────────────────────────────────────────────────

function docFooter() {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        border: { top: solidBorder(C.midBlue, 4) },
        children: [
          new TextRun({ text: 'QA CoE Sign-Off Generator  ·  AI Usage Reference  ·  Page ', size: pt(9), color: C.muted, font: 'Calibri' }),
          new TextRun({ children: [PageNumber.CURRENT], size: pt(9), color: C.muted, font: 'Calibri' }),
          new TextRun({ text: ' of ', size: pt(9), color: C.muted, font: 'Calibri' }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], size: pt(9), color: C.muted, font: 'Calibri' }),
        ],
      }),
    ],
  });
}

// ─── assemble & write ────────────────────────────────────────────────────────

async function main() {
  const children = [
    ...coverPage(),
    ...section1(), spacer(120),
    ...section2(), spacer(120),
    ...section3(), spacer(120),
    ...section4(), spacer(120),
    ...section5(), spacer(120),
    ...section6(), spacer(120),
    ...section7(), spacer(120),
    ...section8(),
  ];

  const doc = new Document({
    title: 'AI Usage — QA CoE Sign-Off Generator',
    description: 'LLM provider, token usage, and AI integration points reference',
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: pt(11), color: C.black },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            margin: {
              top:    convertInchesToTwip(0.9),
              bottom: convertInchesToTwip(0.9),
              left:   convertInchesToTwip(0.9),
              right:  convertInchesToTwip(0.9),
            },
          },
        },
        footers: { default: docFooter() },
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  const reportDir = path.resolve(__dirname, '..', 'reports');
  fs.mkdirSync(reportDir, { recursive: true });
  const outPath = path.join(reportDir, 'AI-USAGE.docx');
  fs.writeFileSync(outPath, buffer);
  console.log(`✓  Written: ${outPath}`);
}

main().catch(err => { console.error(err); process.exit(1); });
