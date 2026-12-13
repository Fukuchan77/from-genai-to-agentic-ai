"use client";

import { useChat } from "@ai-sdk/react";
import { type FormEvent, useState } from "react";

/**
 * The one text the screen shows for every failure. It is this module's own constant, not an
 * import of the server's text (ADR 3-6: no server-only module here), and the screen never renders
 * `error.message`, which can carry the body of a failed response.
 */
const ERROR_TEXT = "The response could not be generated.";

/**
 * The chat screen. The one client component of the app: it holds the input
 * text and calls `useChat`, which owns the conversation in browser memory only. It imports no
 * server-only module. The E2E tests find the elements by their role and name, so keep both when you change them.
 */
export function Chat() {
  const { messages, status, sendMessage, stop, regenerate } = useChat();
  const [input, setInput] = useState("");

  const isResponding = status === "submitted" || status === "streaming";
  // A new message is accepted only when no response is in progress. After a failure the screen
  // accepts one again.
  const canSend = status === "ready" || status === "error";
  // Regenerate needs a user message to answer; with none there is nothing to resend.
  const canRegenerate = canSend && messages.some((message) => message.role === "user");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Enter submits the form too, so the guard lives here and not only on the Send button.
    if (!canSend) return;
    // Blank input sends nothing and leaves the list alone. The text itself is sent as typed.
    if (input.trim() === "") return;
    void sendMessage({ text: input });
    setInput("");
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <ul aria-label="Conversation" className="flex flex-col gap-3">
        {messages.map((message) => (
          <li key={message.id} className="rounded border border-neutral-300 p-3">
            <strong className="block text-sm">
              {message.role === "user" ? "You" : "Assistant"}
            </strong>
            {message.parts.map((part, index) =>
              part.type === "text" ? (
                // A part has no id of its own; the text parts of one message keep their order.
                // biome-ignore lint/suspicious/noArrayIndexKey: parts are append-only within a message
                <p key={index} className="whitespace-pre-wrap">
                  {part.text}
                </p>
              ) : null,
            )}
          </li>
        ))}
      </ul>

      {/* The element is always rendered: a live region added later may not be announced. */}
      <output aria-live="polite" className="min-h-6 text-sm text-neutral-600">
        {isResponding ? "Generating…" : ""}
      </output>

      {/* Rendered only on `error`, so it is announced when it appears. A new request leaves
          `error`, which removes it (6.3). */}
      {status === "error" ? (
        <p role="alert" className="text-sm text-red-700">
          {ERROR_TEXT}
        </p>
      ) : null}

      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          aria-label="Message"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          className="flex-1 rounded border border-neutral-400 px-3 py-2"
        />
        <button
          type="submit"
          disabled={!canSend}
          className="rounded bg-neutral-900 px-4 py-2 text-white disabled:opacity-50"
        >
          Send
        </button>
        <button
          type="button"
          disabled={!isResponding}
          onClick={() => {
            void stop();
          }}
          className="rounded border border-neutral-400 px-4 py-2 disabled:opacity-50"
        >
          Stop
        </button>
        <button
          type="button"
          disabled={!canRegenerate}
          onClick={() => {
            void regenerate();
          }}
          className="rounded border border-neutral-400 px-4 py-2 disabled:opacity-50"
        >
          Regenerate
        </button>
      </form>
    </section>
  );
}
