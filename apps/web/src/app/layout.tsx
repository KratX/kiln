import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Kiln — Ephemeral Cloud Sandbox & Preview Engine',
  description:
    'Dual-backend multi-language sandbox runner (WASM + gVisor) and automated GitHub repo preview deployments.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased bg-[#0b0d11] text-[#e6e8ec]">{children}</body>
    </html>
  );
}
