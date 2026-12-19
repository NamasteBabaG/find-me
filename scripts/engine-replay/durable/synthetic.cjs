'use strict'
const { strict: assert } = require('node:assert')
const identityModel = 'gpt-image-2.6-sunburst'
const approve = slot => ({ op:'approve',slot })
const saved = (slot,proof) => ({op:'saved',slot,proof})
const pay = (key,slot,price,model = identityModel) => ({op:'pay',key,slot,price,model})
const judge = slot => pay('judge-' + slot,slot,20000,'synthetic-review')
function fixture(kind, seed, catalog, projection) {
  const s = { kind, seed, catalog, version:13, epoch:1, verified:kind!=='T06', blocked:0, revoked:false,
    settled:0, reserved:0, peak:0, cap:6000000, approved:[], writes:[], assets:{}, candidates:[], holds:{},
    plan:[], cursor:0, turns:[], owner:'queue', reclaims:0, staleRefused:0, deadline:Date.now()+43200000 }
  const slot = 'GIZA/3'
  if (projection) {
    assert.equal(projection.id,kind)
    const start = projection.frames[0]
    const initial = require('../contract.json').cases.find(x=>x.id===kind).syntheticInitialState
    s.settled=initial.settled
    s.reserved=initial.reservedTotal
    s.startingExposure=s.settled+s.reserved
    s.tail=start.decision.required
    s.protectedOptional=start.decision.excluded.some(e=>e.why==='PROTECT_MANDATORY_TAIL')
    s.approved=start.input.filter(x=>x.approval).map(x=>x.slot)
    const branches = new Map()
    for (const frame of projection.frames) {
      const d=frame.decision
      if (d.kind==='NO_PATH') { s.plan.push({op:'service',reason:d.reason});break }
      if (d.kind==='DONE') break
      const a=d.actions[0]
      assert.ok(a && a.after+a.protectedTail<=s.cap)
      if (!branches.has(a.slot)) branches.set(a.slot,[])
      const path=branches.get(a.slot)
      if (a.maxAdditional) path.push(pay(a.action+'-'+a.slot,a.slot,a.maxAdditional,a.action==='PAINT'?identityModel:'synthetic-review'))
      if (a.action==='COMMIT') path.push(saved(a.slot,'verified-'+a.input),approve(a.slot))
    }
    const paths=[...branches.values()]
    if ([53,233].includes(seed)) paths.reverse()
    s.plan.push(...paths.flat())
  } else if (kind==='T05') {
    s.approved=catalog.filter(x=>x!==slot && x!=='MARRAKECH/3')
    s.reserved=20000
    s.replacement=true
    s.badRank='giza-old'
    s.goodRank='ref-second,ref-third'
    s.scaleReview='ref-third'
    const pending=[{op:'poll',key:'existing-review'},approve('MARRAKECH/3')]
    s.plan=[pay('first',slot,150000),...pending,pay('second',slot,130000),pay('third',slot,130000),
      {op:'rank',slot},approve(slot)]
  } else if (kind==='T06') {
    const order = [53,233].includes(seed) ? [...catalog].reverse() : catalog
    s.plan=[pay('identity','identity',100000),...order.flatMap(x=>[pay('paint-'+x,x,130000),judge(x),approve(x)])]
  } else if (['T07','T08','T09','T10'].includes(kind)) {
    s.approved=catalog.filter(x=>x!==slot)
    s.plan=[pay('one',slot,kind==='T07'?150000:130000),approve(slot)]
  } else if (kind==='T11') {
    s.approved=catalog.filter(x=>x!==slot && x!=='SYDNEY/3')
    s.plan=[saved(slot,'saved-verdict'),approve(slot),judge('SYDNEY/3'),approve('SYDNEY/3')]
  } else if (kind==='T12') s.approved=catalog.slice()
  else assert.ok(['load','roll','sibling'].includes(kind))
  for (const a of s.plan) if (a.price && a.model!=='synthetic-review') assert.equal(a.model,identityModel)
  s.permitted=Object.fromEntries(s.plan.filter(a=>a.op==='pay').map(a=>[a.key,a.price]))
  assert.equal(Object.keys(s.permitted).length,s.plan.filter(a=>a.op==='pay').length)
  s.frozen=s.approved.slice()
  for (const x of s.approved) s.assets[x]='prior-'+x
  return s
}
module.exports={fixture,identityModel}
