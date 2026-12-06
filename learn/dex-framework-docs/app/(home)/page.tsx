import Link from 'next/link';
import { highlight } from 'fumadocs-core/highlight';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';
import { monokaiProTheme } from '@/lib/monokai-pro';
import {
  DexAuthIcon,
  DexCacheIcon,
  DexCoreIcon,
  DexDatabaseIcon,
  DexDeployIcon,
  DexDevIcon,
  DexMailIcon,
  DexPieIcon,
  DexQueueIcon,
  DexRouterIcon,
  DexServerIcon,
  DexSharedIcon,
  DexStorageIcon,
  DexValidationIcon,
} from '@/components/dex-feature-icons';

const features = [
  {
    name: 'Core',
    href: '/docs/packages/core',
    icon: DexCoreIcon,
    description:
      'Configuration, lifecycle hooks, and the shared glue that holds a Dex project together.',
  },
  {
    name: 'Router',
    href: '/docs/packages/router',
    icon: DexRouterIcon,
    description:
      'File-based pages, nested layouts, dynamic paths, head metadata, and data loaders.',
  },
  {
    name: 'Server',
    href: '/docs/packages/server',
    icon: DexServerIcon,
    description:
      'API endpoints, static assets, request logging, compression, and security defaults.',
  },
  {
    name: 'Pie',
    href: '/docs/packages/pie',
    icon: DexPieIcon,
    description:
      'Typed API client with retries, backoff, and OpenAPI generation built in.',
  },
  {
    name: 'Validation',
    href: '/docs/packages/validation',
    icon: DexValidationIcon,
    description:
      'Shared request and payload validation with clean, consistent error responses.',
  },
  {
    name: 'Dev',
    href: '/docs/packages/dev',
    icon: DexDevIcon,
    description:
      'File watching, live reload, browser log forwarding, and standalone production builds.',
  },
  {
    name: 'Shared',
    href: '/docs/packages/shared',
    icon: DexSharedIcon,
    description:
      'Zero-dependency utilities and config loaders shared cleanly across the workspace.',
  },
  {
    name: 'Database',
    href: '/docs/adapters/database',
    icon: DexDatabaseIcon,
    description:
      'Postgres and SQLite connections, schemas, and migrations through one workflow.',
  },
  {
    name: 'Auth',
    href: '/docs/adapters/auth',
    icon: DexAuthIcon,
    description:
      'User accounts, sessions, and protected routes with one configuration surface.',
  },
  {
    name: 'Storage',
    href: '/docs/adapters/storage',
    icon: DexStorageIcon,
    description:
      'Read and write files through one interface across local disk and cloud buckets.',
  },
  {
    name: 'Mail',
    href: '/docs/adapters/mail',
    icon: DexMailIcon,
    description:
      'Transactional email over SMTP or HTTP with background queue and retry support.',
  },
  {
    name: 'Cache',
    href: '/docs/adapters/cache-and-queues',
    icon: DexCacheIcon,
    description:
      'Key-value caching for hot reads and shared state with clean expiration.',
  },
  {
    name: 'Queue',
    href: '/docs/adapters/cache-and-queues',
    icon: DexQueueIcon,
    description:
      'Background job workers with retries to keep slow tasks off the request path.',
  },
  {
    name: 'Deploy',
    href: '/docs/deployment',
    icon: DexDeployIcon,
    description:
      'Ready-made deployment adapters for Docker, Vercel, Cloudflare, Netlify, Railway, and Render.',
  },
];

const quickStartCode = `# Install the Dex CLI
curl -fsSL https://raw.githubusercontent.com/patrickaigbogun/dex/master/install.sh | bash

# Create a project and start working
dex scaffold my-app && cd my-app && dex start`;

export default async function HomePage() {
  const quickStartHighlighted = await highlight(quickStartCode, {
    lang: 'bash',
    defaultColor: false,
    themes: {
      light: 'github-light',
      dark: monokaiProTheme,
    },
    components: {
      pre: (props) => <Pre {...props}>{props.children}</Pre>,
    },
  });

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
                className="inline-flex items-center rounded-lg bg-fd-primary px-5 py-2.5 text-sm font-semibold text-fd-primary-foreground transition-opacity hover:opacity-90"
              >
                Read the docs
              </Link>
              <Link
                href="/docs/prologue"
                className="inline-flex items-center rounded-lg border border-fd-border bg-fd-card px-5 py-2.5 text-sm font-semibold text-fd-foreground transition-colors hover:bg-fd-accent"
              >
                Start a project
              </Link>
            </div>
          </div>

          <div className="mx-auto mt-12 max-w-3xl text-left">
            <CodeBlock title="Quick Start">{quickStartHighlighted}</CodeBlock>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16 sm:py-20">
        <div className="mb-10 max-w-2xl">
          <h2 className="text-2xl font-bold tracking-tight text-fd-foreground sm:text-3xl">
            Everything included in Dex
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
                className="inline-flex items-center text-sm font-medium text-fd-primary hover:underline"
              >
                Read the introduction
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
