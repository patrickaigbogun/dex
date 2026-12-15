export declare const DEV_RELOAD_SCRIPT: string;
/**
 * Inject the live-reload `<script>` into HTML before `</body>` unless already present.
 */
export declare function injectDevReloadScript(html: string): string;
export interface GenerateIndexHtmlOptions {
    dev?: boolean;
    hasStyles?: boolean;
}
/**
 * Generate a default HTML5 document shell for Dex web applications.
 */
export declare function generateIndexHtml(opts?: GenerateIndexHtmlOptions): string;
