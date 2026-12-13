import { expect, type Page, test } from "./fixtures";
import { installStreamingChat } from "./helpers/chat-mock";

// The one @smoke test of stage 3. It proves two things against a mock that holds the
// reply open and stays willing to send more text:
//   (1) text shows on screen before the reply is complete, and
//   (2) after Stop, the screen's text does not grow, although the mock still delivers a piece.
// No fixed waits: every step waits on the mock's state or on the screen's state.

const TEXT_ID = "text-1";
const PIECE_1 = "Hel";
const PIECE_2 = "lo, wor";
const PIECE_3 = "ld!";

/**
 * Resolves once React has hydrated the message box. Next's dev server compiles the page's client code
 * on the first browser visit, and a click before hydration is a native form submit that the page's
 * `fetch` never sees. WebKit is slower than Chromium to get there, which made this test time out in
 * `waitForRequest` on a cold server. React stamps every hydrated DOM node with a `__reactFiber$…` key.
 */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const box = document.querySelector("textarea, input[type='text'], input:not([type])");
    return box !== null && Object.keys(box).some((key) => key.startsWith("__reactFiber$"));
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

test("streams the reply piece by piece and adds no text after Stop @smoke", async ({ page }) => {
  const chat = await installStreamingChat(page);
  await page.goto("/");
  await waitForHydration(page);

  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Hello");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  // The page's request reached this test's mock, not the real route (ADR 3-11).
  const request = await chat.waitForRequest();
  expect(request.body).toMatchObject({
    trigger: "submit-message",
    messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }],
  });

  const conversation = page.getByRole("list", { name: "Conversation", exact: true });
  const assistantMessage = conversation.getByRole("listitem").filter({ hasText: "Assistant" });
  // `toHaveText` with a string matches the whole text of the element, not a part of it.
  const assistantText = assistantMessage.locator("p");

  // Piece 1. No part that completes the reply has been sent, so any text on screen is partial.
  await chat.push({ type: "start" });
  await chat.push({ type: "text-start", id: TEXT_ID });
  await chat.push({ type: "text-delta", id: TEXT_ID, delta: PIECE_1 });
  await expect(assistantText).toHaveText(PIECE_1);

  // Piece 2, still without text-end, finish-step, finish or [DONE].
  await chat.push({ type: "text-delta", id: TEXT_ID, delta: PIECE_2 });
  await expect(assistantText).toHaveText(PIECE_1 + PIECE_2);

  // Stop. Wait for the positive state (Stop disabled, Send enabled), not for a fixed time.
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

  // The page's signal fired. The mock itself never looks at it and still accepts pieces.
  await expect.poll(() => chat.wasAborted()).toBe(true);

  // Piece 3. The return value is true or false depending on timing, so it is recorded only (r2 L8).
  await chat.push({ type: "text-delta", id: TEXT_ID, delta: PIECE_3 });
  await afterRender(page);

  // The text is exactly pieces 1 and 2 joined.
  await expect(assistantText).toHaveText(PIECE_1 + PIECE_2);
  await expect(conversation).not.toContainText(PIECE_3);
});
