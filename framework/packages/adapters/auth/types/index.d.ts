import { Elysia } from 'elysia';
export interface DexAuthProvider {
    handler: (req: Request) => Promise<Response> | Response;
    getSession: (req: Request) => Promise<unknown | null>;
}
export interface DexAuthSessionConfig {
    expiresIn?: number;
    updateAge?: number;
    freshAge?: number;
    disableSessionRefresh?: boolean;
    cookieCache?: {
        enabled?: boolean;
        maxAge?: number;
        strategy?: 'compact' | 'jwt' | 'jwe';
        [key: string]: unknown;
    };
    [key: string]: unknown;
}
export interface DexAuthCookieAttributes {
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: 'strict' | 'lax' | 'none' | boolean;
    path?: string;
    domain?: string;
    maxAge?: number;
    [key: string]: unknown;
}
export interface DexAuthAdvancedConfig {
    cookiePrefix?: string;
    useSecureCookies?: boolean;
    disableCSRFCheck?: boolean;
    crossSubDomainCookies?: {
        enabled: boolean;
        domain?: string;
        additionalCookies?: string[];
    };
    defaultCookieAttributes?: DexAuthCookieAttributes;
    cookies?: Record<string, {
        name?: string;
        attributes?: DexAuthCookieAttributes;
    }>;
    [key: string]: unknown;
}
export interface DexAuthConfig {
    basePath?: string;
    secret?: string | (() => string | undefined);
    baseURL?: string | (() => string | undefined);
    database?: unknown;
    emailAndPassword?: {
        enabled?: boolean;
        [key: string]: unknown;
    };
    trustedOrigins?: string[] | ((request: Request) => string[] | Promise<string[]>);
    session?: DexAuthSessionConfig;
    advanced?: DexAuthAdvancedConfig;
    socialProviders?: Record<string, Record<string, unknown>>;
    plugins?: unknown[];
    provider?: DexAuthProvider | string;
}
export interface DexAuthAdapter {
    getAuth: () => Promise<any>;
    handler: (req: Request) => Promise<Response>;
    getSession: (req: Request) => Promise<unknown | null>;
    elysiaPlugin: () => ReturnType<typeof buildElysiaAuthPlugin>;
}
/**
 * Lazily resolves the auth secret from `cfg.secret` (string or getter)
 * or `Bun.env.BETTER_AUTH_SECRET`.
 */
export declare function resolveAuthSecret(cfg?: Pick<DexAuthConfig, 'secret'>): string | undefined;
/**
 * Lazily resolves the auth base URL from `cfg.baseURL` (string or getter)
 * or `Bun.env.BETTER_AUTH_URL`.
 */
export declare function resolveAuthBaseURL(cfg?: Pick<DexAuthConfig, 'baseURL'>): string | undefined;
declare function buildElysiaAuthPlugin(basePath: string, mountHandler: (req: Request) => Promise<Response>, getSession: (req: Request) => Promise<unknown | null>): Elysia<"", {
    decorator: {};
    store: {};
    derive: {
        readonly session: unknown;
    };
    resolve: {};
}, {
    typebox: {};
    error: {};
}, {
    schema: {};
    standaloneSchema: {};
    macro: Partial<{
        readonly requireAuth: boolean;
    }>;
    macroFn: {
        readonly requireAuth: (enabled: boolean) => {
            readonly beforeHandle?: undefined;
        } | {
            readonly beforeHandle: ({ session, set, }: {
                session: unknown | null;
                set: {
                    status?: number | string;
                };
            }) => {
                error: string;
            } | undefined;
        };
    };
    parser: {};
    response: import("elysia").ExtractErrorFromHandle<{
        readonly session: unknown;
    }>;
}, {}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}, {
    derive: {};
    resolve: {};
    schema: {};
    standaloneSchema: {};
    response: {};
}>;
/**
 * Creates a lazy authentication adapter backed by `better-auth` (or a custom `provider`).
 * Never reads `BETTER_AUTH_SECRET` or instantiates `better-auth` at import/creation time.
 */
export declare function createAuthAdapter(cfg?: DexAuthConfig): DexAuthAdapter;
export {};
