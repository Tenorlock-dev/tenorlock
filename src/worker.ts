import { units, IncompleteScheduleError } from './core.ts'
import { DEMO, checkAffordability, getSchedule, type Db } from './demo.ts'

type Env = { DB: Db }
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: {'Cache-Control':'no-store'} })

async function schedule(url: URL, env: Env): Promise<Response> {
  const args = url.searchParams.getAll('days')
  if (args.length > 1 || (args.length === 1 && !/^(1|7|30)$/.test(args[0])))
    return reply({error:'invalid_days'},400)
  try {
    return reply(await getSchedule(env.DB, Number(args[0] ?? '7')))
  } catch (error) {
    if (error instanceof IncompleteScheduleError)
      return reply({error:'schedule_incomplete',missing:error.ids},503)
    return reply({error:'snapshot_unavailable'},503)
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: unknown): Promise<Response> {
    const url = new URL(request.url)
    // MCP (milestone 2). Loaded only on this path, so the REST handler and its offline tests need no SDK.
    if (url.pathname === '/mcp') return (await import('./mcp.ts')).handleMcp(request, env, ctx)
    if (request.method !== 'GET') return reply({error:'get_only'}, 405)
    if (url.pathname === '/health') return reply({ok:true, mode:'demo'})
    if (url.pathname === '/api/v1/demo/schedule') return schedule(url, env)
    if (url.pathname !== '/api/v1/demo') return reply({error:'not_found'}, 404)
    const args = url.searchParams.getAll('proposal')
    const proposal = args[0] ?? DEMO.defaultProposal
    try {
      if (args.length > 1 || !units(proposal)) return reply({error:'invalid_proposal'},400)
    } catch { return reply({error:'invalid_proposal'},400) }
    try {
      return reply(await checkAffordability(env.DB, proposal))
    } catch { return reply({error:'snapshot_unavailable'},503) }
  }
}
