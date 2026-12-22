// The /api route table. Later features (accounts, relay) add entries here; each route owns its
// own gating. Paths match exactly.
import type { Env } from './env';

export type Handler = (req: Request, env: Env) => Promise<Response>;
export type Route = { path: string; methods: readonly string[]; handler: Handler };

export const routes: Route[] = [];
