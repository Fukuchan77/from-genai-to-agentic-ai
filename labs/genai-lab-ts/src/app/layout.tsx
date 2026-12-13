import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "genai-lab-ts" };

// No next/font/google or other network-backed feature: unit and E2E runs must work offline.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
