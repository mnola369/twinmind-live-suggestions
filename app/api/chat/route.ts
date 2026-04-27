import { NextResponse } from "next/server";
import { groqChatCompletionStream } from "@/lib/groq";
import {
  analyzeTranscriptContext,
  buildSignalSummary
} from "@/lib/transcript-intelligence";

export const runtime = "nodejs";

type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

type ChatRequest = {
  apiKey?: string;
  mode?: "detail" | "chat";
  prompt?: string;
  question?: string;
  transcriptContext?: string;
  conversation?: ConversationMessage[];
  suggestion?: {
    kind: string;
    title: string;
    preview: string;
    whyNow: string;
    anchorQuote: string;
  } | null;
  temperature?: number;
};

function sanitizeAssistantAnswer(text: string) {
  const normalized = text.replace(/\r\n/g, "\n").trim();

  const lines = normalized
    .replace(/```/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();

      if (!trimmed) {
        return "";
      }

      if (/^\|?[-:\s|]+\|?$/.test(trimmed)) {
        return "";
      }

      if ((trimmed.match(/\|/g) || []).length >= 2) {
        const cells = trimmed
          .split("|")
          .map((cell) => cell.trim())
          .filter(Boolean);

        if (!cells.length) {
          return "";
        }

        return `- ${cells.join(" — ")}`;
      }

      return trimmed;
    });

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function toSseEvent(event: string, payload: Record<string, unknown>) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as ChatRequest;
    const apiKey = body.apiKey?.trim();

    if (!apiKey) {
      return NextResponse.json(
        { error: "Missing Groq API key." },
        { status: 400 }
      );
    }

    if (!body.prompt?.trim()) {
      return NextResponse.json(
        { error: "Missing chat prompt." },
        { status: 400 }
      );
    }

    if (!body.question?.trim()) {
      return NextResponse.json(
        { error: "Missing user question." },
        { status: 400 }
      );
    }

    const signals = analyzeTranscriptContext(body.transcriptContext?.trim() || "");
    const contextBlock = [
      "Transcript context:",
      body.transcriptContext?.trim() || "No transcript yet.",
      "",
      "Transcript signal summary:",
      buildSignalSummary(signals),
      "",
      body.mode === "detail" && body.suggestion
        ? [
            "Selected suggestion:",
            `Type: ${body.suggestion.kind}`,
            `Title: ${body.suggestion.title}`,
            `Preview: ${body.suggestion.preview}`,
            `Why now: ${body.suggestion.whyNow}`,
            `Anchor quote: ${body.suggestion.anchorQuote}`
          ].join("\n")
        : "Selected suggestion: none",
      "",
      `Current user request: ${body.question.trim()}`
    ].join("\n");

    const groqStreamResponse = await groqChatCompletionStream(apiKey, {
      model: "openai/gpt-oss-120b",
      temperature:
        typeof body.temperature === "number" ? body.temperature : 0.35,
      max_completion_tokens: 1400,
      stream: true,
      messages: [
        {
          role: "system",
          content: [
            body.prompt,
            "",
            "Formatting rules:",
            "- Return clean plain text only.",
            "- No markdown tables.",
            "- No pipe-delimited rows.",
            "- No bold markers, heading markers, or code fences.",
            "- If a claim may be uncertain, say so plainly instead of sounding fully verified.",
            "- Use short paragraphs, and use short hyphen bullets only when they genuinely improve readability."
          ].join("\n")
        },
        ...(body.conversation || []).map((message) => ({
          role: message.role,
          content: message.content
        })),
        {
          role: "user",
          content: contextBlock
        }
      ]
    });

    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        const reader = groqStreamResponse.body?.getReader();

        if (!reader) {
          controller.enqueue(
            encoder.encode(
              toSseEvent("error", {
                message: "Groq stream did not return a readable body."
              })
            )
          );
          controller.close();
          return;
        }

        let buffer = "";
        let rawAnswer = "";

        const emit = (event: string, payload: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(toSseEvent(event, payload)));
        };

        try {
          const processEventBlock = (eventBlock: string) => {
            const dataLines = eventBlock
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.replace(/^data:\s*/, ""));

            for (const dataLine of dataLines) {
              if (!dataLine || dataLine === "[DONE]") {
                continue;
              }

              const parsed = JSON.parse(dataLine) as {
                choices?: Array<{
                  delta?: {
                    content?: string | null;
                  };
                }>;
              };

              const delta = parsed.choices?.[0]?.delta?.content || "";

              if (delta) {
                rawAnswer += delta;
                emit("delta", {
                  content: sanitizeAssistantAnswer(rawAnswer)
                });
              }
            }
          };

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
              processEventBlock(eventBlock);
            }
          }

          if (buffer.trim()) {
            processEventBlock(buffer);
          }

          emit("done", {
            content: sanitizeAssistantAnswer(rawAnswer)
          });
        } catch (error) {
          emit("error", {
            message:
              error instanceof Error
                ? error.message
                : "Unable to stream the chat response."
          });
        } finally {
          controller.close();
        }
      }
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
      }
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to answer chat."
      },
      { status: 500 }
    );
  }
}
