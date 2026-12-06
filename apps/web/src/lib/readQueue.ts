// Reads of photos' files from the storage, a few at a time, in the order they were asked for. A read the person is
// waiting on, such as the photo open in the viewer, is urgent: it goes before every read still waiting, and may start
// beside the ones already running, so a page of hundreds of thumbnails never holds up the photo being looked at.

interface Waiting {
  key: string;
  urgent: boolean;
  go: () => void;
}

export interface ReadQueue {
  /** Run `work` in its turn: urgent ones first, each when there is room for it. */
  run<T>(key: string, work: () => Promise<T>, urgent?: boolean): Promise<T>;
  /** A read still waiting that the person now waits on: urgent from now. */
  hurry(key: string): void;
  /** A read still waiting that nobody waits on any more (the viewer moved on): back in its place among the others. */
  ease(key: string): void;
  readonly running: number;
  readonly waiting: number;
}

/** A queue running `atOnce` reads at a time, and `extra` more for urgent ones. */
export function readQueue(atOnce: number, extra = 0): ReadQueue {
  let running = 0;
  const waiting: Waiting[] = [];
  const pump = () => {
    for (;;) {
      const first = waiting.findIndex((w) => w.urgent);
      const at = first >= 0 ? first : 0;
      const w = waiting[at];
      if (!w || running >= atOnce + (w.urgent ? extra : 0)) return;
      waiting.splice(at, 1);
      running++;
      w.go();
    }
  };
  return {
    async run<T>(key: string, work: () => Promise<T>, urgent = false): Promise<T> {
      await new Promise<void>((go) => {
        waiting.push({ key, urgent, go });
        pump();
      });
      try {
        return await work();
      } finally {
        running--;
        pump();
      }
    },
    hurry(key: string) {
      const w = waiting.find((x) => x.key === key);
      if (!w || w.urgent) return;
      w.urgent = true;
      pump();
    },
    ease(key: string) {
      const w = waiting.find((x) => x.key === key);
      if (w) w.urgent = false;
    },
    get running() {
      return running;
    },
    get waiting() {
      return waiting.length;
    },
  };
}
