// A pool of things kept by key across rebuilds (ADR-0075). The Hub map rebuilds
// its markers whenever the view crosses an 8-tile step; anything still wanted
// under the same key is handed back as it was (same sprite, same texture), so
// nothing blanks for a frame while its art is fetched again.
export class KeyedPool<T> {
  private prev = new Map<string, T>();
  reused = 0;

  /** Starts a rebuild from the items currently shown, keyed. */
  begin(items: Iterable<readonly [string, T]>): void {
    this.prev = new Map(items);
    this.reused = 0;
  }

  /** The item kept under this key, if any (each key is handed out once per rebuild). */
  take(key: string): T | undefined {
    const item = this.prev.get(key);
    if (item !== undefined) {
      this.prev.delete(key);
      this.reused++;
    }
    return item;
  }

  /** Items nobody took this rebuild: the caller fades or destroys them. */
  leftovers(): T[] {
    const out = [...this.prev.values()];
    this.prev.clear();
    return out;
  }
}
