import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Blocks,
  Globe,
  Layers,
  Rocket,
  Terminal,
} from 'lucide-react';

const capabilities = [
  {
    name: 'The Dex CLI',
    href: '/docs/cli',
    icon: Terminal,
    description:
      'A core part of Dex. Built so you and your agents can interact with Dex purely from the terminal, from starting a project and adding features to shaping and building your codebase.',
  },
  {
    name: 'Pages and Routing',
    href: '/docs/router',
    icon: Layers,
    description:
      'Add a file and you have a page. Nested layouts, dynamic paths, page metadata, and data loading all follow the folder structure of your project.',
  },
  {
    name: 'APIs, Server, and Typed Client',
    href: '/docs/server',
    icon: Globe,
    description:
      'Write backend endpoints right next to your pages and call them with a typed API client that stays in sync with your routes, with logging and security defaults already wired.',
  },
  {
    name: 'Adapters',
    href: '/docs/adapters',
    icon: Blocks,
    description:
      'Add a database, authentication, file storage, email, caching, or background jobs with a single command when your app needs them.',
  },
  {
    name: 'Core Concepts',
    href: '/docs/core-concepts',
    icon: BookOpen,
    description:
      'A short course on the mentality behind Dex, so the structure and conventions make sense before you write much code.',
  },
  {
    name: 'Deployment',
    href: '/docs/deployment',
    icon: Rocket,
    description:
      'Build your application once and deploy it wherever you prefer, from a container or VPS to hosted platforms.',
  },
];

export default function HomePage() {
  return (
    <main className="flex-1">
      <section className="relative overflow-hidden border-b border-fd-border">
        <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
          <div className="mx-auto max-w-3xl text-center">
            <h1 className="text-4xl font-bold tracking-tight text-fd-foreground sm:text-6xl">
              The framework for agents and their human companion.
            </h1>

            <p className="mt-6 text-base leading-relaxed text-fd-muted-foreground sm:text-lg">
              Dex is a meta-framework for building software for the web. It handles the wiring,
              structure, and repetition so your codebase stays clear and calm to work in, for you
              and for the agents working alongside you.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <Link
                href="/docs"
                className="inline-flex items-center gap-2 rounded-lg bg-fd-primary px-5 py-2.5 text-sm font-semibold text-fd-primary-foreground transition-opacity hover:opacity-90"
              >
                <span>Read the docs</span>
                <ArrowRight className="size-4" />
              </Link>
              <Link
                href="/docs/getting-started/your-first-app"
                className="inline-flex items-center gap-2 rounded-lg border border-fd-border bg-fd-card px-5 py-2.5 text-sm font-semibold text-fd-foreground transition-colors hover:bg-fd-accent"
              >
                <BookOpen className="size-4" />
                <span>Start a project</span>
              </Link>
            </div>
          </div>

          <div className="mx-auto mt-12 max-w-3xl overflow-hidden rounded-xl border border-fd-border bg-fd-card shadow-sm">
            <div className="flex items-center justify-between border-b border-fd-border bg-fd-secondary/40 px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-fd-muted-foreground">
                <Terminal className="size-3.5" />
                <span>Quick Start</span>
              </div>
              <span className="text-xs text-fd-muted-foreground">macOS &amp; Linux</span>
            </div>
            <pre className="overflow-x-auto p-5 text-sm leading-relaxed text-fd-foreground">
              <code>{`# Install the Dex CLI
curl -fsSL https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.sh | bash

# Create a project and start working
dex scaffold my-app && cd my-app && dex start`}</code>
            </pre>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16 sm:py-20">
        <div className="mb-10 max-w-2xl">
          <h2 className="text-2xl font-bold tracking-tight text-fd-foreground sm:text-3xl">
            What Dex handles for you
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground sm:text-base">
            You should not have to assemble five separate tools just to start building. Dex brings
            the everyday parts of a web application together under one roof, with each piece
            staying out of your way until you need it.
          </p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {capabilities.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className="group flex flex-col justify-between rounded-xl border border-fd-border bg-fd-card p-6 transition-colors hover:border-fd-primary/50 hover:bg-fd-accent/40"
              >
                <div>
                  <div className="mb-4 inline-flex size-10 items-center justify-center rounded-lg border border-fd-border bg-fd-secondary/60 text-fd-foreground">
                    <Icon className="size-5" />
                  </div>
                  <h3 className="text-lg font-semibold text-fd-foreground">{item.name}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">
                    {item.description}
                  </p>
                </div>

                <div className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-fd-primary">
                  <span>Read about {item.name}</span>
                  <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="border-t border-fd-border bg-fd-secondary/20">
        <div className="mx-auto max-w-6xl px-6 py-16 sm:py-20">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-bold tracking-tight text-fd-foreground sm:text-3xl">
              Familiar from day one
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-fd-muted-foreground sm:text-base">
              If you have spent time with Nuxt 4, React, Next.js App Router, or Laravel 10-12, Dex
              will feel familiar right away. It taps into well-supported ecosystems like Bun,
              React, and Elysia so your existing libraries work naturally, while keeping the
              complexity of setting them up out of your way.
            </p>
            <div className="mt-6">
              <Link
                href="/docs"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-fd-primary hover:underline"
              >
                <span>Read the introduction</span>
                <ArrowRight className="size-4" />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
