// Tiny event bus used by the editor and exposed to plugins.
type Handler = (payload: any) => void;
const handlers = new Map<string, Set<Handler>>();

export const pluginEvents = {
  on(event: string, fn: Handler) {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(fn);
    return () => handlers.get(event)?.delete(fn);
  },
  emit(event: string, payload: any) {
    for (const fn of handlers.get(event) ?? []) {
      try {
        fn(payload);
      } catch (e) {
        console.error(`plugin handler for ${event} failed`, e);
      }
    }
  },
};
