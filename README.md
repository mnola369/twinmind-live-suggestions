# TwinMind Live Suggestions

A 3-column Next.js web app that:

- captures live mic audio
- transcribes it in timed chunks with Groq Whisper Large V3
- generates exactly 3 fresh live suggestions with Groq GPT-OSS 120B
- expands clicked suggestions into a continuous session chat
- exports the full session as JSON

## Product behavior

- The mic records in rolling chunks and transcribes each chunk with Groq Whisper Large V3.
- Each transcript refresh triggers a fresh 3-suggestion batch based on recent transcript context.
- Suggestion generation uses:
  - a transcript window
  - recent suggestion memory to reduce repetition
  - a transcript signal summary that highlights open questions, numeric claims, action cues, decision cues, and uncertainty cues
- Clicking a suggestion or sending a direct chat question opens one continuous session chat on the right.
- Chat answers stream into the UI for better first-token latency.
- Fact-check style suggestions are phrased as verification targets rather than overconfident verdicts.

## Stack

- Next.js App Router
- React 19
- Native browser `MediaRecorder` for mic capture
- Server routes that forward the user-provided Groq API key per request

## Architecture

- `app/page.tsx`
  - session state
  - mic capture and chunk timing
  - transcript, suggestion, and chat UX
  - export and settings UI
- `app/api/transcribe/route.ts`
  - Groq Whisper Large V3 transcription proxy
- `app/api/suggestions/route.ts`
  - GPT-OSS 120B live suggestion generation
  - normalization, diversity shaping, and fallback recovery
- `app/api/chat/route.ts`
  - GPT-OSS 120B detailed answers and freeform chat
  - streamed response handling
- `lib/transcript-intelligence.ts`
  - transcript signal extraction used to improve prompt structure and timing
- `lib/defaults.ts`
  - default prompts and tunable settings
- `lib/groq.ts`
  - shared Groq fetch helpers

## Prompt strategy

- Suggestions optimize for timing first, then actionability, then diversity.
- The app passes recent transcript context plus a compact signal summary so the model can decide whether the most useful next move is:
  - a direct answer
  - a follow-up question
  - a talking point
  - a clarification
  - a fact-check target
- Detailed chat answers receive:
  - transcript context
  - the clicked suggestion when applicable
  - recent chat history
  - explicit formatting and uncertainty rules

## Latency notes

- Suggestions are refreshed asynchronously after transcript chunks land so transcription does not wait for suggestion generation to finish.
- Chat answers stream progressively from the server to the client.
- The UI shows the latest suggestion refresh duration and first-token timing for assistant chat messages.

## Run locally

```bash
npm install
npm run dev
npm run build
```

Open [http://localhost:3000](http://localhost:3000).

## Notes

- The app does not persist transcript, suggestions, or chat across reloads.
- The Groq API key is pasted into the in-app settings drawer and sent only with the active session requests.
- Export uses JSON and redacts the API key from the saved file.
- This project intentionally keeps the core logic readable and framework-light so prompt and UX iteration is easy during evaluation.

## Groq models used

- Transcription: `whisper-large-v3`
- Suggestions and chat: `openai/gpt-oss-120b`

## Deployment

This app is designed to deploy cleanly to Vercel or any Node-capable host that supports Next.js route handlers.
