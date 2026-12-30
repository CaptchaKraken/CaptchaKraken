export interface BoundingBoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface PlaywrightElementHandle {
  screenshot(options?: { path?: string; timeout?: number; animations?: 'disabled' | 'allow'; style?: string; scale?: 'css' | 'device' }): Promise<Buffer>;

  contentFrame(): Promise<PlaywrightFrame | null>;

  /** The frame the element lives in. Optional: an adapter without it never moves the solve into a nested board frame. */
  ownerFrame?(): Promise<PlaywrightFrame | null>;

  boundingBox(): Promise<BoundingBoxRect | null>;

  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>;

  getAttribute(name: string): Promise<string | null>;

  isVisible(): Promise<boolean>;

  textContent(): Promise<string | null>;

  inputValue(): Promise<string>;

  evaluate<R>(pageFunction: (element: Element, arg?: any) => R, arg?: unknown): Promise<R>;
}

/** The subset of Playwright's Locator the driver needs. `filter({ visible })` is Playwright 1.51+. */
export interface PlaywrightLocator {
  locator(selector: string): PlaywrightLocator;

  filter(options: { visible?: boolean }): PlaywrightLocator;

  all(): Promise<PlaywrightLocator[]>;

  count(): Promise<number>;

  elementHandle(options?: { timeout?: number }): Promise<PlaywrightElementHandle | null>;
}

/** Anything selectors can be run inside: a page, a frame, or the locator of an inline widget. */
export interface PlaywrightScope {
  locator(selector: string): PlaywrightLocator;
}

export interface PlaywrightFrame extends PlaywrightScope {
  /** Optional: its HOSTNAME alone is sent as X-CK-Widget-Host, the host the widget was served from. */
  url?(): string;

  /** Optional: the frames nested in this one (Playwright and Puppeteer both have it), searched for a vendor's `board`. */
  childFrames?(): PlaywrightFrame[];

  /** Optional, with `Page.frames`: the frame around this one, null for the page's own. */
  parentFrame?(): PlaywrightFrame | null;

  /** Optional, with `Page.frames`: the iframe element that holds this frame. */
  frameElement?(): Promise<PlaywrightElementHandle | null>;

  waitForSelector(
    selector: string,
    options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number },
  ): Promise<PlaywrightElementHandle | null>;

  waitForFunction(
    pageFunction: Function | string,
    arg?: any,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

/** A network response as Playwright and Puppeteer both shape it. */
export interface PlaywrightResponse {
  url(): string;
  status(): number;
  text(): Promise<string>;
  request?(): PlaywrightRequest;
  headers?(): Record<string, string>;
}

/** A network request as Playwright and Puppeteer both shape it. */
export interface PlaywrightRequest {
  resourceType?(): string;
}

/** The page's network events the driver hears: a response, and a request as it is sent or as it fails. */
export interface PageNetworkEvents {
  response: PlaywrightResponse;
  request: PlaywrightRequest;
  requestfailed: PlaywrightRequest;
}

/**
 * Structural on purpose: the package depends on no browser library, and the version skew between
 * playwright, patchright and camoufox-js makes a nominal import the wrong one for someone.
 */
export interface PlaywrightPage extends PlaywrightScope {
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    down(options?: { button?: 'left' | 'right' | 'middle'; clickCount?: number }): Promise<void>;
    up(options?: { button?: 'left' | 'right' | 'middle'; clickCount?: number }): Promise<void>;
  };

  /** The humanizer presses and releases each key at a planned time; a constant `delay` would itself be a signal. */
  keyboard: {
    type(text: string, options?: { delay?: number }): Promise<void>;
    press(key: string, options?: { delay?: number }): Promise<void>;
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
    insertText(text: string): Promise<void>;
  };

  waitForTimeout(timeout: number): Promise<void>;

  waitForSelector(
    selector: string,
    options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number },
  ): Promise<PlaywrightElementHandle | null>;

  viewportSize(): ViewportSize | null;

  /** The whole viewport as a PNG: the driver's only capture, cropped locally, because a clipped one repaints the page. */
  screenshot(options?: { timeout?: number; animations?: 'disabled' | 'allow'; style?: string; scale?: 'css' | 'device';
    /** Only for a union an element cannot photograph itself, on a zoomed-out phone layout (see `shotUnion`). */
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;

  /** Optional: the mouse humanizer asks the window for its size when `viewportSize()` is null (camoufox). */
  evaluate?<R>(pageFunction: (() => R) | string): Promise<R>;

  context?(): { newCDPSession(page: PlaywrightPage): Promise<any> };

  touchscreen?: {
    tap(x: number, y: number): Promise<void>;
  };

  isClosed?(): boolean;

  /** Optional: where the vendor's own verdict is read. Without it every round is judged by the DOM. */
  on?<E extends keyof PageNetworkEvents>(event: E, listener: (heard: PageNetworkEvents[E]) => void): unknown;

  off?<E extends keyof PageNetworkEvents>(event: E, listener: (heard: PageNetworkEvents[E]) => void): unknown;

  /** Optional: every frame on the page. Without it a widget in a closed shadow root is not found. */
  frames?(): PlaywrightFrame[];

  /** Optional: its hostname names the site on hosted requests. */
  url?(): string;
}

export type Page = PlaywrightPage;
