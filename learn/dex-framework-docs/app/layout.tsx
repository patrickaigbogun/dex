import { RootProvider } from 'fumadocs-ui/provider/next';
import './global.css';
import { Fira_Code, Inter } from 'next/font/google';
import type { Metadata } from 'next';

const baseUrl = new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000');

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
});

const firaCode = Fira_Code({
  subsets: ['latin'],
  variable: '--font-fira-code',
});

export const metadata: Metadata = {
  metadataBase: baseUrl,
  title: {
    default: 'Dex',
    template: '%s | Dex Docs',
  },
  description:
    'Dex is a meta-framework for building software for the web. The framework for agents and their human companion.',
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${firaCode.variable}`}
      suppressHydrationWarning
    >
      <body className="flex flex-col min-h-screen font-sans">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
