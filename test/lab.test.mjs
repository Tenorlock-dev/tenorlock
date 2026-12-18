import test from 'node:test'
import assert from 'node:assert/strict'
import { assess, units } from '../src/core.ts'
import worker from '../src/worker.ts'
import {database} from '../scripts/database.mjs'
const {db,env}=database()
const call=(path,method='GET',bindings=env)=>worker.fetch(new Request('http://localhost'+path,{method}),bindings)
test('open obligations only, reserve deducted once',async()=>{
  const reply=await call('/api/v1/demo')
  assert.equal(reply.status,200)
  const data=await reply.json()
  assert.equal(data.obligations.length,5)
  assert.deepEqual([data.committed,data.available,data.shortfall,data.fits],['700000000','150000000','50000000',false])
})
test('exact fit and one micro over',async()=>{
  for (const [p,fit] of [['150000000',true],['150000001',false]]) {
    const r=await call('/api/v1/demo?proposal='+p)
    assert.equal((await r.json()).fits,fit)
  }
})
test('no floating point conversion',()=>{
  assert.equal(assess('9007199254740993','0',[],'1').after,'9007199254740992')
  assert.throws(()=>units(1))
})
test('preserve existing deficit',()=>assert.equal(assess('1','1',['2'],'1').shortfall,'3'))
test('reject malformed, repeated and excessive amounts',async()=>{
  for(const v of ['','-1','0','01','1.1','1e5','1&proposal=2','9'.repeat(37),'NaN']){
    assert.equal((await call('/api/v1/demo?proposal='+v)).status,400)
  }
})
test('status validation and positive amount constraint',()=>{
  for(const [amount,status] of [['0','open'],['-1','open'],['7','other']])
    assert.throws(()=>db.prepare("INSERT INTO demo_obligations VALUES ('x','X',?,?)").run(amount,status))
})
test('no mutation or wallet lookup routes',async()=>{
  assert.equal((await call('/api/v1/demo','POST')).status,405)
  assert.equal((await call('/api/wallet')).status,404)
})
test('storage failure never becomes a positive decision',async()=>{
  const r=await call('/api/v1/demo','GET',{})
  assert.equal(r.status,503)
  assert.deepEqual(await r.json(),{error:'snapshot_unavailable'})
})
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
// Runs the lab page script against stub DOM nodes. fetchImpl defaults to the real handler.
const el=()=>({append(...args){this.args=args},replaceChildren(...args){this.rows=args}})
async function lab(fetchImpl=call){
  const nodes={'#amount':{value:'200'},form:el(),output:el(),'#summary':el(),'#items':el(),
    '#days':{value:'7'},'#schedule':el(),'#groups':el(),'#schedule-note':el()}
  const script=readFileSync('site/public/lab/index.html','utf8').split('<script>')[1].split('</script>')[0]
  const sandbox={document:{querySelector:k=>nodes[k],createElement:el},fetch:fetchImpl}
  await runInNewContext(script,sandbox)
  return {nodes,sandbox}
}
const text=node=>typeof node==='string'?node:node.args?node.args.map(text).join(''):node.textContent
const lines=list=>list.rows.map(li=>[text(li.args[0]),li.args[1].textContent])
test('page submits exact decimals to the actual handler',async()=>{
  const {nodes,sandbox}=await lab()
  assert.equal(nodes.output.textContent,'Short by 50.00 DEMO.')
  assert.equal(nodes['#items'].rows.length,5)
  nodes['#amount'].value='149.999999'
  await sandbox.check()
  assert.match(nodes.output.textContent,/0\.000001 DEMO/)
  nodes['#amount'].value='150.0000001'
  await sandbox.check()
  assert.match(nodes.output.textContent,/up to 6 decimal places/)
})
test('page shows the 7-day schedule grouped and reconciled',async()=>{
  const {nodes}=await lab()
  assert.deepEqual(lines(nodes['#schedule']),[
    ['Overdue','250.00'],['Due within 7 days','250.00'],['Due later','200.00'],
    ['Total open obligations','700.00'],['Available after all commitments and reserve','150.00']])
  const groups=nodes['#groups'].rows
  assert.deepEqual(groups.filter((_,i)=>i%2===0).map(h=>h.textContent),[
    'Overdue (due before 2026-12-18)','Due 2026-12-18 to 2026-12-25, both days included','Due after 2026-12-25'])
  assert.deepEqual(groups.filter((_,i)=>i%2===1).map(ul=>lines(ul)),[
    [['Compute reservation · due 2026-12-17','250.00']],
    [['Inference credits · due 2026-12-18','150.00'],['Research agreement · due 2026-12-25','100.00']],
    [['API renewals · due 2026-12-26','80.00'],['Milestone payable · due 2027-01-17','120.00']]])
  assert.match(nodes['#schedule-note'].textContent,/^As of 2026-12-18 UTC.*Overdue amounts still count in full/)
  assert.equal(nodes.output.textContent,'Short by 50.00 DEMO.')
})
test('page switches windows and shows an empty group as None',async()=>{
  const {nodes,sandbox}=await lab()
  nodes['#days'].value='30'
  await sandbox.loadSchedule()
  assert.deepEqual(lines(nodes['#schedule']).slice(0,3),[['Overdue','250.00'],['Due within 30 days','450.00'],['Due later','0.00']])
  assert.equal(nodes['#groups'].rows[5].rows[0].textContent,'None')
  nodes['#days'].value='1'
  await sandbox.loadSchedule()
  assert.deepEqual(lines(nodes['#schedule'])[1],['Due within 1 day','150.00'])
})
test('page ignores a stale schedule response that arrives last',async()=>{
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const slow=async path=>{if(path.endsWith('days=1'))await gate;return call(path)}
  const {nodes,sandbox}=await lab(slow)
  nodes['#days'].value='1'
  const older=sandbox.loadSchedule()
  nodes['#days'].value='30'
  await sandbox.loadSchedule()
  release()
  await older
  assert.deepEqual(lines(nodes['#schedule'])[1],['Due within 30 days','450.00'])
})
test('page reports an incomplete schedule and keeps the full-horizon check',async()=>{
  const fresh=database()
  fresh.db.prepare("INSERT INTO demo_obligations (id,label,amount,status) VALUES ('08','Undated','1000000','open')").run()
  const {nodes}=await lab(path=>call(path,'GET',fresh.env))
  assert.match(nodes['#schedule-note'].textContent,/^Schedule incomplete/)
  assert.equal(nodes['#schedule'].rows.length,0)
  assert.equal(nodes['#groups'].rows.length,0)
  assert.equal(nodes.output.textContent,'Short by 51.00 DEMO.')
})
// P3: the page formats at the scale the API reports, not a fixed 6 decimals.
const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})
test('page formats 18-decimal amounts exactly and accepts their precision',async()=>{
  const wei=(whole,fraction='')=>(whole+fraction.padEnd(18,'0')).replace(/^0+(?=.)/,'')
  const asked=[]
  const eth=async path=>{
    asked.push(path)
    if(path.startsWith('/api/v1/demo/schedule'))return json({decimals:18,asOf:'2026-12-18T00:00:00Z',cutoff:'2026-12-25T00:00:00Z',days:7,
      overdue:'0',dueWithinWindow:wei('1','000000000000000001'),dueLater:'0',committed:wei('1','000000000000000001'),
      unallocatedAfterAll:'-'+wei('0','5'),obligations:[]})
    const proposal=new URL('http://x'+path).searchParams.get('proposal')
    return json({asset:'ETH',decimals:18,balance:wei('1234'),committed:wei('1','000000000000000001'),reserve:'0',
      available:'-'+wei('0','000000000000000001'),after:String(-1n-BigInt(proposal)),shortfall:String(1n+BigInt(proposal)),
      fits:false,obligations:[{label:'Gas float',amount:'1'}]})
  }
  const {nodes,sandbox}=await lab(eth)
  assert.deepEqual(lines(nodes['#summary']),[['Wallet balance','1,234.00'],['Open obligations','1.000000000000000001'],
    ['Safety reserve','0.00'],['Available','−0.000000000000000001']])
  assert.deepEqual(lines(nodes['#items']),[['Gas float','0.000000000000000001']])
  assert.equal(nodes.output.textContent,'Short by 200.000000000000000001 ETH.')
  assert.deepEqual(lines(nodes['#schedule']).slice(1,2),[['Due within 7 days','1.000000000000000001']])
  assert.equal(lines(nodes['#schedule'])[4][1],'−0.50')
  nodes['#amount'].value='0.000000000000000001'
  await sandbox.check()
  assert.equal(asked.at(-1),'/api/v1/demo?proposal=1')
  assert.equal(nodes.output.textContent,'Short by 0.000000000000000002 ETH.')
  nodes['#amount'].value='0.0000000000000000001'
  await sandbox.check()
  assert.equal(nodes.output.textContent,'Enter a positive number with up to 18 decimal places.')
})
test('page refuses a response with an invalid scale instead of guessing',async()=>{
  const bad=async path=>path.startsWith('/api/v1/demo/schedule')?json({decimals:1.5}):json({asset:'X',decimals:-1,balance:'1'})
  const {nodes}=await lab(bad)
  assert.equal(nodes.output.textContent,'Snapshot unavailable. Try again.')
  assert.equal(nodes['#schedule-note'].textContent,'Schedule unavailable. Try again.')
})

test('page formats each response at its own scale, whichever arrives first',async()=>{
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const mixed=async path=>{
    if(path.startsWith('/api/v1/demo/schedule')){const r=json({decimals:18,asOf:'2026-12-18T00:00:00Z',cutoff:'2026-12-25T00:00:00Z',days:7,
      overdue:'0',dueWithinWindow:'0',dueLater:'0',committed:'0',unallocatedAfterAll:'1',obligations:[]});release();return r}
    await gate
    return call(path)
  }
  const {nodes}=await lab(mixed)
  assert.deepEqual(lines(nodes['#summary'])[0],['Wallet balance','1,000.00'])
  assert.equal(nodes.output.textContent,'Short by 50.00 DEMO.')
  assert.equal(lines(nodes['#schedule'])[4][1],'0.000000000000000001')
})
test('page refuses amounts longer than the API accepts',async()=>{
  const {nodes,sandbox}=await lab()
  nodes['#amount'].value='1'.repeat(31)
  await sandbox.check()
  assert.match(nodes.output.textContent,/up to 6 decimal places/)
  nodes['#amount'].value='1'.repeat(30)+'.5'
  await sandbox.check()
  assert.match(nodes.output.textContent,/^(Short by|Fits)/)
  const eth=async path=>path.startsWith('/api/v1/demo/schedule')?json({decimals:18}):json({asset:'ETH',decimals:18,balance:'0',committed:'0',reserve:'0',available:'0',after:'0',shortfall:'0',fits:true,obligations:[]})
  const e=await lab(eth)
  e.nodes['#amount'].value='1'.repeat(19)
  await e.sandbox.check()
  assert.equal(e.nodes.output.textContent,'Enter a smaller amount: at most 36 digits in atomic units.')
})
