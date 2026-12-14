import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/providers/Providers';
import { BroadcastHeader } from '@/components/layout/BroadcastHeader';

export const metadata: Metadata = {
  title: 'FootStats | Live Football Scores, xG & Standings',
  description:
    'Live football scoreboard, real-time match telemetry, expected goals (xG), lineups, and win-probability analytics.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#0D1117] text-[#E6EDF3] antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        <div className="flex min-h-screen flex-col">
          <Providers>
            <BroadcastHeader />
            <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-4 sm:px-6 sm:py-5">
              {children}
            </main>
          </Providers>
        </div>
      </body>
    </html>
  );
}
