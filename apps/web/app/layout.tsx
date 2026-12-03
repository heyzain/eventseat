import type { Metadata } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import tokens from '../../../design-tokens.json';
import './globals.css';

export const metadata: Metadata = {
  title: 'EventSeat',
  description: 'EventSeat ticketing platform',
};

const theme = {
  '--eventseat-canvas': tokens.color.background.canvas,
  '--eventseat-text': tokens.color.text.primary,
  '--eventseat-accent': tokens.color.brand.primary,
} as CSSProperties;

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body style={theme}>{children}</body>
    </html>
  );
}
