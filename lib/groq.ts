const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

type GroqChatResponse = {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
};

type GroqTranscriptionResponse = {
  text?: string;
  error?: {
    message?: string;
  };
};

function groqHeaders(apiKey: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "Groq-Beta": "inference-metrics"
  };
}

async function readGroqError(response: Response) {
  const raw = await response.text();

  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string };
      message?: string;
    };

    return (
      parsed.error?.message ||
      parsed.message ||
      `Groq request failed with status ${response.status}.`
    );
  } catch {
    return raw || `Groq request failed with status ${response.status}.`;
  }
}

export async function groqChatCompletion(
  apiKey: string,
  body: Record<string, unknown>
) {
  const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: groqHeaders(apiKey),
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    throw new Error(await readGroqError(response));
  }

  return (await response.json()) as GroqChatResponse;
}

export async function groqChatCompletionStream(
  apiKey: string,
  body: Record<string, unknown>
) {
  const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: groqHeaders(apiKey),
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    throw new Error(await readGroqError(response));
  }

  return response;
}

export async function groqTranscription(apiKey: string, body: FormData) {
  const response = await fetch(`${GROQ_BASE_URL}/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body
  });

  if (!response.ok) {
    throw new Error(await readGroqError(response));
  }

  return (await response.json()) as GroqTranscriptionResponse;
}

export function getChatText(response: GroqChatResponse) {
  return response.choices?.[0]?.message?.content?.trim() || "";
}
