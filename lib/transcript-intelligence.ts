export type TranscriptSignalBundle = {
  latestExcerpt: string;
  recentExcerpts: string[];
  openQuestions: string[];
  numericClaims: string[];
  actionSignals: string[];
  decisionSignals: string[];
  uncertaintySignals: string[];
};

const QUESTION_STARTERS =
  /^(who|what|when|where|why|how|which|should|could|would|can|do|does|did|is|are|was|were|will)\b/i;
const ACTION_TERMS =
  /\b(next step|follow up|action item|owner|deadline|ship|send|prepare|schedule|roll out|launch|deliver|pilot|demo)\b/i;
const DECISION_TERMS =
  /\b(decide|decision|approved|approval|tradeoff|budget|roadmap|priority|prioritize|timeline|plan|commit)\b/i;
const UNCERTAINTY_TERMS =
  /\b(maybe|might|probably|possibly|not sure|unclear|guess|estimate|heard|rumor|apparently|seems|roughly|about)\b/i;

function normalizeWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function stripTranscriptLinePrefix(line: string) {
  return line.replace(/^\[[^\]]+\]\s*/, "").trim();
}

function dedupe(values: string[], limit: number) {
  const seen = new Set<string>();
  const output: string[] = [];

  for (const value of values) {
    const normalized = normalizeWhitespace(value);

    if (!normalized) {
      continue;
    }

    const key = normalized.toLowerCase();

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    output.push(normalized);

    if (output.length >= limit) {
      break;
    }
  }

  return output;
}

export function splitTranscriptSentences(transcriptContext: string) {
  return dedupe(
    transcriptContext
      .split(/\n+/)
      .flatMap((line) =>
        stripTranscriptLinePrefix(line)
          .split(/(?<=[.?!])\s+/)
          .map((part) => part.trim())
          .filter(Boolean)
      ),
    200
  );
}

export function analyzeTranscriptContext(
  transcriptContext: string
): TranscriptSignalBundle {
  const sentences = splitTranscriptSentences(transcriptContext);
  const latestExcerpt = sentences.at(-1) || normalizeWhitespace(transcriptContext);

  const openQuestions = dedupe(
    sentences
      .filter(
        (sentence) =>
          sentence.includes("?") || QUESTION_STARTERS.test(sentence)
      )
      .reverse(),
    3
  );

  const numericClaims = dedupe(
    sentences.filter((sentence) => /\b[$]?\d[\d,.%]*(?:\s?(?:k|m|b|million|billion|percent|%))?\b/i.test(sentence)).reverse(),
    3
  );

  const actionSignals = dedupe(
    sentences.filter((sentence) => ACTION_TERMS.test(sentence)).reverse(),
    3
  );

  const decisionSignals = dedupe(
    sentences.filter((sentence) => DECISION_TERMS.test(sentence)).reverse(),
    3
  );

  const uncertaintySignals = dedupe(
    sentences.filter((sentence) => UNCERTAINTY_TERMS.test(sentence)).reverse(),
    3
  );

  return {
    latestExcerpt: latestExcerpt || "No recent excerpt detected.",
    recentExcerpts: sentences.slice(-5),
    openQuestions,
    numericClaims,
    actionSignals,
    decisionSignals,
    uncertaintySignals
  };
}

function formatSignalList(label: string, values: string[]) {
  return `${label}: ${values.length ? values.join(" | ") : "None"}`;
}

export function buildSignalSummary(signals: TranscriptSignalBundle) {
  return [
    `Latest excerpt: ${signals.latestExcerpt || "None"}`,
    formatSignalList("Open questions", signals.openQuestions),
    formatSignalList("Numeric claims", signals.numericClaims),
    formatSignalList("Action signals", signals.actionSignals),
    formatSignalList("Decision signals", signals.decisionSignals),
    formatSignalList("Uncertainty signals", signals.uncertaintySignals)
  ].join("\n");
}
