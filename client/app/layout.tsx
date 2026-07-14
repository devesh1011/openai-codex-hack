import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "../public/style.css";

export const metadata: Metadata = {
  title: "Loopcheck — Loop Canvas",
  description: "Author and test bounded Codex loops.",
};

export const viewport: Viewport = { themeColor: "#101312" };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
