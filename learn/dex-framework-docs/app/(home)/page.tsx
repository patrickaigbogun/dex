import Link from 'next/link';
import { ArrowRight, BookOpen, Terminal } from 'lucide-react';
import {
  DexAuthIcon,
  DexCacheIcon,
  DexCliIcon,
  DexClientIcon,
  DexConceptsIcon,
  DexDatabaseIcon,
  DexDeployIcon,
  DexDevIcon,
  DexLoggingIcon,
  DexMailIcon,
  DexQueueIcon,
  DexRoutingIcon,
  DexServerIcon,
  DexStorageIcon,
  DexValidationIcon,
} from '@/components/dex-feature-icons';

const features = [
  {
    name: 'Core Concepts',
    href: '/docs/core-concepts',
    icon: DexConceptsIcon,
    description:
      'A short course on the mentality behind Dex so you can hold the whole framework in your head.',
  },
  {
    name: 'CLI',
    href: '/docs/cli',
    icon: DexCliIcon,
    description:
      'Create projects, add features, read docs, and ship builds purely from the terminal.',
  },
  {
    name: 'Routing',
    href: '/docs/router',
    icon: DexRoutingIcon,
    description:
      'Turn files into pages with nested layouts, dynamic paths, metadata, and data loading.',
  },
  {
    name: 'Server and APIs',
    href: '/docs/server',
    icon: DexServerIcon,
    description:
      'Write backend endpoints beside your pages with compression and security defaults ready.',
  },
  {
    name: 'Typed API Client',
    href: '/docs/pie',
    icon: DexClientIcon,
    description:
      'Call your API or external services with end-to-end types, retries, and backoff built in.',
  },
  {
    name: 'Validation',
    href: '/docs/server',
    icon: DexValidationIcon,
    description:
      'Validate inputs and payloads once and return clear, consistent error responses.',
  },
  {
    name: 'Database',
    href: '/docs/adapters/database',
    icon: DexDatabaseIcon,
    description:
      'Connect Postgres or SQLite and manage schema changes through one steady workflow.',
  },
  {
    name: 'Authentication',
    href: '/docs/adapters/auth',
    icon: DexAuthIcon,
    description:
      'Add user accounts, sessions, and protected routes without hand-rolling auth plumbing.',
  },
  {
    name: 'Storage',
    href: '/docs/adapters/storage',
    icon: DexStorageIcon,
    description:
      'Read and write files through one interface across local development and cloud buckets.',
  },
  {
    name: 'Email',
    href: '/docs/adapters/mail',
    icon: DexMailIcon,
    description:
      'Send transactional mail with retries and background delivery so requests stay responsive.',
  },
  {
    name: 'Caching',
    href: '/docs/adapters/cache-and-queues',
    icon: DexCacheIcon,
    description:
      'Store hot reads and shared state with a simple interface and clean expiration.',
  },
  {
    name: 'Background Queues',
    href: '/docs/adapters/cache-and-queues',
    icon: DexQueueIcon,
    description:
      'Move slow work off the request path into background jobs with retries built in.',
  },
  {
    name: 'Logging',
    href: '/docs/server/logging',
    icon: DexLoggingIcon,
    description:
      'Structured logs and request IDs in one top-level folder that humans and agents can read.',
  },
  {
    name: 'Local Development',
    href: '/docs/dev',
    icon: DexDevIcon,
    description:
      'File watching, live reload, and forwarded browser logs in one quiet dev loop.',
  },
  {
    name: 'Deployment',
    href: '/docs/deployment',
    icon: DexDeployIcon,
    description:
      'Build once and deploy to Docker, a VPS, or hosted platforms with no vendor lock-in.',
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
            Everything Dex gives you
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground sm:text-base">
            Take what you need from day one, or add pieces as your project grows. Every part follows
            the same calm conventions and lives right inside your codebase.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.name}
                href={item.href}
                className="group flex flex-col justify-between rounded-xl border border-fd-border bg-fd-card p-5 transition-colors hover:border-fd-primary/50 hover:bg-fd-accent/40"
              >
                <div>
                  <div className="mb-3.5 inline-flex size-9 items-center justify-center rounded-lg border border-fd-border bg-fd-secondary/60 text-fd-foreground">
                    <Icon className="size-4.5" />
                  </div>
                  <h3 className="text-base font-semibold text-fd-foreground">{item.name}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-fd-muted-foreground">
                    {item.description}
                  </p>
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
