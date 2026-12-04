export interface DexMailMessage {
    to: string | string[];
    from?: string;
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
}
export interface DexMailResult {
    id?: string;
    queued?: boolean;
}
export interface DexMailProvider {
    send(msg: DexMailMessage): Promise<{
        id?: string;
    }>;
}
export interface DexMailQueue {
    enqueue(queueName: string, jobName: string, payload: unknown): Promise<unknown>;
}
export interface MailSendOptions {
    queue?: boolean;
    queueName?: string;
    jobName?: string;
}
export interface DexMailer {
    send(msg: DexMailMessage, opts?: MailSendOptions): Promise<DexMailResult>;
}
