"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_SETTINGS, SUGGESTION_KIND_LABELS } from "@/lib/defaults";
import type {
  AppSettings,
  ChatMessage,
  RefreshReason,
  Suggestion,
  SuggestionBatch,
  SuggestionKind,
  TranscriptChunk
} from "@/lib/types";

type OutboundConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

type SuggestionPayload = Omit<Suggestion, "id" | "createdAt">;

const KIND_ACCENT_MAP: Record<SuggestionKind, string> = {
  question_to_ask: "kind-question",
  talking_point: "kind-talking-point",
  direct_answer: "kind-answer",
  fact_check: "kind-fact-check",
  clarification: "kind-clarification"
};

function formatClock(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(value));
}

function formatDuration(durationMs: number) {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));

  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}m ${seconds}s`;
}

function formatLatencyMs(durationMs: number) {
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }

  return `${(durationMs / 1000).toFixed(1)}s`;
}

function buildTranscriptContext(
  chunks: TranscriptChunk[],
  charLimit: number,
  fallback = "No transcript captured yet."
) {
  if (!chunks.length) {
    return fallback;
  }

  const collected: string[] = [];
  let currentLength = 0;

  for (let index = chunks.length - 1; index >= 0; index -= 1) {
    const chunk = chunks[index];
    const line = `[${formatClock(chunk.startedAt)}-${formatClock(
      chunk.endedAt
    )}] ${chunk.text}`;

    if (currentLength + line.length > charLimit && collected.length > 0) {
      break;
    }

    collected.unshift(line);
    currentLength += line.length;

    if (currentLength >= charLimit) {
      break;
    }
  }

  return collected.join("\n");
}

function buildRecentSuggestionMemory(
  batches: SuggestionBatch[],
  batchCount: number
) {
  if (!batches.length || batchCount <= 0) {
    return "None";
  }

  return batches
    .slice(0, batchCount)
    .map((batch, batchIndex) =>
      [
        `Batch ${batchIndex + 1} at ${formatClock(batch.createdAt)}:`,
        ...batch.suggestions.map(
          (suggestion, suggestionIndex) =>
            `${suggestionIndex + 1}. ${suggestion.title} - ${suggestion.preview}`
        )
      ].join("\n")
    )
    .join("\n\n");
}

function redactSettings(settings: AppSettings) {
  return {
    ...settings,
    apiKey: settings.apiKey ? "[redacted]" : ""
  };
}

function createDownload(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function parseNumberOrFallback(value: string, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getRecorderOptions() {
  if (typeof MediaRecorder === "undefined") {
    return undefined;
  }

  const preferredTypes = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4"
  ];

  for (const mimeType of preferredTypes) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      return { mimeType };
    }
  }

  return undefined;
}

export default function HomePage() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isRefreshingSuggestions, setIsRefreshingSuggestions] = useState(false);
  const [transcriptChunks, setTranscriptChunks] = useState<TranscriptChunk[]>([]);
  const [suggestionBatches, setSuggestionBatches] = useState<SuggestionBatch[]>(
    []
  );
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [countdown, setCountdown] = useState(DEFAULT_SETTINGS.refreshIntervalSeconds);
  const [lastRefreshAt, setLastRefreshAt] = useState<string | null>(null);
  const [suggestionLatencyMs, setSuggestionLatencyMs] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const transcriptViewportRef = useRef<HTMLDivElement | null>(null);
  const suggestionsViewportRef = useRef<HTMLDivElement | null>(null);
  const chatViewportRef = useRef<HTMLDivElement | null>(null);
  const transcriptBottomRef = useRef<HTMLDivElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef(settings);
  const transcriptRef = useRef(transcriptChunks);
  const suggestionsRef = useRef(suggestionBatches);
  const chatRef = useRef(chatMessages);
  const queueRef = useRef(Promise.resolve());
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkPartsRef = useRef<Blob[]>([]);
  const chunkStartedAtRef = useRef<string | null>(null);
  const currentReasonRef = useRef<RefreshReason>("auto");
  const rolloverTimeoutRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const isRecordingRef = useRef(false);
  const previousSuggestionBatchCountRef = useRef(0);
  const latestSuggestionRequestIdRef = useRef(0);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    transcriptRef.current = transcriptChunks;
  }, [transcriptChunks]);

  useEffect(() => {
    suggestionsRef.current = suggestionBatches;
  }, [suggestionBatches]);

  useEffect(() => {
    chatRef.current = chatMessages;
  }, [chatMessages]);

  useEffect(() => {
    window.requestAnimationFrame(() => {
      transcriptBottomRef.current?.scrollIntoView({
        block: "end"
      });
    });
  }, [transcriptChunks]);

  useEffect(() => {
    window.requestAnimationFrame(() => {
      chatBottomRef.current?.scrollIntoView({
        block: "end"
      });
    });
  }, [chatMessages]);

  useEffect(() => {
    const previousCount = previousSuggestionBatchCountRef.current;

    if (
      suggestionBatches.length > previousCount &&
      suggestionsViewportRef.current
    ) {
      window.requestAnimationFrame(() => {
        suggestionsViewportRef.current?.scrollTo({
          top: 0,
          behavior: "smooth"
        });
      });
    }

    previousSuggestionBatchCountRef.current = suggestionBatches.length;
  }, [suggestionBatches]);

  useEffect(() => {
    return () => {
      stopTimers();
      stopActiveStream();
    };
  }, []);

  function stopTimers() {
    if (rolloverTimeoutRef.current) {
      window.clearTimeout(rolloverTimeoutRef.current);
      rolloverTimeoutRef.current = null;
    }

    if (countdownIntervalRef.current) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
  }

  function stopActiveStream() {
    mediaRecorderRef.current = null;
    chunkPartsRef.current = [];
    chunkStartedAtRef.current = null;

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }

  function startCountdown() {
    stopTimers();

    const intervalSeconds = settingsRef.current.refreshIntervalSeconds;
    setCountdown(intervalSeconds);

    countdownIntervalRef.current = window.setInterval(() => {
      setCountdown((value) => Math.max(0, value - 1));
    }, 1000);

    rolloverTimeoutRef.current = window.setTimeout(() => {
      void flushCurrentRecording("auto");
    }, intervalSeconds * 1000);
  }

  async function refreshSuggestions(
    chunks: TranscriptChunk[],
    reason: RefreshReason
  ) {
    if (!chunks.length) {
      return;
    }

    const requestId = latestSuggestionRequestIdRef.current + 1;
    latestSuggestionRequestIdRef.current = requestId;
    const startedAt = performance.now();

    setIsRefreshingSuggestions(true);
    setErrorMessage(null);

    try {
      const transcriptContext = buildTranscriptContext(
        chunks,
        settingsRef.current.liveSuggestionContextChars
      );

      const recentSuggestionMemory = buildRecentSuggestionMemory(
        suggestionsRef.current,
        settingsRef.current.recentSuggestionMemoryBatches
      );

      const response = await fetch("/api/suggestions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          apiKey: settingsRef.current.apiKey.trim(),
          prompt: settingsRef.current.liveSuggestionPrompt,
          transcriptContext,
          recentSuggestionMemory,
          temperature: settingsRef.current.suggestionTemperature
        })
      });

      const payload = (await response.json()) as {
        suggestions?: SuggestionPayload[];
        error?: string;
      };

      if (!response.ok || !payload.suggestions) {
        throw new Error(payload.error || "Unable to refresh suggestions.");
      }

      if (requestId !== latestSuggestionRequestIdRef.current) {
        return;
      }

      const createdAt = new Date().toISOString();
      const batch: SuggestionBatch = {
        id: crypto.randomUUID(),
        createdAt,
        reason,
        transcriptExcerpt: transcriptContext,
        suggestions: payload.suggestions.map((suggestion) => ({
          ...suggestion,
          id: crypto.randomUUID(),
          createdAt
        }))
      };

      const nextBatches = [batch, ...suggestionsRef.current];
      suggestionsRef.current = nextBatches;
      setSuggestionBatches(nextBatches);
      setLastRefreshAt(createdAt);
      setSuggestionLatencyMs(performance.now() - startedAt);
    } catch (error) {
      if (requestId !== latestSuggestionRequestIdRef.current) {
        return;
      }

      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Unable to refresh suggestions."
      );
    } finally {
      if (requestId === latestSuggestionRequestIdRef.current) {
        setIsRefreshingSuggestions(false);
      }
    }
  }

  function queueTranscription(
    audioBlob: Blob,
    startedAt: string,
    endedAt: string,
    reason: RefreshReason
  ) {
    queueRef.current = queueRef.current
      .then(async () => {
        if (!audioBlob.size) {
          return;
        }

        setIsTranscribing(true);
        setErrorMessage(null);

        try {
          const file = new File([audioBlob], `chunk-${Date.now()}.webm`, {
            type: audioBlob.type || "audio/webm"
          });

          const body = new FormData();
          body.set("apiKey", settingsRef.current.apiKey.trim());
          body.set("audio", file, file.name);
          body.set("language", settingsRef.current.transcriptionLanguage.trim());
          body.set("prompt", settingsRef.current.transcriptionPrompt);

          const response = await fetch("/api/transcribe", {
            method: "POST",
            body
          });

          const payload = (await response.json()) as {
            text?: string;
            error?: string;
          };

          if (!response.ok) {
            throw new Error(payload.error || "Unable to transcribe audio.");
          }

          const text = payload.text?.trim() || "";

          if (!text) {
            setLastRefreshAt(new Date().toISOString());
            return;
          }

          const chunk: TranscriptChunk = {
            id: crypto.randomUUID(),
            text,
            startedAt,
            endedAt,
            createdAt: new Date().toISOString(),
            durationMs:
              new Date(endedAt).getTime() - new Date(startedAt).getTime(),
            source: reason
          };

          const nextChunks = [...transcriptRef.current, chunk];
          transcriptRef.current = nextChunks;
          setTranscriptChunks(nextChunks);
          setLastRefreshAt(chunk.createdAt);

          void refreshSuggestions(nextChunks, reason);
        } catch (error) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "Unable to process the latest audio chunk."
          );
        } finally {
          setIsTranscribing(false);
        }
      })
      .catch(() => undefined);
  }

  function spawnRecorder(stream: MediaStream) {
    const options = getRecorderOptions();
    const recorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);

    chunkPartsRef.current = [];
    const chunkStartedAt = new Date().toISOString();
    chunkStartedAtRef.current = chunkStartedAt;

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunkPartsRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      const chunkEndedAt = new Date().toISOString();
      const parts = [...chunkPartsRef.current];
      const reason = currentReasonRef.current;
      chunkPartsRef.current = [];

      if (parts.length > 0) {
        const blob = new Blob(parts, {
          type: recorder.mimeType || "audio/webm"
        });
        queueTranscription(blob, chunkStartedAt, chunkEndedAt, reason);
      }

      if (isRecordingRef.current) {
        spawnRecorder(stream);
      } else {
        stopActiveStream();
      }
    };

    recorder.start();
    mediaRecorderRef.current = recorder;
    startCountdown();
  }

  async function startRecording() {
    if (!settings.apiKey.trim()) {
      setIsSettingsOpen(true);
      setErrorMessage("Add your Groq API key in settings before recording.");
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setErrorMessage("This browser does not support live microphone capture.");
      return;
    }

    try {
      setErrorMessage(null);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });

      mediaStreamRef.current = stream;
      isRecordingRef.current = true;
      setIsRecording(true);
      currentReasonRef.current = "auto";
      spawnRecorder(stream);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Microphone access was not granted."
      );
    }
  }

  async function flushCurrentRecording(reason: RefreshReason) {
    const recorder = mediaRecorderRef.current;

    if (!recorder || recorder.state === "inactive") {
      return;
    }

    currentReasonRef.current = reason;
    stopTimers();
    recorder.stop();
  }

  async function stopRecording() {
    isRecordingRef.current = false;
    setIsRecording(false);

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      await flushCurrentRecording("stop");
      return;
    }

    stopTimers();
    stopActiveStream();
  }

  async function handleRefreshClick() {
    if (!settings.apiKey.trim()) {
      setIsSettingsOpen(true);
      setErrorMessage("Add your Groq API key before refreshing suggestions.");
      return;
    }

    if (isRecording) {
      await flushCurrentRecording("manual");
      return;
    }

    if (!transcriptRef.current.length) {
      setErrorMessage("Start the mic first so there is transcript context to analyze.");
      return;
    }

    await refreshSuggestions(transcriptRef.current, "manual");
  }

  function updateMessage(
    messageId: string,
    updates: Partial<ChatMessage>
  ) {
    const nextMessages = chatRef.current.map((message) =>
      message.id === messageId ? { ...message, ...updates } : message
    );
    chatRef.current = nextMessages;
    setChatMessages(nextMessages);
  }

  async function sendChatRequest(options: {
    mode: "detail" | "chat";
    promptText: string;
    displayText: string;
    suggestion?: Suggestion;
  }) {
    if (!settings.apiKey.trim()) {
      setIsSettingsOpen(true);
      setErrorMessage("Add your Groq API key before using chat.");
      return;
    }

    setErrorMessage(null);

    const createdAt = new Date().toISOString();
    const previousConversation = chatRef.current
      .filter((message) => message.status === "complete")
      .slice(-settingsRef.current.chatHistoryWindowMessages)
      .map((message) => ({
        role: message.role,
        content: message.content
      })) as OutboundConversationMessage[];

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: options.displayText,
      createdAt,
      mode: options.mode,
      status: "complete",
      suggestionMeta: options.suggestion
        ? {
            suggestionId: options.suggestion.id,
            title: options.suggestion.title,
            kind: options.suggestion.kind,
            preview: options.suggestion.preview
          }
        : undefined
    };

    const assistantPlaceholder: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      createdAt,
      mode: options.mode,
      status: "loading",
      metrics: {},
      suggestionMeta: userMessage.suggestionMeta
    };

    const nextMessages = [
      ...chatRef.current,
      userMessage,
      assistantPlaceholder
    ];

    chatRef.current = nextMessages;
    setChatMessages(nextMessages);

    try {
      const transcriptContext = buildTranscriptContext(
        transcriptRef.current,
        options.mode === "detail"
          ? settingsRef.current.detailedAnswerContextChars
          : settingsRef.current.chatContextChars
      );

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          apiKey: settingsRef.current.apiKey.trim(),
          mode: options.mode,
          prompt:
            options.mode === "detail"
              ? settingsRef.current.detailedAnswerPrompt
              : settingsRef.current.chatPrompt,
          question: options.promptText,
          transcriptContext,
          conversation: previousConversation,
          suggestion: options.suggestion
            ? {
                kind: options.suggestion.kind,
                title: options.suggestion.title,
                preview: options.suggestion.preview,
                whyNow: options.suggestion.whyNow,
                anchorQuote: options.suggestion.anchorQuote
              }
            : null,
          temperature: settingsRef.current.answerTemperature
        })
      });

      if (!response.ok) {
        const payload = (await response.json()) as {
          error?: string;
        };

        throw new Error(payload.error || "Unable to generate an answer.");
      }

      if (!response.body) {
        throw new Error("Chat response did not include a stream.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const requestStartedAt = performance.now();
      let buffer = "";
      let firstTokenMs: number | undefined;

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        while (buffer.includes("\n\n")) {
          const boundary = buffer.indexOf("\n\n");
          const eventBlock = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);

          const eventType =
            eventBlock
              .split("\n")
              .map((line) => line.trim())
              .find((line) => line.startsWith("event:"))
              ?.replace(/^event:\s*/, "") || "message";

          const payloadLines = eventBlock
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.replace(/^data:\s*/, ""));

          if (!payloadLines.length) {
            continue;
          }

          const payload = JSON.parse(payloadLines.join("\n")) as {
            content?: string;
            message?: string;
          };

          if (eventType === "error") {
            throw new Error(payload.message || "Unable to stream the answer.");
          }

          if (eventType === "delta") {
            if (firstTokenMs === undefined) {
              firstTokenMs = performance.now() - requestStartedAt;
            }

            updateMessage(assistantPlaceholder.id, {
              content: payload.content || "",
              status: "loading",
              metrics: {
                firstTokenMs
              }
            });
          }

          if (eventType === "done") {
            updateMessage(assistantPlaceholder.id, {
              content: payload.content || "",
              status: "complete",
              metrics: {
                firstTokenMs,
                completedMs: performance.now() - requestStartedAt
              }
            });
          }
        }
      }
    } catch (error) {
      updateMessage(assistantPlaceholder.id, {
        content:
          error instanceof Error
            ? error.message
            : "Unable to generate an answer.",
        status: "error"
      });
    }
  }

  async function handleSuggestionClick(suggestion: Suggestion) {
    await sendChatRequest({
      mode: "detail",
      promptText: `Expand this live suggestion into a detailed answer the user can use now: ${suggestion.title}`,
      displayText: `${suggestion.title}\n\n${suggestion.preview}`,
      suggestion
    });
  }

  async function handleChatSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const question = chatInput.trim();

    if (!question) {
      return;
    }

    setChatInput("");

    await sendChatRequest({
      mode: "chat",
      promptText: question,
      displayText: question
    });
  }

  function handleExport() {
    createDownload("twinmind-session.json", {
      exportedAt: new Date().toISOString(),
      settings: redactSettings(settingsRef.current),
      transcript: transcriptRef.current,
      suggestionBatches: suggestionsRef.current,
      chatHistory: chatRef.current,
      summary: {
        transcriptChunks: transcriptRef.current.length,
        suggestionBatches: suggestionsRef.current.length,
        chatMessages: chatRef.current.length
      }
    });
  }

  const transcriptSummary = useMemo(() => {
    if (!transcriptChunks.length) {
      return "No transcript yet";
    }

    const totalCharacters = transcriptChunks.reduce(
      (total, chunk) => total + chunk.text.length,
      0
    );

    return `${transcriptChunks.length} chunk${
      transcriptChunks.length === 1 ? "" : "s"
    } • ${totalCharacters.toLocaleString()} chars`;
  }, [transcriptChunks]);

  const recordingLabel = isRecording
    ? isTranscribing
      ? "PROCESSING"
      : "LISTENING"
    : "IDLE";

  return (
    <main className="app-shell">
      <div className="ambient-glow ambient-glow-left" />
      <div className="ambient-glow ambient-glow-right" />

      <header className="topbar">
        <div>
          <p className="eyebrow">TwinMind</p>
          <h1>Live Suggestions Web App</h1>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="ghost-button"
            onClick={handleExport}
          >
            Export session
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setIsSettingsOpen(true)}
          >
            Settings
          </button>
        </div>
      </header>

      {errorMessage ? <div className="error-banner">{errorMessage}</div> : null}

      <section className="panels-grid">
        <article className="panel">
          <div className="panel-header">
            <p className="panel-index">1. Mic & transcript</p>
            <div className="panel-meta">{recordingLabel}</div>
          </div>

          <div className="panel-toolbar panel-toolbar-spacious">
            <button
              type="button"
              className={`mic-button ${isRecording ? "mic-button-live" : ""}`}
              onClick={isRecording ? stopRecording : startRecording}
            >
              <span className="mic-dot" />
              <span className="mic-copy">
                {isRecording ? "Stop mic" : "Start mic"}
                <small>
                  {isRecording
                    ? `Next auto-flush in ${countdown}s`
                    : "Transcript appends in timed chunks"}
                </small>
              </span>
            </button>
          </div>

          <div className="info-card">
            Use the mic to capture live audio. Each chunk is transcribed with
            Groq Whisper Large V3, appended to the session, and kept for export.
          </div>

          <div className="panel-body scroll-column" ref={transcriptViewportRef}>
            {transcriptChunks.length ? (
              <div className="stack">
                {transcriptChunks.map((chunk) => (
                  <div key={chunk.id} className="transcript-card">
                    <div className="mini-row">
                      <span>{formatClock(chunk.createdAt)}</span>
                      <span>{formatDuration(chunk.durationMs)}</span>
                    </div>
                    <p>{chunk.text}</p>
                  </div>
                ))}
                <div ref={transcriptBottomRef} />
              </div>
            ) : (
              <div className="empty-state">
                No transcript yet. Start the mic to capture the session.
              </div>
            )}
          </div>

          <div className="panel-footer">
            <span>{transcriptSummary}</span>
            <span>{lastRefreshAt ? `Last update ${formatClock(lastRefreshAt)}` : "Awaiting first chunk"}</span>
          </div>
        </article>

        <article className="panel">
          <div className="panel-header">
            <p className="panel-index">2. Live suggestions</p>
            <div className="panel-meta">{suggestionBatches.length} batches</div>
          </div>

          <div className="panel-toolbar">
            <button
              type="button"
              className="ghost-button"
              onClick={handleRefreshClick}
              disabled={isTranscribing || isRefreshingSuggestions}
            >
              {isTranscribing
                ? "Transcribing..."
                : isRefreshingSuggestions
                  ? "Refreshing..."
                  : "Reload suggestions"}
            </button>
            <span className="toolbar-note">
              {isRecording
                ? `auto-refresh in ${countdown}s`
                : "manual refresh available"}
              {suggestionLatencyMs
                ? ` · last ${formatLatencyMs(suggestionLatencyMs)}`
                : ""}
            </span>
          </div>

          <div className="info-card">
            Each batch reacts to recent transcript context and can mix a question
            to ask, a talking point, a direct answer, a fact-check, or a
            clarification.
          </div>

          <div
            className="panel-body scroll-column"
            ref={suggestionsViewportRef}
          >
            {suggestionBatches.length ? (
              <div className="stack">
                {suggestionBatches.map((batch, batchIndex) => (
                  <section
                    key={batch.id}
                    className={`suggestion-batch ${
                      batchIndex > 0 ? "suggestion-batch-older" : ""
                    }`}
                  >
                    <div className="mini-row">
                      <span>{formatClock(batch.createdAt)}</span>
                      <span>{batch.reason}</span>
                    </div>
                    <div className="stack">
                      {batch.suggestions.map((suggestion) => (
                        <button
                          key={suggestion.id}
                          type="button"
                          className="suggestion-card"
                          onClick={() => void handleSuggestionClick(suggestion)}
                        >
                          <div className="mini-row">
                            <span
                              className={`kind-pill ${
                                KIND_ACCENT_MAP[suggestion.kind]
                              }`}
                            >
                              {SUGGESTION_KIND_LABELS[suggestion.kind]}
                            </span>
                            <span className="confidence-pill">
                              {suggestion.confidence}
                            </span>
                          </div>
                          <h3>{suggestion.title}</h3>
                          <p>{suggestion.preview}</p>
                          <footer>
                            <span>{suggestion.whyNow}</span>
                          </footer>
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                Suggestions appear here once transcript context is available.
              </div>
            )}
          </div>
        </article>

        <article className="panel">
          <div className="panel-header">
            <p className="panel-index">3. Chat</p>
            <div className="panel-meta">session-only</div>
          </div>

          <div className="info-card">
            Clicking any suggestion adds it here and expands it with the fuller
            transcript context. You can also ask direct questions at any time.
          </div>

          <div className="panel-body scroll-column" ref={chatViewportRef}>
            {chatMessages.length ? (
              <div className="stack">
                {chatMessages.map((message) => (
                  <div
                    key={message.id}
                    className={`chat-bubble chat-${message.role} ${
                      message.status === "error" ? "chat-error" : ""
                    }`}
                  >
                    <div className="mini-row">
                      <span>
                        {message.role === "assistant" ? "TwinMind" : "You"}
                      </span>
                      <span>
                        {formatClock(message.createdAt)}
                        {message.role === "assistant" &&
                        message.metrics?.firstTokenMs
                          ? ` • ${formatLatencyMs(
                              message.metrics.firstTokenMs
                            )} first token`
                          : ""}
                      </span>
                    </div>
                    {message.suggestionMeta ? (
                      <span
                        className={`kind-pill ${
                          KIND_ACCENT_MAP[message.suggestionMeta.kind]
                        }`}
                      >
                        {SUGGESTION_KIND_LABELS[message.suggestionMeta.kind]}
                      </span>
                    ) : null}
                    <p className="chat-copy">
                      {message.content ||
                        (message.status === "loading"
                          ? "Thinking through the transcript..."
                          : "")}
                    </p>
                  </div>
                ))}
                <div ref={chatBottomRef} />
              </div>
            ) : (
              <div className="empty-state">
                Click a suggestion or type a question to start the chat.
              </div>
            )}
          </div>

          <form className="chat-form" onSubmit={handleChatSubmit}>
            <input
              value={chatInput}
              onChange={(event) => setChatInput(event.target.value)}
              placeholder="Ask anything about the conversation..."
            />
            <button type="submit" className="primary-button">
              Send
            </button>
          </form>
        </article>
      </section>

      <div
        className={`settings-overlay ${isSettingsOpen ? "settings-overlay-open" : ""}`}
        onClick={() => setIsSettingsOpen(false)}
      />

      <aside
        className={`settings-drawer ${isSettingsOpen ? "settings-drawer-open" : ""}`}
      >
        <div className="drawer-header">
          <div>
            <p className="panel-index">Settings</p>
            <h2>Prompts, key, and context windows</h2>
          </div>
          <button
            type="button"
            className="ghost-button"
            onClick={() => setIsSettingsOpen(false)}
          >
            Close
          </button>
        </div>

        <div className="drawer-body">
          <label className="field">
            <span>Groq API key</span>
            <input
              type="password"
              value={settings.apiKey}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  apiKey: event.target.value
                }))
              }
              placeholder="gsk_..."
            />
          </label>

          <div className="field-grid">
            <label className="field">
              <span>Refresh interval (seconds)</span>
              <input
                type="number"
                min={10}
                max={120}
                value={settings.refreshIntervalSeconds}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    refreshIntervalSeconds: parseNumberOrFallback(
                      event.target.value,
                      30
                    )
                  }))
                }
              />
            </label>

            <label className="field">
              <span>Transcription language</span>
              <input
                value={settings.transcriptionLanguage}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    transcriptionLanguage: event.target.value
                  }))
                }
                placeholder="en"
              />
            </label>
          </div>

          <div className="field-grid">
            <label className="field">
              <span>Live suggestion context chars</span>
              <input
                type="number"
                min={500}
                step={250}
                value={settings.liveSuggestionContextChars}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    liveSuggestionContextChars: parseNumberOrFallback(
                      event.target.value,
                      5000
                    )
                  }))
                }
              />
            </label>

            <label className="field">
              <span>Recent batches to avoid repeating</span>
              <input
                type="number"
                min={0}
                max={10}
                value={settings.recentSuggestionMemoryBatches}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    recentSuggestionMemoryBatches: parseNumberOrFallback(
                      event.target.value,
                      3
                    )
                  }))
                }
              />
            </label>
          </div>

          <div className="field-grid">
            <label className="field">
              <span>Detail answer context chars</span>
              <input
                type="number"
                min={1000}
                step={500}
                value={settings.detailedAnswerContextChars}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    detailedAnswerContextChars: parseNumberOrFallback(
                      event.target.value,
                      12000
                    )
                  }))
                }
              />
            </label>

            <label className="field">
              <span>Chat context chars</span>
              <input
                type="number"
                min={1000}
                step={500}
                value={settings.chatContextChars}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    chatContextChars: parseNumberOrFallback(
                      event.target.value,
                      12000
                    )
                  }))
                }
              />
            </label>
          </div>

          <div className="field-grid">
            <label className="field">
              <span>Chat history window (messages)</span>
              <input
                type="number"
                min={2}
                max={30}
                value={settings.chatHistoryWindowMessages}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    chatHistoryWindowMessages: parseNumberOrFallback(
                      event.target.value,
                      10
                    )
                  }))
                }
              />
            </label>

            <label className="field">
              <span>Suggestion temperature</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={settings.suggestionTemperature}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    suggestionTemperature: parseNumberOrFallback(
                      event.target.value,
                      0.45
                    )
                  }))
                }
              />
            </label>
          </div>

          <label className="field">
            <span>Answer temperature</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={settings.answerTemperature}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  answerTemperature: parseNumberOrFallback(
                    event.target.value,
                    0.35
                  )
                }))
              }
            />
          </label>

          <label className="field">
            <span>Transcription prompt</span>
            <textarea
              rows={3}
              value={settings.transcriptionPrompt}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  transcriptionPrompt: event.target.value
                }))
              }
            />
          </label>

          <label className="field">
            <span>Live suggestion prompt</span>
            <textarea
              rows={12}
              value={settings.liveSuggestionPrompt}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  liveSuggestionPrompt: event.target.value
                }))
              }
            />
          </label>

          <label className="field">
            <span>Detailed answer prompt</span>
            <textarea
              rows={10}
              value={settings.detailedAnswerPrompt}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  detailedAnswerPrompt: event.target.value
                }))
              }
            />
          </label>

          <label className="field">
            <span>Chat prompt</span>
            <textarea
              rows={8}
              value={settings.chatPrompt}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  chatPrompt: event.target.value
                }))
              }
            />
          </label>
        </div>

        <div className="drawer-footer">
          <button
            type="button"
            className="ghost-button"
            onClick={() => setSettings(DEFAULT_SETTINGS)}
          >
            Reset defaults
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setIsSettingsOpen(false)}
          >
            Save session settings
          </button>
        </div>
      </aside>
    </main>
  );
}
