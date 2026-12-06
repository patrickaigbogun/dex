/**
 * Retry configuration for API requests.
 */
export type PieRetryOptions = {
    retries?: number;
    minDelayMs?: number;
    maxDelayMs?: number;
    factor?: number;
    jitter?: number;
    methods?: string[];
    retryOnStatuses?: number[];
    retryOnTimeout?: boolean;
    bypassMethodAllowlist?: boolean;
    retryOn?: (ctx: {
        attempt: number;
        method?: string;
        response: Response | null;
        error: unknown | null;
    }) => boolean;
};
/**
 * Global configuration options for creating a Pie client instance.
 */
export type PieOptions = {
    baseUrl?: string;
    prefix?: string;
    /** Allow per-request `baseUrl` overrides to target a different origin than the client `baseUrl` */
    allowCrossOriginBaseUrl?: boolean;
    /** Explicit list of allowed origins for cross-origin per-request `baseUrl` overrides */
    allowedOrigins?: string[];
    headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
    fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    retry?: PieRetryOptions;
    onRequest?: (ctx: {
        url: string;
        init: RequestInit;
    }) => void | Promise<void>;
    onResponse?: (ctx: {
        response: Response;
        url: string;
    }) => void | Promise<void>;
    onError?: (ctx: {
        error: unknown;
        url: string;
    }) => void | Promise<void>;
};
/**
 * Standardized response envelope returned by all Pie method calls.
 */
export type PieResponse<T, E = unknown> = {
    data: T | null;
    error: E | null;
    status: number;
    ok: boolean;
    headers: Headers;
    response: Response;
};
/**
 * Options passed to individual HTTP method invocations (.get, .post, etc.).
 */
export type PieRequestOptions<B = any, Q = any> = {
    body?: B;
    query?: Q;
    headers?: Record<string, string>;
    /** Override base URL for one-off requests to other endpoints or microservices */
    baseUrl?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
};
/**
 * HTTP Method call signature.
 */
export type PieMethod<TData = any, TError = any, TBody = any, TQuery = any> = (options?: PieRequestOptions<TBody, TQuery>) => Promise<PieResponse<TData, TError>>;
type PieHttpVerb = 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options';
type PieVerbMember<Schema, K extends PieHttpVerb> = K extends keyof Schema ? Schema[K] extends (...args: any[]) => any ? keyof Schema[K] extends never ? Schema[K] : Schema[K] & {
    [P in keyof Schema[K]]: PieClient<Schema[K][P]>;
} : PieClient<Schema[K]> : PieMethod;
type PieRouteMembers<Schema> = {
    [K in keyof Schema as K extends PieHttpVerb ? never : K]: PieClient<Schema[K]>;
} & {
    [K in PieHttpVerb]: PieVerbMember<Schema, K>;
};
/**
 * Recursive proxy route tree type mapping a schema definition to a navigable client.
 */
export type PieClient<Schema> = Schema extends (...args: infer Args) => infer R ? ((...args: Args) => PieClient<R>) & PieRouteMembers<Schema> : PieRouteMembers<Schema>;
export {};
