export const metadata = {
  title: "Loopcheck — Loop Canvas",
  description: "Author and test bounded Codex loops.",
};

export const viewport = { themeColor: "#101312" };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head><link rel="stylesheet" href="/style.css" /></head>
      <body>{children}</body>
    </html>
  );
}
