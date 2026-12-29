import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AXIOM — Think clearly. Know better.',
  description:
    'AXIOM is an AI assistant built around intellectual honesty, independent reasoning, live web research and privacy. Chats stay in your browser.',
  applicationName: 'AXIOM',
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0c0d0f',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
