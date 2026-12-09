import type { ServerResponse } from 'node:http';

interface Stream {
  res: ServerResponse;
  clientId: string;
  sessionId: string;
  validate: () => Promise<boolean>;
}

/**
 * Keeps track of open Server-Sent Events connections, per user, so the server
 * can tell a user's other devices "something changed, please sync".
 */
export function createSseHub() {
  const streams = new Map<string, Set<Stream>>();

  return {
    /** Registers a stream and returns a function that unregisters it. */
    add(userId: string, stream: Stream): () => void {
      if (!streams.has(userId)) streams.set(userId, new Set());
      streams.get(userId)!.add(stream);
      return () => streams.get(userId)?.delete(stream);
    },

    /** Notifies all of a user's streams except the one that made the change. */
    async broadcast(userId: string, originClientId: string, seq: number) {
      await Promise.all(
        [...(streams.get(userId) ?? [])].map(async (s) => {
          if (s.clientId === originClientId || s.res.destroyed || s.res.writableEnded) return;
          if (!(await s.validate())) return s.res.end();
          if (!s.res.destroyed && !s.res.writableEnded)
            s.res.write(`event: change\ndata: ${JSON.stringify({ seq })}\n\n`);
        }),
      );
    },

    closeSession(sessionId: string) {
      for (const set of streams.values())
        for (const stream of set) if (stream.sessionId === sessionId) stream.res.end();
    },

    closeAll() {
      for (const set of streams.values()) for (const s of set) s.res.end();
    },
  };
}

export type SseHub = ReturnType<typeof createSseHub>;
