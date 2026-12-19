/**
 * Storage calls of every SyncClient in this JS realm, queued per tree.
 *
 * A stopped client still finishes the save it had scheduled. A new client for the
 * same tree created right after (a component remount, a restart within the page)
 * must not load before that save lands: it would start from older data, and its
 * own next save would then overwrite the newer one, losing queued ops. The queue
 * is keyed by tree id rather than by storage object because apps may create an
 * adapter per client. Separate realms (several browser tabs) are not covered:
 * that needs a lock in the storage adapter itself.
 */
const queues = new Map<string, Promise<void>>();

/**
 * Runs `task` once every storage task queued earlier for the same tree has
 * settled. The slot is taken synchronously, so the order of calls is the order of
 * execution.
 */
export function queueStorageTask<T>(treeId: string, task: () => Promise<T>): Promise<T> {
  const prev = queues.get(treeId) ?? Promise.resolve();
  const result = prev.then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  queues.set(treeId, tail);
  void tail.then(() => {
    if (queues.get(treeId) === tail) queues.delete(treeId);
  });
  return result;
}
