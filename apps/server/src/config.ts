import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

export const config = {
  host: process.env.HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 8080),
  /** Built client (Vite dist). In the Docker image this is /app/public. */
  staticDir: process.env.STATIC_DIR ?? path.resolve(here, '../../client/dist'),
  /** Strict 2-player 1v1 duel cap by default (overridable via MAX_ROOM_PLAYERS). */
  maxPlayersPerRoom: Number(process.env.MAX_ROOM_PLAYERS ?? 2),
  /** Each room is a worker thread; cap them so arbitrary room codes can't exhaust the host. */
  maxRooms: Number(process.env.MAX_ROOMS ?? 64),
  /** Max user commands buffered per player (anti speed-hack / flood). */
  maxQueuedCmds: 32,
  build: process.env.BUILD_ID ?? 'dev',
};
