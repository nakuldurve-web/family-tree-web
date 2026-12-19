/**
 * Coalescing background saver: any number of `schedule()` calls made while a
 * save is queued or running result in one more save of the latest data, never
 * in overlapping saves. Changes made in one synchronous burst (e.g. applying a
 * whole `ops` message) are written once, because the loop yields a microtask
 * before reading the data.
 *
 * `enqueue` decides when the loop may start (the client queues it behind other
 * storage calls for the same tree); it is called synchronously by `schedule()`.
 */
export class Persister {
  private loop: Promise<void> | null = null;
  private dirty = false;

  constructor(
    private readonly save: () => Promise<void>,
    private readonly onError: (err: unknown) => void,
    private readonly enqueue: (run: () => Promise<void>) => Promise<void> = (run) => run(),
  ) {}

  schedule(): void {
    this.dirty = true;
    this.loop ??= this.enqueue(() => this.run());
  }

  /** Resolves once every scheduled save has finished. */
  async flush(): Promise<void> {
    while (this.loop) await this.loop;
  }

  private async run(): Promise<void> {
    try {
      while (this.dirty) {
        await Promise.resolve();
        this.dirty = false;
        try {
          await this.save();
        } catch (err) {
          this.onError(err);
        }
      }
    } finally {
      this.loop = null;
    }
  }
}
