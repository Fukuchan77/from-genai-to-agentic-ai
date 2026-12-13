import { Chat } from "./chat";

// A React Server Component: it calls no AI and reads no environment variable. Only `<Chat />` is a
// client component.
export default function HomePage() {
  return (
    <main>
      <h1 className="p-4 text-2xl font-semibold">genai-lab-ts</h1>
      <Chat />
    </main>
  );
}
