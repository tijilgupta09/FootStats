import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/providers/Providers';
import { BroadcastHeader } from '@/components/layout/BroadcastHeader';

export const metadata: Metadata = {
  title: 'FootStats | Tactical Broadcast Command Center',
  description:
    'Real-time football broadcast telemetry, live Dixon-Coles win probabilities, tactical pitch maps, and momentum analytics.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#070B0E] text-slate-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {/* Stadium floodlight & tactical pitch grid backdrop */}
        <div className="pointer-events-none fixed inset-0 z-0 bg-tactical-grid" />
        <div className="pointer-events-none fixed inset-0 z-0 stadium-floodlights" />

        <div className="relative z-10 flex min-h-screen flex-col">
          <Providers>
            <BroadcastHeader />
            <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6">
              {children}
            </main>
          </Providers>
        </div>
      </body>
    </html>
  );
}
