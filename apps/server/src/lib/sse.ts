import type { FastifyReply } from 'fastify';
import type { ServerResponse } from 'node:http';

export interface SseStream {
  readonly closed: boolean;
  send(event: string, data: unknown, id?: number | string): void;
  comment(text: string): void;
  close(): void;
}

export function openSse(reply: FastifyReply): SseStream {
  reply.hijack();
  const raw: ServerResponse = reply.raw;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  raw.flushHeaders?.();

  let closed = false;
  const heartbeat = setInterval(() => {
    if (!closed) raw.write(': ping\n\n');
  }, 15_000);
  heartbeat.unref();

  raw.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
  });

  return {
    get closed() {
      return closed;
    },
    send(event, data, id) {
      if (closed || raw.writableEnded) return;
      try {
        const head = id !== undefined ? `id: ${id}\n` : '';
        raw.write(`${head}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        closed = true;
        clearInterval(heartbeat);
      }
    },
    comment(text) {
      if (!closed) raw.write(`: ${text}\n\n`);
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      raw.end();
    },
  };
}
