// Pages Functions route for /report: the same handler as a Worker would run (src/index.ts).
import handler, { type Env } from '../src/index'

export const onRequest = (ctx: { request: Request; env: Env }) => handler.fetch(ctx.request, ctx.env)
