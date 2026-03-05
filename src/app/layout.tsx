import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Wellness Radar Dashboard',
  description: 'Science-led wellness intelligence dashboard for Indian D2C founders'
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
