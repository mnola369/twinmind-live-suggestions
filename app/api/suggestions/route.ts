import { NextResponse } from "next/server";
import { getChatText, groqChatCompletion } from "@/lib/groq";
import {
  analyzeTranscriptContext,
  buildSignalSummary,
  type TranscriptSignalBundle
} from "@/lib/transcript-intelligence";

export const runtime = "nodejs";

const ALLOWED_KINDS = [
  "question_to_ask",
  "talking_point",
  "direct_answer",
  "fact_check",
  "clarification"
] as const;

const ALLOWED_CONFIDENCE = ["high", "medium", "low"] as const;

type AllowedKind = (typeof ALLOWED_KINDS)[number];
type AllowedConfidence = (typeof ALLOWED_CONFIDENCE)[number];

type SuggestionDraft = {
  kind: AllowedKind;
  title: string;
  preview: string;
  whyNow: string;
  anchorQuote: string;
  confidence: AllowedConfidence;
};

type LooseSuggestionDraft = Partial<SuggestionDraft> & {
  type?: string;
  summary?: string;
  explanation?: string;
  quote?: string;
};

type SuggestionEnvelope = {
  suggestions?: LooseSuggestionDraft[];
  items?: LooseSuggestionDraft[];
  results?: LooseSuggestionDraft[];
};

type SuggestionRequest = {
  apiKey?: string;
  prompt?: string;
  transcriptContext?: string;
  recentSuggestionMemory?: string;
  temperature?: number;
};

function cleanText(value: unknown) {
  if (typeof value !== "string") {
    return "";
  }

  return value.replace(/\s+/g, " ").trim();
}

function extractFocusQuote(transcriptContext: string) {
  const lines = transcriptContext
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const candidate = lines.at(-1) || transcriptContext.trim() || "Latest transcript";
  return candidate.slice(0, 180);
}

function normalizeKind(value: unknown, preview: string): AllowedKind {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();

    if (
      (ALLOWED_KINDS as readonly string[]).includes(normalized)
    ) {
      return normalized as AllowedKind;
    }

    if (normalized.includes("fact")) {
      return "fact_check";
    }

    if (normalized.includes("question")) {
      return "question_to_ask";
    }

    if (normalized.includes("talk")) {
      return "talking_point";
    }

    if (normalized.includes("answer")) {
      return "direct_answer";
    }

    if (normalized.includes("clar")) {
      return "clarification";
    }
  }

  if (preview.includes("?")) {
    return "question_to_ask";
  }

  return "talking_point";
}

function normalizeConfidence(value: unknown): AllowedConfidence {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();

    if (
      (ALLOWED_CONFIDENCE as readonly string[]).includes(normalized)
    ) {
      return normalized as AllowedConfidence;
    }
  }

  return "medium";
}

function normalizeDraft(
  draft: LooseSuggestionDraft,
  transcriptContext: string,
  index: number
) {
  const anchorQuote = cleanText(draft.anchorQuote || draft.quote) || extractFocusQuote(transcriptContext);
  const preview =
    cleanText(draft.preview || draft.summary) ||
    `Use the latest context to move the conversation forward: ${anchorQuote}`;
  const title =
    cleanText(draft.title) ||
    preview.replace(/[.?!].*$/, "").slice(0, 72) ||
    `Suggestion ${index + 1}`;
  const whyNow =
    cleanText(draft.whyNow || draft.explanation) ||
    "This is timely based on the most recent transcript context.";

  return {
    kind: normalizeKind(draft.kind || draft.type, preview),
    title,
    preview,
    whyNow,
    anchorQuote,
    confidence: normalizeConfidence(draft.confidence)
  } satisfies SuggestionDraft;
}

function strengthenSuggestionTrust(
  suggestion: SuggestionDraft,
  signals: TranscriptSignalBundle
) {
  if (suggestion.kind !== "fact_check") {
    return suggestion;
  }

  const title = /^(verify|confirm|check|validate)\b/i.test(suggestion.title)
    ? suggestion.title
    : `Verify ${suggestion.title.charAt(0).toLowerCase()}${suggestion.title.slice(1)}`;

  const preview = /^(verify|confirm|check|validate)\b/i.test(suggestion.preview)
    ? suggestion.preview
    : `Verify this before repeating it as fact: ${suggestion.preview}`;

  return {
    ...suggestion,
    title,
    preview,
    confidence:
      signals.numericClaims.length || signals.uncertaintySignals.length
        ? "medium"
        : suggestion.confidence === "high"
          ? "medium"
          : suggestion.confidence
  };
}

function shouldSuggestFactCheck(signals: TranscriptSignalBundle) {
  if (!signals.numericClaims.length) {
    return false;
  }

  if (signals.uncertaintySignals.length) {
    return true;
  }

  return signals.numericClaims.some((claim) =>
    /\b(about|around|roughly|approximately|reportedly|claims?|said|says|according|forecast|estimate|percent|%|cut|cuts|increase|decrease|drop|growth|revenue|budget|employees|headcount)\b/i.test(
      claim
    )
  );
}

function dedupeSuggestions(suggestions: SuggestionDraft[]) {
  const seen = new Set<string>();

  return suggestions.filter((suggestion) => {
    const key = `${suggestion.kind}:${suggestion.title.toLowerCase()}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function buildFallbackSuggestion(
  transcriptContext: string,
  currentSuggestions: SuggestionDraft[],
  index: number,
  signals: TranscriptSignalBundle
): SuggestionDraft {
  const focusQuote = extractFocusQuote(transcriptContext);
  const hasNumbers = signals.numericClaims.length > 0;
  const usedKinds = new Set(currentSuggestions.map((suggestion) => suggestion.kind));

  const templates: SuggestionDraft[] = [
    {
      kind: hasNumbers ? "fact_check" : "clarification",
      title: hasNumbers ? "Verify the latest number" : "Clarify the latest claim",
      preview: hasNumbers
        ? "Restate the exact figure, timeframe, and company so the conversation stays precise."
        : "Ask for the one missing detail that would make the latest point more concrete.",
      whyNow:
        "The most recent chunk contains a specific claim that could benefit from a cleaner, tighter follow-up.",
      anchorQuote: focusQuote,
      confidence: "medium"
    },
    {
      kind: "question_to_ask",
      title: "Ask the next narrowing question",
      preview:
        'Ask, "What is the single most important detail we should confirm next?" to focus the discussion quickly.',
      whyNow:
        "A sharp follow-up question keeps the conversation moving without repeating what was already said.",
      anchorQuote: focusQuote,
      confidence: "medium"
    },
    {
      kind: "talking_point",
      title: "Summarize the takeaway out loud",
      preview:
        "Give a one-line synthesis of the latest point, then bridge into what matters operationally or strategically.",
      whyNow:
        "A short synthesis helps convert a noisy transcript moment into a useful next step.",
      anchorQuote: focusQuote,
      confidence: "medium"
    }
  ];

  const unusedTemplate = templates.find(
    (template) => !usedKinds.has(template.kind)
  );

  return unusedTemplate || templates[index % templates.length];
}

function buildCoverageSuggestions(signals: TranscriptSignalBundle) {
  const suggestions: SuggestionDraft[] = [];

  if (signals.openQuestions.length) {
    suggestions.push({
      kind: "direct_answer",
      title: "Answer the open question directly",
      preview: `Give the shortest useful answer to: "${signals.openQuestions[0]}" and flag any uncertainty in one sentence.`,
      whyNow:
        "A direct answer is likely more useful than general commentary when an explicit question is on the table.",
      anchorQuote: signals.openQuestions[0],
      confidence: signals.numericClaims.length ? "medium" : "high"
    });
  }

  if (shouldSuggestFactCheck(signals)) {
    suggestions.push({
      kind: "fact_check",
      title: "Verify the latest numeric claim",
      preview: `Repeat the number carefully, note the timeframe or scope, and say it should be verified before being treated as settled fact: "${signals.numericClaims[0]}"`,
      whyNow:
        "Specific figures spread quickly in conversation, so precision matters more than speed here.",
      anchorQuote: signals.numericClaims[0],
      confidence: "medium"
    });
  }

  if (signals.actionSignals.length || signals.decisionSignals.length) {
    const anchor = signals.actionSignals[0] || signals.decisionSignals[0];
    suggestions.push({
      kind: "talking_point",
      title: "Frame the next move clearly",
      preview:
        "Summarize the implication of the latest point, then bridge to the decision, owner, or next action that should follow from it.",
      whyNow:
        "The conversation appears to be moving toward action or prioritization rather than pure information sharing.",
      anchorQuote: anchor,
      confidence: "medium"
    });
  }

  if (signals.uncertaintySignals.length) {
    suggestions.push({
      kind: "clarification",
      title: "Clarify the least certain claim",
      preview: `Ask for the missing source, timeframe, or definition behind this statement: "${signals.uncertaintySignals[0]}"`,
      whyNow:
        "A quick clarification can prevent the conversation from building on something fuzzy or half-remembered.",
      anchorQuote: signals.uncertaintySignals[0],
      confidence: "medium"
    });
  }

  return suggestions;
}

function scoreSuggestion(
  suggestion: SuggestionDraft,
  signals: TranscriptSignalBundle
) {
  let score = 0;

  if (suggestion.preview.length >= 60) {
    score += 1;
  }

  if (signals.openQuestions.length) {
    if (
      suggestion.kind === "direct_answer" ||
      suggestion.kind === "question_to_ask"
    ) {
      score += 4;
    }
  } else if (suggestion.kind === "direct_answer") {
    score -= 1;
  }

  if (signals.numericClaims.length) {
    if (suggestion.kind === "fact_check") {
      score += 4;
    }
  } else if (suggestion.kind === "fact_check") {
    score -= 2;
  }

  if (signals.actionSignals.length || signals.decisionSignals.length) {
    if (
      suggestion.kind === "talking_point" ||
      suggestion.kind === "clarification"
    ) {
      score += 3;
    }
  }

  if (signals.uncertaintySignals.length && suggestion.kind === "clarification") {
    score += 2;
  }

  if (suggestion.kind === "fact_check" && suggestion.confidence === "high") {
    score -= 1;
  }

  if (suggestion.title === "Verify the latest numeric claim") {
    score -= 2;
  }

  return score;
}

function prioritizeSuggestions(
  suggestions: SuggestionDraft[],
  signals: TranscriptSignalBundle
) {
  return [...suggestions].sort((left, right) => {
    const scoreDelta =
      scoreSuggestion(right, signals) - scoreSuggestion(left, signals);

    if (scoreDelta !== 0) {
      return scoreDelta;
    }

    return right.preview.length - left.preview.length;
  });
}

function selectBalancedSuggestions(
  suggestions: SuggestionDraft[],
  signals: TranscriptSignalBundle
) {
  const prioritized = prioritizeSuggestions(suggestions, signals);
  const selected: SuggestionDraft[] = [];
  const usedKinds = new Set<AllowedKind>();
  let factCheckCount = 0;

  for (const suggestion of prioritized) {
    if (selected.length >= 3) {
      break;
    }

    if (usedKinds.has(suggestion.kind)) {
      continue;
    }

    if (suggestion.kind === "fact_check" && factCheckCount >= 1) {
      continue;
    }

    selected.push(suggestion);
    usedKinds.add(suggestion.kind);

    if (suggestion.kind === "fact_check") {
      factCheckCount += 1;
    }
  }

  for (const suggestion of prioritized) {
    if (selected.length >= 3) {
      break;
    }

    if (selected.includes(suggestion)) {
      continue;
    }

    if (
      suggestion.kind === "fact_check" &&
      factCheckCount >= 1 &&
      prioritized.some(
        (candidate) =>
          !selected.includes(candidate) && candidate.kind !== "fact_check"
      )
    ) {
      continue;
    }

    selected.push(suggestion);

    if (suggestion.kind === "fact_check") {
      factCheckCount += 1;
    }
  }

  return selected.slice(0, 3);
}

function normalizeEnvelope(
  envelope: SuggestionEnvelope,
  transcriptContext: string
) {
  const source =
    envelope.suggestions || envelope.items || envelope.results || [];

  return dedupeSuggestions(
    source.map((draft, index) => normalizeDraft(draft, transcriptContext, index))
  );
}

function isRecoverableSuggestionError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  return /schema|json|failed_generation|empty response|unexpected/i.test(
    error.message
  );
}

async function requestSuggestionEnvelope(input: {
  apiKey: string;
  prompt: string;
  transcriptContext: string;
  recentSuggestionMemory: string;
  signals: TranscriptSignalBundle;
  temperature: number;
  existingSuggestions?: SuggestionDraft[];
  requestedCount?: number;
}) {
  const targetCount = input.requestedCount ?? 3;
  const completion = await groqChatCompletion(input.apiKey, {
    model: "openai/gpt-oss-120b",
    temperature: input.temperature,
    max_completion_tokens: 1100,
    response_format: {
      type: "json_object"
    },
    messages: [
      {
        role: "system",
        content: [
          input.prompt,
          "",
          "Return valid JSON only.",
          `The JSON must be shaped as {"suggestions":[...]} with exactly ${targetCount} items.`,
          "Each suggestion object must include: kind, title, preview, whyNow, anchorQuote, confidence.",
          "Kinds allowed: question_to_ask, talking_point, direct_answer, fact_check, clarification.",
          "Confidence allowed: high, medium, low.",
          "Each preview must be useful on its own before click.",
          "When suggesting a fact-check, phrase it as a careful verification target rather than a final verdict.",
          "Do not use markdown tables or extra wrapper text."
        ].join("\n")
      },
      {
        role: "user",
        content: [
          "Recent transcript context:",
          input.transcriptContext,
          "",
          "Signal summary:",
          buildSignalSummary(input.signals),
          "",
          "Recent suggestions to avoid repeating:",
          input.recentSuggestionMemory || "None",
          "",
          input.existingSuggestions?.length
            ? [
                "Suggestions already chosen:",
                ...input.existingSuggestions.map(
                  (suggestion, index) =>
                    `${index + 1}. ${suggestion.title} - ${suggestion.preview}`
                ),
                "",
                `Return exactly ${targetCount} additional suggestions that are complementary and non-overlapping.`
              ].join("\n")
            : `Return exactly ${targetCount} suggestions.`
        ].join("\n")
      }
    ]
  });

  const text = getChatText(completion);

  if (!text) {
    throw new Error("Suggestions model returned an empty response.");
  }

  return JSON.parse(text) as SuggestionEnvelope;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SuggestionRequest;
    const apiKey = body.apiKey?.trim();

    if (!apiKey) {
      return NextResponse.json(
        { error: "Missing Groq API key." },
        { status: 400 }
      );
    }

    if (!body.transcriptContext?.trim()) {
      return NextResponse.json(
        { error: "Transcript context is required." },
        { status: 400 }
      );
    }

    const transcriptContext = body.transcriptContext.trim();
    const recentSuggestionMemory = body.recentSuggestionMemory?.trim() || "None";
    const temperature =
      typeof body.temperature === "number" ? body.temperature : 0.45;
    const signals = analyzeTranscriptContext(transcriptContext);

    let suggestions: SuggestionDraft[] = [];

    try {
      const firstPass = await requestSuggestionEnvelope({
        apiKey,
        prompt: body.prompt || "",
        transcriptContext,
        recentSuggestionMemory,
        signals,
        temperature
      });

      suggestions = normalizeEnvelope(firstPass, transcriptContext).map(
        (suggestion) => strengthenSuggestionTrust(suggestion, signals)
      );
    } catch (error) {
      if (!isRecoverableSuggestionError(error)) {
        throw error;
      }
    }

    if (suggestions.length < 3) {
      try {
        const supplementalPass = await requestSuggestionEnvelope({
          apiKey,
          prompt: body.prompt || "",
          transcriptContext,
          recentSuggestionMemory,
          signals,
          temperature: Math.max(0, temperature - 0.1),
          existingSuggestions: suggestions,
          requestedCount: 3 - suggestions.length
        });

        suggestions = dedupeSuggestions([
          ...suggestions,
          ...normalizeEnvelope(supplementalPass, transcriptContext).map(
            (suggestion) => strengthenSuggestionTrust(suggestion, signals)
          )
        ]);
      } catch (error) {
        if (!isRecoverableSuggestionError(error)) {
          throw error;
        }
      }
    }

    const existingKinds = new Set(suggestions.map((suggestion) => suggestion.kind));
    const coverageSuggestions = buildCoverageSuggestions(signals).filter(
      (suggestion) => !existingKinds.has(suggestion.kind)
    );

    suggestions = dedupeSuggestions([
      ...suggestions,
      ...coverageSuggestions
    ]).map((suggestion) => strengthenSuggestionTrust(suggestion, signals));

    while (suggestions.length < 3) {
      suggestions.push(
        buildFallbackSuggestion(
          transcriptContext,
          suggestions,
          suggestions.length,
          signals
        )
      );
      suggestions = dedupeSuggestions(suggestions);
    }

    return NextResponse.json({
      suggestions: selectBalancedSuggestions(suggestions, signals)
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to generate suggestions."
      },
      { status: 500 }
    );
  }
}
