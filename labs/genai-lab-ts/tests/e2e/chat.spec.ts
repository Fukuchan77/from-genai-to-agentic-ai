import { expect, type Page, test } from "./fixtures";
import {
  installStreamingChat,
  routeChat,
  type StreamingChatControl,
  sseReply,
} from "./helpers/chat-mock";

// The E2E tests of the chat screen that are not @smoke. Two mocks, one per kind of
// check:
//   `routeChat`            answers each request at once, for what the page sends and shows (3.1, 3.3,
//                          3.4, 3.5, 3.9) and for the failures of the route;
//   `installStreamingChat` holds a reply open and feeds it piece by piece, for what the page does while
//                          it responds.
// Every test asserts that its own mock received the request (ADR 3-11), looks elements up by role and
// name, and waits on the mock's state or the screen's state, never on a fixed time.

const TEXT_ID = "text-1";
const ERROR_TEXT = "The response could not be generated.";
// Text that a server-side failure might carry. The screen must never show it (plan: "error.message は
// 描かない"), so a test that sends it also looks for it on the page.
const LEAKED_DETAIL = "SECRET-FAILURE-DETAIL";

function locators(page: Page) {
  const conversation = page.getByRole("list", { name: "Conversation", exact: true });
  return {
    messages: conversation.getByRole("listitem"),
    input: page.getByRole("textbox", { name: "Message", exact: true }),
    send: page.getByRole("button", { name: "Send", exact: true }),
    stop: page.getByRole("button", { name: "Stop", exact: true }),
    regenerate: page.getByRole("button", { name: "Regenerate", exact: true }),
    // Playwright gives `status` and `alert` no name from their content, so a lookup by `{ name }` would
    // match nothing and a `toHaveCount(0)` would pass for the wrong reason (plan review r2 M1).
    liveRegion: page.getByRole("status"),
    generating: page.getByRole("status").filter({ hasText: "Generating…" }),
    errorNotice: page.getByRole("alert").filter({ hasText: ERROR_TEXT }),
  };
}

/**
 * Opens the page and waits until React has hydrated the form: a click before that would submit the
 * form natively and reload the page.
 */
async function openChat(page: Page): Promise<void> {
  await page.goto("/");
  await waitForHydration(page);
}

/**
 * Polls with a cancelable `submit` event on the (empty) form. Once React has hydrated, `handleSubmit`
 * calls `preventDefault()` first and then returns on the blank input, so nothing is sent; before
 * hydration nothing handles the event, `defaultPrevented` stays false, and a synthetic event never
 * submits the form natively. This relies on the form's behavior, not on React internals.
 */
function waitForHydration(page: Page): Promise<unknown> {
  return page.waitForFunction(() => {
    const form = document.querySelector("form");
    if (form === null) return false;
    const probe = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(probe);
    return probe.defaultPrevented;
  });
}

/** Resolves after the browser has painted twice, so React has rendered what was already delivered. */
function afterRender(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

function escapeRegExp(text: string): RegExp["source"] {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The whole text of one list item: its label ("You" or "Assistant"), then the message text. */
function message(label: "You" | "Assistant", text: string): RegExp {
  return new RegExp(`^${label}\\s*${escapeRegExp(text)}$`);
}

/** The `messages` array of a request body (empty when the body has none). */
function messagesOf(body: unknown): { role: string }[] {
  return (body as { messages?: { role: string }[] } | null)?.messages ?? [];
}

/** The roles of the messages in a request body, in order. */
function rolesOf(body: unknown): string[] {
  return messagesOf(body).map((entry) => entry.role);
}

/** Starts a streamed reply: the parts up to the first piece of text. */
async function startReply(chat: StreamingChatControl, firstPiece: string): Promise<void> {
  await chat.push({ type: "start" });
  await chat.push({ type: "text-start", id: TEXT_ID });
  await chat.push({ type: "text-delta", id: TEXT_ID, delta: firstPiece });
}

/** Ends a streamed reply in the order of the real `streamChat` output. */
async function endReply(chat: StreamingChatControl): Promise<void> {
  await chat.push({ type: "text-end", id: TEXT_ID });
  await chat.push({ type: "finish-step" });
  await chat.finish();
}

/** The part that the real route sends when the generation fails (`start` ... `error`). */
function streamError(errorText: string): object {
  return { type: "error", errorText };
}

/** The ways a reply that `startReply` opened can end. */
type Ending = "completes" | "is stopped" | "fails";

/**
 * Brings an open reply to the given end and waits, by the screen's state, until the screen has reacted
 * to it. A stopped reply is also waited on through the mock (`wasAborted`).
 */
async function endOpenReply(page: Page, chat: StreamingChatControl, ending: Ending): Promise<void> {
  const { stop, generating, errorNotice } = locators(page);
  switch (ending) {
    case "completes":
      await endReply(chat);
      break;
    case "is stopped":
      await stop.click();
      await expect(stop).toBeDisabled();
      await expect.poll(() => chat.wasAborted()).toBe(true);
      break;
    case "fails":
      await chat.push(streamError(LEAKED_DETAIL));
      await expect(errorNotice).toHaveCount(1);
      break;
  }
  await expect(generating).toHaveCount(0);
}

test.describe("with a reply that arrives at once (routeChat)", () => {
  test("sending adds the text as a user message, empties the input, and posts the request (3.1)", async ({
    page,
  }) => {
    const requests = await routeChat(page, () => ({
      status: 200,
      body: sseReply(["Hi", " there"]),
    }));
    await openChat(page);
    const { messages, input, send } = locators(page);

    await input.fill("Hello");
    await send.click();

    await expect(messages).toHaveText([message("You", "Hello"), message("Assistant", "Hi there")]);
    await expect(input).toHaveValue("");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toMatchObject({
      trigger: "submit-message",
      messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }],
    });
  });

  test("messages are in the order they were sent and received, told apart by label (3.3)", async ({
    page,
  }) => {
    const replies = ["First answer", "Second answer"];
    const requests = await routeChat(page, (_request, index) => ({
      status: 200,
      body: sseReply([replies[index] ?? ""]),
    }));
    await openChat(page);
    const { messages, input, send, generating } = locators(page);

    await input.fill("First question");
    await send.click();
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
    ]);
    await expect(generating).toHaveCount(0);

    await input.fill("Second question");
    await send.click();

    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
      message("You", "Second question"),
      message("Assistant", "Second answer"),
    ]);
    expect(requests).toHaveLength(2);
  });

  test("the second request carries every earlier user and assistant message (3.4)", async ({
    page,
  }) => {
    const replies = ["First answer", "Second answer"];
    const requests = await routeChat(page, (_request, index) => ({
      status: 200,
      body: sseReply([replies[index] ?? ""]),
    }));
    await openChat(page);
    const { messages, input, send, generating } = locators(page);

    await input.fill("First question");
    await send.click();
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
    ]);
    await expect(generating).toHaveCount(0);

    await input.fill("Second question");
    await send.click();
    await expect(messages).toHaveCount(4);
    await expect(generating).toHaveCount(0);

    expect(requests).toHaveLength(2);
    // An array in `toMatchObject` must match in length, so no message is missing and none is extra.
    expect(requests[1]?.body).toMatchObject({
      trigger: "submit-message",
      messages: [
        { role: "user", parts: [{ type: "text", text: "First question" }] },
        { role: "assistant", parts: [{ type: "text", text: "First answer" }] },
        { role: "user", parts: [{ type: "text", text: "Second question" }] },
      ],
    });
  });

  test("an empty or whitespace-only input sends no request and leaves the list alone (3.5)", async ({
    page,
  }) => {
    const requests = await routeChat(page, () => ({ status: 200, body: sseReply(["Fine"]) }));
    await openChat(page);
    const { messages, input, send, generating } = locators(page);

    // Empty, by the button and by Enter; then whitespace only, by the button and by Enter.
    await send.click();
    await input.press("Enter");
    await input.fill("   ");
    await send.click();
    await input.press("Enter");

    // A real message as the positive control. Had any of the sends above reached the mock, the first
    // request, or the list, would show it. Nothing else is waited on, so no fixed wait is needed.
    await input.fill("Real");
    await send.click();
    await expect(messages).toHaveText([message("You", "Real"), message("Assistant", "Fine")]);
    await expect(generating).toHaveCount(0);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toMatchObject({
      messages: [{ role: "user", parts: [{ type: "text", text: "Real" }] }],
    });
  });

  test("a reload starts with an empty conversation (3.9)", async ({ page }) => {
    const requests = await routeChat(page, () => ({ status: 200, body: sseReply(["Welcome"]) }));
    await openChat(page);
    const { messages, input, send } = locators(page);

    await input.fill("Remember me");
    await send.click();
    await expect(messages).toHaveText([
      message("You", "Remember me"),
      message("Assistant", "Welcome"),
    ]);

    await page.reload();
    await waitForHydration(page);
    await expect(messages).toHaveCount(0);

    // The history the page sends after the reload is the new one only.
    await input.fill("Again");
    await send.click();
    await expect(messages).toHaveText([message("You", "Again"), message("Assistant", "Welcome")]);
    expect(requests).toHaveLength(2);
    expect(rolesOf(requests[1]?.body)).toEqual(["user"]);
    expect(requests[1]?.body).toMatchObject({
      messages: [{ parts: [{ type: "text", text: "Again" }] }],
    });
  });

  const routeFailures = [
    { name: "a non-success status", reply: { status: 500, body: LEAKED_DETAIL } },
    { name: "a refused connection", reply: { abort: "connectionrefused" } },
  ] as const;

  for (const { name, reply } of routeFailures) {
    test(`${name} shows the fixed error text and Regenerate, and Send stays usable (6.1)`, async ({
      page,
    }) => {
      const requests = await routeChat(page, () => reply);
      await openChat(page);
      const { messages, input, send, regenerate, generating, errorNotice } = locators(page);

      await input.fill("Hello");
      await send.click();

      // The alert has to say exactly the fixed text: the status body (or the network error) is not shown.
      await expect(errorNotice).toHaveCount(1);
      await expect(errorNotice).toHaveText(ERROR_TEXT);
      await expect(generating).toHaveCount(0);
      await expect(regenerate).toBeEnabled();
      await expect(send).toBeEnabled();
      await expect(input).toBeEnabled();
      await expect(messages).toHaveText([message("You", "Hello")]);
      await expect(page.locator("body")).not.toContainText(LEAKED_DETAIL);
      expect(requests).toHaveLength(1);
    });
  }

  test("after a failed first request Regenerate resends the same history, keeping the user message, and the error text goes (5.4, 6.3)", async ({
    page,
  }) => {
    const requests = await routeChat(page, (_request, index) =>
      index === 0
        ? { status: 500, body: LEAKED_DETAIL }
        : { status: 200, body: sseReply(["Recovered"]) },
    );
    await openChat(page);
    const { messages, input, send, regenerate, generating, errorNotice } = locators(page);

    await input.fill("Hello");
    await send.click();
    await expect(errorNotice).toHaveCount(1);
    await expect(regenerate).toBeEnabled();
    await expect(messages).toHaveText([message("You", "Hello")]);
    expect(requests).toHaveLength(1);

    await regenerate.click();

    // The user message stays and the reply lands after it; the error text is gone.
    await expect(messages).toHaveText([message("You", "Hello"), message("Assistant", "Recovered")]);
    await expect(generating).toHaveCount(0);
    await expect(errorNotice).toHaveCount(0);
    expect(requests).toHaveLength(2);
    // The same history as the first request, with the regenerate trigger. An array in `toMatchObject`
    // must match in length, so the user message is neither dropped nor doubled.
    expect(requests[1]?.body).toMatchObject({
      trigger: "regenerate-message",
      messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }],
    });
    expect(messagesOf(requests[1]?.body)).toEqual(messagesOf(requests[0]?.body));
  });

  test("the error text goes when a new message is sent after a failure (6.3)", async ({ page }) => {
    const requests = await routeChat(page, (_request, index) =>
      index === 0
        ? { status: 500, body: LEAKED_DETAIL }
        : { status: 200, body: sseReply(["Fine"]) },
    );
    await openChat(page);
    const { messages, input, send, generating, errorNotice } = locators(page);

    await input.fill("Hello");
    await send.click();
    await expect(errorNotice).toHaveCount(1);
    // Sending is accepted again.
    await expect(send).toBeEnabled();

    await input.fill("Again");
    await send.click();

    await expect(messages).toHaveText([
      message("You", "Hello"),
      message("You", "Again"),
      message("Assistant", "Fine"),
    ]);
    await expect(generating).toHaveCount(0);
    await expect(errorNotice).toHaveCount(0);
    expect(requests).toHaveLength(2);
    expect(rolesOf(requests[1]?.body)).toEqual(["user", "user"]);
  });

  const limitErrors = [
    {
      name: "413 payload-too-large",
      status: 413,
      code: "payload-too-large",
      headers: { "content-type": "application/json" } as Record<string, string>,
    },
    {
      name: "429 rate-limit-exceeded with Retry-After",
      status: 429,
      code: "rate-limit-exceeded",
      headers: {
        "content-type": "application/json",
        "retry-after": "30",
      } as Record<string, string>,
    },
  ] as const;

  for (const { name, status, code, headers } of limitErrors) {
    test(`a mocked ${name} response shows the fixed error, hides internal details, and recovers on next send (spec 008, 8.8)`, async ({
      page,
    }) => {
      let count = 0;
      await page.route("**/api/chat", async (route) => {
        if (route.request().method() !== "POST") {
          await route.fallback();
          return;
        }
        count += 1;
        if (count === 1) {
          await route.fulfill({
            status,
            headers,
            body: JSON.stringify({ error: code, detail: LEAKED_DETAIL }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "x-vercel-ai-ui-message-stream": "v1",
          },
          body: sseReply(["Recovered"]),
        });
      });

      await openChat(page);
      const { messages, input, send, generating, errorNotice } = locators(page);

      await input.fill("Hello");
      await send.click();

      await expect(errorNotice).toHaveCount(1);
      await expect(errorNotice).toHaveText(ERROR_TEXT);
      await expect(generating).toHaveCount(0);
      await expect(send).toBeEnabled();
      await expect(input).toBeEnabled();
      await expect(page.locator("body")).not.toContainText(LEAKED_DETAIL);
      await expect(page.locator("body")).not.toContainText(code);
      expect(count).toBe(1);

      await input.fill("Try again");
      await send.click();

      await expect(messages).toHaveText([
        message("You", "Hello"),
        message("You", "Try again"),
        message("Assistant", "Recovered"),
      ]);
      await expect(generating).toHaveCount(0);
      await expect(errorNotice).toHaveCount(0);
      expect(count).toBe(2);
    });
  }
});

test.describe("with a reply that is held open (installStreamingChat)", () => {
  test("while responding, Send is disabled and Enter sends nothing (3.6)", async ({ page }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { messages, input, send, generating } = locators(page);

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await startReply(chat, "Hi");
    await expect(messages).toHaveCount(2);
    await expect(generating).toHaveCount(1);

    // The input stays usable while the reply is open; only sending is refused.
    await expect(input).toBeEnabled();
    await expect(send).toBeDisabled();
    await input.fill("Second");
    await input.press("Enter");
    await afterRender(page);
    expect(await chat.requestCount()).toBe(1);
    await expect(messages).toHaveCount(2);

    // The browser itself drops Enter while the form's default button (Send) is disabled, so Enter alone
    // never reaches the submit handler. A programmatic submit does reach it, and the handler must
    // refuse it too: without this step a handler that ignores `status` would pass this test.
    await input.evaluate((element: HTMLInputElement) => element.form?.requestSubmit());
    await afterRender(page);
    expect(await chat.requestCount()).toBe(1);
    await expect(messages).toHaveCount(2);

    // Once the reply ends, the same Enter sends. The first request was the only one until now.
    await endReply(chat);
    await expect(send).toBeEnabled();
    await expect(generating).toHaveCount(0);
    await input.press("Enter");
    const second = await chat.waitForRequest(2);
    expect(rolesOf(second.body)).toEqual(["user", "assistant", "user"]);
    expect(await chat.requestCount()).toBe(2);
  });

  test("a live region is there before the reply and says Generating… only while it lasts (3.7)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { input, send, liveRegion, generating } = locators(page);

    // The element exists, and is polite, before any response: a live region that is added later may
    // not be announced.
    await expect(liveRegion).toHaveCount(1);
    await expect(liveRegion).toHaveAttribute("aria-live", "polite");
    await expect(generating).toHaveCount(0);

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await expect(generating).toHaveCount(1);

    await startReply(chat, "Hi");
    await expect(generating).toHaveCount(1);

    await endReply(chat);
    await expect(generating).toHaveCount(0);
    // The same element stays; only its text goes.
    await expect(liveRegion).toHaveCount(1);
  });

  test("Stop is operable only while a response is in progress (4.1)", async ({ page }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { input, send, stop } = locators(page);

    await expect(stop).toBeDisabled();

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await expect(stop).toBeEnabled();

    await startReply(chat, "Hi");
    await expect(stop).toBeEnabled();

    await endReply(chat);
    await expect(stop).toBeDisabled();
  });

  test("after Stop there is no error text, and sending and Regenerate are accepted again (4.3)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { messages, input, send, stop, regenerate, generating, errorNotice } = locators(page);

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await startReply(chat, "Hel");
    await expect(messages).toHaveCount(2);

    await stop.click();
    // Wait for the positive state first: a `toHaveCount(0)` on the error text alone would also pass
    // before the screen had reacted to Stop.
    await expect(stop).toBeDisabled();
    await expect(generating).toHaveCount(0);
    await expect(send).toBeEnabled();
    await expect(regenerate).toBeEnabled();
    await expect.poll(() => chat.wasAborted()).toBe(true);
    await afterRender(page);
    await expect(errorNotice).toHaveCount(0);

    // Sending works again, with the stopped reply kept in the history.
    await input.fill("Second");
    await send.click();
    const second = await chat.waitForRequest(2);
    expect(rolesOf(second.body)).toEqual(["user", "assistant", "user"]);
    await expect(errorNotice).toHaveCount(0);
  });

  test("Regenerate is off with no user message and while responding, and on otherwise (5.1)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { input, send, regenerate, generating } = locators(page);

    // The status is `ready` here, but there is no user message yet, so there is nothing to regenerate.
    await expect(regenerate).toBeVisible();
    await expect(regenerate).toBeDisabled();

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    // `submitted`: the request is out and no piece has arrived.
    await expect(generating).toHaveCount(1);
    await expect(regenerate).toBeDisabled();

    // `streaming`: a piece has arrived and the reply is still open.
    await startReply(chat, "Hi");
    await expect(generating).toHaveCount(1);
    await expect(regenerate).toBeDisabled();

    // `ready` with a user message.
    await endReply(chat);
    await expect(generating).toHaveCount(0);
    await expect(regenerate).toBeEnabled();
  });

  for (const ending of ["completes", "is stopped", "fails"] as const) {
    test(`Regenerate removes the last assistant message and the next request omits it, when the reply ${ending} (5.2)`, async ({
      page,
    }) => {
      const chat = await installStreamingChat(page);
      await openChat(page);
      const { messages, input, send, regenerate, generating } = locators(page);

      await input.fill("Hello");
      await send.click();
      await chat.waitForRequest(1);
      await startReply(chat, "Old answer");
      await expect(messages).toHaveText([
        message("You", "Hello"),
        message("Assistant", "Old answer"),
      ]);
      await endOpenReply(page, chat, ending);
      // Whatever the end, the text shown so far is kept until Regenerate is pressed.
      await expect(messages).toHaveText([
        message("You", "Hello"),
        message("Assistant", "Old answer"),
      ]);
      await expect(regenerate).toBeEnabled();

      await regenerate.click();

      const second = await chat.waitForRequest(2);
      await expect(messages).toHaveText([message("You", "Hello")]);
      expect(second.body).toMatchObject({
        trigger: "regenerate-message",
        messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }],
      });
      expect(rolesOf(second.body)).toEqual(["user"]);
      expect(JSON.stringify(second.body)).not.toContain("Old answer");
      expect(await chat.requestCount()).toBe(2);

      // The new reply takes the place of the removed one.
      await startReply(chat, "New answer");
      await endReply(chat);
      await expect(messages).toHaveText([
        message("You", "Hello"),
        message("Assistant", "New answer"),
      ]);
      await expect(generating).toHaveCount(0);
    });
  }

  test("the regenerated reply takes the removed message's place and shows from the first piece (5.3)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { messages, input, send, regenerate, generating } = locators(page);

    await input.fill("First question");
    await send.click();
    await chat.waitForRequest(1);
    await startReply(chat, "First answer");
    await endReply(chat);
    await expect(generating).toHaveCount(0);

    await input.fill("Second question");
    await send.click();
    await chat.waitForRequest(2);
    await startReply(chat, "Second answer");
    await endReply(chat);
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
      message("You", "Second question"),
      message("Assistant", "Second answer"),
    ]);
    await expect(generating).toHaveCount(0);

    await regenerate.click();
    const third = await chat.waitForRequest(3);
    // Only the last assistant message goes; the first turn stays, in the request and on the screen.
    expect(rolesOf(third.body)).toEqual(["user", "assistant", "user"]);
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
      message("You", "Second question"),
    ]);

    // The first piece shows at once, in the removed message's position, while the reply is open.
    await startReply(chat, "Redo");
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
      message("You", "Second question"),
      message("Assistant", "Redo"),
    ]);
    await expect(generating).toHaveCount(1);
    await chat.push({ type: "text-delta", id: TEXT_ID, delta: " again" });
    await expect(messages).toHaveText([
      message("You", "First question"),
      message("Assistant", "First answer"),
      message("You", "Second question"),
      message("Assistant", "Redo again"),
    ]);
    await expect(generating).toHaveCount(1);

    await endReply(chat);
    await expect(generating).toHaveCount(0);
    expect(await chat.requestCount()).toBe(3);
  });

  test("an error part keeps the text shown so far and shows the fixed error text and Regenerate (6.2, 6.6)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { messages, input, send, regenerate, generating, errorNotice } = locators(page);

    // No error text before there is an error.
    await expect(errorNotice).toHaveCount(0);

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await startReply(chat, "Partial answer");
    await expect(messages).toHaveText([
      message("You", "Hello"),
      message("Assistant", "Partial answer"),
    ]);
    // Positive control: the reply is open, and there is still no error text.
    await expect(generating).toHaveCount(1);
    await expect(errorNotice).toHaveCount(0);

    // The stream says it failed, with text that the screen must not show.
    await chat.push(streamError(LEAKED_DETAIL));

    // `alert` is the role that assistive technology announces when the element appears.
    await expect(errorNotice).toHaveCount(1);
    await expect(errorNotice).toBeVisible();
    await expect(errorNotice).toHaveText(ERROR_TEXT);
    await expect(messages).toHaveText([
      message("You", "Hello"),
      message("Assistant", "Partial answer"),
    ]);
    await expect(generating).toHaveCount(0);
    await expect(regenerate).toBeEnabled();
    await expect(send).toBeEnabled();
    await expect(page.locator("body")).not.toContainText(LEAKED_DETAIL);
    expect(await chat.requestCount()).toBe(1);
  });

  test("the error text goes as soon as a new request starts, by sending or by Regenerate (6.3)", async ({
    page,
  }) => {
    const chat = await installStreamingChat(page);
    await openChat(page);
    const { messages, input, send, regenerate, errorNotice } = locators(page);

    await input.fill("Hello");
    await send.click();
    await chat.waitForRequest(1);
    await startReply(chat, "Partial");
    await chat.push(streamError(LEAKED_DETAIL));
    await expect(errorNotice).toHaveCount(1);

    // Send: the error text is gone while the new reply is still open and has sent nothing.
    await input.fill("Again");
    await send.click();
    await chat.waitForRequest(2);
    await expect(errorNotice).toHaveCount(0);
    await expect(messages).toHaveCount(3);

    // The error text can come back, and Regenerate removes it the same way.
    await startReply(chat, "Partial again");
    await chat.push(streamError(LEAKED_DETAIL));
    await expect(errorNotice).toHaveCount(1);
    await expect(regenerate).toBeEnabled();

    await regenerate.click();
    await chat.waitForRequest(3);
    await expect(errorNotice).toHaveCount(0);
    expect(await chat.requestCount()).toBe(3);
  });
});
