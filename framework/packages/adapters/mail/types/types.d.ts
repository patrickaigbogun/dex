export interface DexMailAttachment {
    filename: string;
    content: string | Uint8Array;
    contentType?: string;
    encoding?: "base64" | "utf8";
    cid?: string;
}
export interface DexMailMessage {
    to: string | string[];
    cc?: string | string[];
    bcc?: string | string[];
    from?: string;
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
    attachments?: DexMailAttachment[];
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
