// A minimal Chrome DevTools Protocol client for one tab of a Chrome the user started with
// --remote-debugging-port and signed in to (used for Flightradar24, docs/13-reference-data.md).

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ChromeTab {
  private id = 0;
  private pending = new Map<number, (v: unknown) => void>();
  private loaded: (() => void) | null = null;

  private constructor(
    private ws: WebSocket,
    private port: number,
    private targetId: string,
  ) {
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; method?: string; result?: unknown };
      if (m.id && this.pending.has(m.id)) {
        this.pending.get(m.id)!(m.result);
        this.pending.delete(m.id);
      } else if (m.method === "Page.loadEventFired") this.loaded?.();
    };
  }

  /** Open a new tab in the Chrome listening on `port`; null when no such Chrome is running. */
  static async open(port: number): Promise<ChromeTab | null> {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" }).catch(() => null);
    if (!res?.ok) return null;
    const t = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const tab = new ChromeTab(ws, port, t.id);
    await tab.send("Page.enable");
    return tab;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }

  /** Load a page and wait for its load event (at most `timeoutMs`), then `settleMs` more for scripts. */
  async goto(url: string, timeoutMs = 30_000, settleMs = 1500): Promise<void> {
    const done = new Promise<void>((r) => (this.loaded = r));
    await this.send("Page.navigate", { url });
    await Promise.race([done, sleep(timeoutMs)]);
    this.loaded = null;
    await sleep(settleMs);
  }

  async evaluate<T>(expression: string): Promise<T> {
    const r = (await this.send("Runtime.evaluate", { expression, returnByValue: true })) as { result?: { value?: T } };
    return r.result?.value as T;
  }

  /** Click the element an expression gives, as a mouse does: scrolled into view, at its centre. False when there is none. */
  async click(element: string): Promise<boolean> {
    const at = await this.evaluate<[number, number] | null>(`(() => { const e = ${element}; if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    if (!at) return false;
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await this.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
    return true;
  }

  async close(): Promise<void> {
    await fetch(`http://127.0.0.1:${this.port}/json/close/${this.targetId}`).catch(() => null);
    this.ws.close();
  }
}

/**
 * The downloads of the Chrome listening on `port`, caught in a directory: while `catchDownloads` runs, each file the
 * browser downloads is saved there under a name of Chrome's own (its guid), never the name the site gave, and the
 * browser downloads as before once it is done.
 */
export async function catchDownloads<T>(port: number, dir: string, run: (next: (timeoutMs: number) => Promise<{ name: string; path: string } | null>) => Promise<T>): Promise<T | null> {
  const version = (await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), () => null).catch(() => null)) as { webSocketDebuggerUrl?: string } | null;
  if (!version?.webSocketDebuggerUrl) return null;
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map<number, () => void>();
  const names = new Map<string, string>();
  const done: { guid: string; ok: boolean }[] = [];
  let wake: (() => void) | null = null;
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: { guid: string; suggestedFilename?: string; state?: string } };
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)!();
      pending.delete(m.id);
    } else if (m.method === "Browser.downloadWillBegin") names.set(m.params!.guid, m.params!.suggestedFilename ?? "");
    else if (m.method === "Browser.downloadProgress" && (m.params!.state === "completed" || m.params!.state === "canceled")) {
      done.push({ guid: m.params!.guid, ok: m.params!.state === "completed" });
      wake?.();
    }
  };
  const send = (method: string, params: Record<string, unknown>) =>
    new Promise<void>((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const next = async (timeoutMs: number) => {
    const until = Date.now() + timeoutMs;
    while (!done.length && Date.now() < until) await Promise.race([new Promise<void>((r) => (wake = r)), sleep(Math.min(500, until - Date.now()))]);
    const d = done.shift();
    return d?.ok ? { name: names.get(d.guid) ?? "", path: `${dir}/${d.guid}` } : null;
  };
  try {
    await send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true });
    return await run(next);
  } finally {
    await send("Browser.setDownloadBehavior", { behavior: "default" });
    ws.close();
  }
}
