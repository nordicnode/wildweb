import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pixelArt, pooledArtCount } from "../src/art";

// A tiny DOM stand-in: elements with attributes, connected when appended to the page.
class FakeImg {
  attrs = new Map<string, string>();
  isConnected = false;
  srcSets = 0;
  style: Record<string, string> = {};
  get src() {
    return this.attrs.get("src") ?? "";
  }
  set src(v: string) {
    this.srcSets++;
    this.attrs.set("src", v);
  }
  set alt(v: string) {
    this.attrs.set("alt", v);
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get className() {
    return this.attrs.get("class") ?? "";
  }
  set width(v: number) {
    this.attrs.set("width", String(v));
  }
  set height(v: number) {
    this.attrs.set("height", String(v));
  }
  set decoding(v: string) {
    this.attrs.set("decoding", v);
  }
  set draggable(v: boolean) {
    this.attrs.set("draggable", String(v));
  }
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
  removeAttribute(n: string) {
    this.attrs.delete(n);
  }
  getAttributeNames() {
    return [...this.attrs.keys()];
  }
}

const previous = (globalThis as { document?: unknown }).document;
let made: FakeImg[] = [];
beforeEach(() => {
  made = [];
  (globalThis as { document?: unknown }).document = {
    createElement: () => {
      const img = new FakeImg();
      made.push(img);
      return img;
    },
  };
});
afterEach(() => {
  (globalThis as { document?: unknown }).document = previous;
});
const nextTask = () => new Promise((r) => setTimeout(r, 0));
const snapshot = (img: FakeImg) => Object.fromEntries([...img.attrs.entries()].sort());

describe("pixel-art <img> reuse (ADR-0080)", () => {
  it("never hands out the same element twice in one redraw", () => {
    const a = pixelArt("art/types/tide.png", "type");
    const b = pixelArt("art/types/tide.png", "type");
    expect(a).not.toBe(b);
  });

  it("reuses an element a previous redraw dropped, reset to a new one's attributes, without a new src", async () => {
    const first = pixelArt("art/tribes/mossborn.png", "tribe") as unknown as FakeImg;
    const fresh = snapshot(first);
    first.isConnected = true; // drawn
    first.setAttribute("style", "border-color: red");
    first.className += " is-ko";
    await nextTask();
    // Still on the page: not reusable.
    const other = pixelArt("art/tribes/mossborn.png", "tribe") as unknown as FakeImg;
    expect(other).not.toBe(first);
    first.isConnected = false; // the redraw replaced it
    other.isConnected = true;
    await nextTask();
    const again = pixelArt("art/tribes/mossborn.png", "tribe") as unknown as FakeImg;
    expect(again).toBe(first);
    expect(snapshot(again)).toEqual(fresh);
    expect(again.srcSets).toBe(1);
  });

  it("keys the pool by file, kind and integer scale", async () => {
    const one = pixelArt("art/types/gale.png", "type", 1) as unknown as FakeImg;
    await nextTask();
    const two = pixelArt("art/types/gale.png", "type", 2) as unknown as FakeImg;
    expect(two).not.toBe(one);
    expect(two.attrs.get("width")).toBe(String(Number(one.attrs.get("width")) * 2));
    await nextTask();
    expect(pixelArt("art/types/gale.png", "type", 1.2)).toBe(one);
    expect(pooledArtCount()).toBeGreaterThan(0);
  });
});
