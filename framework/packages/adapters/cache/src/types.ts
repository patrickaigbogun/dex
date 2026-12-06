export interface DexCache {
  get<T = unknown>(key: string): Promise<T | null>;
  set<T = unknown>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  has(key: string): Promise<boolean>;
  remember<T>(
    key: string,
    ttlSeconds: number,
    fn: () => Promise<T> | T,
  ): Promise<T>;
  ping?(): Promise<string>;
  close?(): Promise<void> | void;
}
