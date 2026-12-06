import { describe, expect, it } from "vitest";
import { readQueue } from "./readQueue.ts";

/** A read that finishes when told to, noting when it starts. */
function reads(started: string[]) {
  const finish = new Map<string, () => void>();
  const work = (key: string) => () =>
    new Promise<string>((done) => {
      started.push(key);
      finish.set(key, () => done(key));
    });
  return { work, finish: (key: string) => finish.get(key)!() };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the queue of photo reads", () => {
  it("runs a few at a time, in the order asked", async () => {
    const q = readQueue(2);
    const started: string[] = [];
    const r = reads(started);
    const done = ["a", "b", "c", "d"].map((k) => q.run(k, r.work(k)));
    await settle();
    expect([started, q.running, q.waiting]).toEqual([["a", "b"], 2, 2]);
    r.finish("a");
    await settle();
    expect(started).toEqual(["a", "b", "c"]);
    r.finish("b"), r.finish("c");
    await settle();
    r.finish("d");
    expect(await Promise.all(done)).toEqual(["a", "b", "c", "d"]);
  });

  it("starts the photo being looked at beside the reads running, before the ones waiting", async () => {
    const q = readQueue(2, 1);
    const started: string[] = [];
    const r = reads(started);
    for (const k of ["t1", "t2", "t3", "t4"]) void q.run(k, r.work(k));
    void q.run("open", r.work("open"), true);
    void q.run("open-full", r.work("open-full"), true);
    await settle();
    // Two thumbnails running, the open photo's copy beside them, and its export next, before the thumbnails waiting.
    expect(started).toEqual(["t1", "t2", "open"]);
    r.finish("t1");
    await settle();
    expect(started).toEqual(["t1", "t2", "open", "open-full"]);
  });

  it("moves a waiting read ahead once the person waits on it, and back once nobody does", async () => {
    const q = readQueue(1);
    const started: string[] = [];
    const r = reads(started);
    for (const k of ["a", "b", "c", "d"]) void q.run(k, r.work(k));
    await settle();
    q.hurry("d");
    q.hurry("c");
    q.ease("c");
    r.finish("a");
    await settle();
    expect(started).toEqual(["a", "d"]);
    r.finish("d");
    await settle();
    expect(started).toEqual(["a", "d", "b"]);
  });
});
