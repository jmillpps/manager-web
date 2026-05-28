import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Manager",
  description: "Local project management for agent workflows"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

