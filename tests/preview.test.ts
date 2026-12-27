import {test} from 'node:test'
import assert from 'node:assert/strict'
import {api} from '../server/api.ts'
import {installDemo} from '../server/demo.ts'
import {Gateway} from '../server/gateway.ts'
import {Store} from '../server/store.ts'
import {hash} from '../server/guard.ts'

const headers={'x-tomato-local':'console'}
test('preview is browser-specific and cannot access the owner, credentials or evaluator',async()=>{
 const owner=new Store()
 owner.create({name:'Owner only'})
 let calls=0
 const g=new Gateway(owner,async()=>{calls++;throw Error('Owner transport must stay isolated')})
 const app=api(g,false,false,hash(crypto.randomUUID()),installDemo)
 const state='/api/demo/state'
 const open=async()=>{
 const r=await app.request(state,{headers})
 assert.equal(r.status,200)
 const cookie=r.headers.get('set-cookie')!
 assert.match(cookie,/HttpOnly/i)
 assert.match(cookie,/SameSite=Strict/i)
 const first:any=await r.json()
 assert.deepEqual(first.teams.map((t:any)=>t.name),['Customer Care'])
 assert.equal(first.traces.length,0)
 return {...headers,cookie:cookie.split(';')[0]}
 }
 const a=await open(),b=await open()
 const post=(path:string,input:unknown,h:Record<string,string>=a)=>app.request('/api/'+path,{method:'POST',headers:h,body:JSON.stringify(input)})
 assert.equal((await app.request(state)).status,403)
 assert.equal((await app.request(state,{headers:{...a,origin:'https://example.invalid'}})).status,403)
 assert.equal((await app.request('/api/admin/state',{headers:a})).status,403)
 assert.equal((await app.request('/api/eval/providers',{headers:a})).status,404)
 for(const path of ['teams','prompts','care/issue','care/settings','care/eval','promote']){
 assert.equal((await post('admin/'+path,{})).status,403)
 assert.equal((await post('demo/'+path,{})).status,404)
 }
 const run=await post('demo/care/run',{text:'What is your refund policy? Demo email guest@example.test',model:'auto',fail:'groq'})
 assert.equal(run.status,200)
 assert.equal((await post('demo/care/run',{text:'test'},headers)).status,409)
 const resolve=async(h:Record<string,string>)=>await (await post('demo/care/refund',{order:'TM-1042'},h)).json() as any
 const first=await resolve(a),second=await resolve(a),other=await resolve(b)
 assert.equal(first.decision,'Approved')
 assert.equal(second.decision,'Already refunded')
 assert.equal(other.decision,'Approved')
 assert.equal(first.reference,second.reference)
 const data:any=await (await app.request(state,{headers:a})).json()
 const trace=data.traces.find((t:any)=>t.source==='Studio')
 assert.equal(trace.redacted.EMAIL,1)
 assert.equal(trace.fallback,true)
 assert.equal(trace.mode,'simulation')
 assert.ok(!JSON.stringify(data).includes('guest@example.test'))
 assert.equal(calls,0)
 assert.equal(owner.traces().length,0)
 assert.equal(owner.all('select * from refunds').length,0)
 assert.equal(owner.team('care')!.tokens,0)
})
test('normal lab and judge profiles do not grant demo access by default',async()=>{
 for(const mode of ['simulation','real']){
 const app=api(new Gateway(new Store(),async()=>{throw Error()},mode),true)
 assert.equal((await app.request('/api/demo/state',{headers})).status,404)
 assert.equal((await app.request('/api/admin/state',{headers})).status,403)
 }
})
