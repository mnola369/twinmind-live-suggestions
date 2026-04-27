import { NextResponse } from "next/server";
import { groqTranscription } from "@/lib/groq";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const apiKey = String(formData.get("apiKey") || "").trim();
    const audio = formData.get("audio");
    const language = String(formData.get("language") || "").trim();
    const prompt = String(formData.get("prompt") || "").trim();

    if (!apiKey) {
      return NextResponse.json(
        { error: "Missing Groq API key." },
        { status: 400 }
      );
    }

    if (!(audio instanceof File)) {
      return NextResponse.json(
        { error: "Missing audio payload." },
        { status: 400 }
      );
    }

    const outbound = new FormData();
    outbound.set("file", audio, audio.name || "chunk.webm");
    outbound.set("model", "whisper-large-v3");
    outbound.set("temperature", "0");
    outbound.set("response_format", "json");

    if (language) {
      outbound.set("language", language);
    }

    if (prompt) {
      outbound.set("prompt", prompt);
    }

    const response = await groqTranscription(apiKey, outbound);

    return NextResponse.json({
      text: response.text || ""
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to transcribe audio."
      },
      { status: 500 }
    );
  }
}
