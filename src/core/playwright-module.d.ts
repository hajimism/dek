declare module "playwright" {
  type Viewport = { width: number; height: number };
  export type Page = {
    goto(url: string): Promise<unknown>;
    setContent(html: string, options?: { waitUntil?: string }): Promise<void>;
    emulateMedia(options: {
      media?: "screen" | "print";
      reducedMotion?: "reduce" | "no-preference";
    }): Promise<void>;
    setViewportSize(size: Viewport): Promise<void>;
    evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
    screenshot(options: {
      path?: string;
      fullPage?: boolean;
      clip?: { x: number; y: number; width: number; height: number };
      type?: "png" | "jpeg";
      quality?: number;
      omitBackground?: boolean;
    }): Promise<Buffer>;
    addScriptTag(options: { content: string }): Promise<unknown>;
    pdf(options: {
      path?: string;
      width?: string;
      height?: string;
      printBackground?: boolean;
      margin?: { top?: string; right?: string; bottom?: string; left?: string };
    }): Promise<Buffer>;
    close(): Promise<void>;
    context(): BrowserContext;
    mainFrame(): Frame;
    frames(): Frame[];
  };
  export type Frame = {
    url(): string;
  };
  /** A DevTools protocol session: Chromium's own answers, for what the page does not expose. */
  export type CDPSession = {
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
    detach(): Promise<void>;
  };
  export type BrowserContext = {
    newPage(): Promise<Page>;
    newCDPSession(page: Page): Promise<CDPSession>;
    close(): Promise<void>;
  };
  export type Browser = {
    newPage(options?: { viewport?: Viewport; offline?: boolean }): Promise<Page>;
    newContext(options?: {
      viewport?: Viewport;
      deviceScaleFactor?: number;
      offline?: boolean;
      httpCredentials?: { username: string; password: string };
    }): Promise<BrowserContext>;
    newBrowserCDPSession(): Promise<CDPSession>;
    close(): Promise<void>;
  };
  export const chromium: {
    launch(options?: {
      headless?: boolean;
      chromiumSandbox?: boolean;
      executablePath?: string;
    }): Promise<Browser>;
  };
  /** WebKit, which only a test uses: it draws a built deck as Safari does. */
  export const webkit: {
    executablePath(): string;
    launch(options?: { headless?: boolean }): Promise<Browser>;
  };
}
