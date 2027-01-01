// Lazy panel views (ADR-0566): a tab or page whose code loads on first open
// instead of joining the side panel's first paint (ADR-0440). The shell draws
// a plain loading line until the chunk arrives, then redraws; a failed load
// says so and offers a retry instead of leaving a blank panel.
import { actionButton, el, render } from "./core";

export interface LazyView<M> {
  /** Draws with the loaded module, or a loading/error line while it loads. */
  renderInto(root: HTMLElement, draw: (module: M) => void): void;
}

export function lazyView<M>(label: string, load: () => Promise<M>): LazyView<M> {
  let loaded: M | null = null;
  let loading: Promise<M> | null = null;
  let failed = false;
  return {
    renderInto(root, draw) {
      if (loaded) {
        draw(loaded);
        return;
      }
      if (failed) {
        const line = el("p", {
          className: "notice",
          text: `${label} could not load. `,
          data: { lazyView: label, lazyState: "error" },
        });
        line.append(
          actionButton("Try again", { lazyRetry: label }, () => {
            failed = false;
            render();
          }),
        );
        root.append(line);
        return;
      }
      root.append(
        el("p", {
          className: "notice",
          text: `Loading ${label}…`,
          data: { lazyView: label, lazyState: "loading" },
        }),
      );
      loading ??= load().then(
        (module) => {
          loaded = module;
          render();
          return module;
        },
        () => {
          failed = true;
          loading = null;
          render();
          throw new Error(`${label} chunk failed to load`);
        },
      );
      // The redraw above reports the outcome; nothing else awaits this.
      loading.catch(() => undefined);
    },
  };
}
