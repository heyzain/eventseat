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
  '--eventseat-accent-ink': tokens.color.brand.primaryText,
  '--eventseat-surface': tokens.color.background.surface,
  '--eventseat-elevated': tokens.color.background.surfaceElevated,
  '--eventseat-secondary': tokens.color.text.secondary,
  '--eventseat-border': tokens.color.border.default,
  '--eventseat-ticket-paper': tokens.color.background.ticketPaper,
  '--eventseat-ticket-ink': tokens.color.text.onLightSurface,
  '--eventseat-active-border': tokens.color.border.active,
  '--eventseat-active-glow': tokens.effects.activeCardGlow,
} as CSSProperties;

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body style={theme}>{children}</body>
    </html>
  );
}
