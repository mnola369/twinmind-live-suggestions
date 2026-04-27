export type SuggestionKind =
  | "question_to_ask"
  | "talking_point"
  | "direct_answer"
  | "fact_check"
  | "clarification";

export type RefreshReason = "auto" | "manual" | "stop";

export type ConfidenceLevel = "high" | "medium" | "low";

export type TranscriptChunk = {
  id: string;
  text: string;
  startedAt: string;
  endedAt: string;
  createdAt: string;
  durationMs: number;
  source: RefreshReason;
};

export type Suggestion = {
  id: string;
  kind: SuggestionKind;
  title: string;
  preview: string;
  whyNow: string;
  anchorQuote: string;
  confidence: ConfidenceLevel;
  createdAt: string;
};

export type SuggestionBatch = {
  id: string;
  createdAt: string;
  reason: RefreshReason;
  transcriptExcerpt: string;
  suggestions: Suggestion[];
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  mode: "detail" | "chat";
  status: "loading" | "complete" | "error";
  metrics?: {
    firstTokenMs?: number;
    completedMs?: number;
  };
  suggestionMeta?: {
    suggestionId: string;
    title: string;
    kind: SuggestionKind;
    preview: string;
  };
};

export type AppSettings = {
  apiKey: string;
  refreshIntervalSeconds: number;
  transcriptionLanguage: string;
  transcriptionPrompt: string;
  liveSuggestionPrompt: string;
  liveSuggestionContextChars: number;
  recentSuggestionMemoryBatches: number;
  detailedAnswerPrompt: string;
  detailedAnswerContextChars: number;
  chatPrompt: string;
  chatContextChars: number;
  chatHistoryWindowMessages: number;
  suggestionTemperature: number;
  answerTemperature: number;
};
