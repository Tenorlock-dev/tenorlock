import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import worker from '../src/worker.ts'
import { database } from './database.mjs'
const {env} = database()
const origin = 'http://127.0.0.1:8787'
createServer(async (req,res) => {
  try {
    // The dependency-free path serves only the lab. The Astro site needs `npm run build` and Wrangler.
    if((req.url === '/' || req.url === '/lab') && req.method === 'GET'){
      res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
      return res.end(readFileSync('site/public/lab/index.html'))
    }
    const reply = await worker.fetch(new Request(origin + req.url,{method:req.method}),env)
    res.writeHead(reply.status,Object.fromEntries(reply.headers))
    res.end(await reply.text())
  } catch { res.writeHead(400).end() }
}).listen(8787,'127.0.0.1',()=>console.log('TENORLOCK demo at '+origin))
