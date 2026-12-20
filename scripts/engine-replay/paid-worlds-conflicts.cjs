'use strict'
const assert = require('node:assert/strict')

async function probe(db) {
  const schema = '"fm_paid"'
  await db.$executeRawUnsafe(`CREATE FUNCTION ${schema}.fail_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic abort' USING ERRCODE='40001'; END $$`)
  await db.$executeRawUnsafe(`CREATE TRIGGER abort_probe AFTER INSERT ON ${schema}."FileBlob"
    FOR EACH ROW WHEN (NEW.key = 'offline-probe') EXECUTE FUNCTION ${schema}.fail_write()`)
  for (const raw of [false, true]) {
    let caught
    try {
      await db.$transaction(async tx => {
        if (raw) await tx.$executeRawUnsafe(`INSERT INTO ${schema}."FileBlob" ("key",data,"contentType")
          VALUES ('offline-probe',''::bytea,'offline')`)
        else await tx.fileBlob.create({ data: { key: 'offline-probe', data: Buffer.from('probe'), contentType: 'offline' } })
      }, { isolationLevel: 'Serializable' })
    } catch (e) { caught = e }
    assert.equal(caught?.code, raw ? 'P2010' : 'P2034')
    if (raw) assert.equal(caught.meta?.code, '40001')
    console.log(JSON.stringify({ probe: raw ? 'raw' : 'prisma', code: caught.code, sqlState: caught.meta?.code }))
    assert.equal(await db.fileBlob.count(), 0)
  }
  await db.$executeRawUnsafe(`DROP TRIGGER abort_probe ON ${schema}."FileBlob"`)
  await db.$executeRawUnsafe(`DROP FUNCTION ${schema}.fail_write()`)
}

// AFTER row triggers abort the actual statement after PostgreSQL has done the
// write. nextval is non-transactional: a rollback consumes exactly one fault.
// All schema, table and trigger names here are constants in the test harness.
const extraSites = [
  ['job_claim', 'GenerationJob', 'UPDATE', `NEW.status='RUNNING' AND OLD.status='QUEUED'`],
  ['identity_attached', 'Game', 'UPDATE', `NEW.status='TARGETS_GENERATING' AND OLD.status <> NEW.status`],
  ['subject_upgrade', 'AuditLog', 'INSERT', `NEW.action='generation:subject-upgrade'`],
  ['target_instance', 'TargetInstance', 'INSERT'],
  ['target_variant', 'TargetVariantAsset', 'INSERT'],
  ['target_attempt', 'TargetVariantAsset', 'UPDATE', 'OLD.attempts < NEW.attempts'],
  ['target_attached', 'TargetInstance', 'UPDATE', 'OLD."spriteAssetId" IS NULL AND NEW."spriteAssetId" IS NOT NULL'],
  ['notification_queued', 'AuditLog', 'INSERT', `NEW.action='local-patch:notification-pending'`],
  ['notification_claimed', 'AuditLog', 'UPDATE', `CASE WHEN NEW.action='local-patch:notification-pending'
    THEN NEW."metaJson"::jsonb->>'state'='sending' ELSE false END`],
  ['delivery_confirmed', 'Game', 'UPDATE', `NEW.status='DELIVERED' AND OLD.status='READY'`],
  ...['pending','settled'].map(state => ['wallet_spot_judge_' + state, 'WorldBudgetLedger', 'UPDATE',
    `NEW."snapshotJson"::jsonb->'requests'->-1->>'scope'='judge'
      AND NEW."snapshotJson"::jsonb->'requests'->-1->>'requestKey' NOT LIKE 'wizard:identity-style:%'
      AND NEW."snapshotJson"::jsonb->'requests'->-1->>'state'='${state}'`])
]
const productionSites = [
  ...extraSites,
  ['wallet_open', 'WorldBudgetLedger', 'INSERT'],
  ['identity_receipt', 'AuditLog', 'INSERT', `NEW.action='board-wizard:identity-response'`],
  ['sheet_bytes', 'FileBlob', 'INSERT', `NEW."contentType"='image/png' AND NEW.key LIKE 'private/ast_%'`],
  ['avatar_asset', 'Asset', 'INSERT', `NEW.type='AVATAR'`],
  ['identity_verdict', 'AuditLog', 'INSERT', `NEW.action='board-wizard:identity-style-reviewed'`],
  ['target_bytes', 'FileBlob', 'INSERT', `NEW."contentType"='image/png' AND NEW.key LIKE 'game/ast_lp_%'`],
  ['target_asset', 'Asset', 'INSERT', `NEW.type='TARGET_SPRITE'`],
  ['hide_persisted', 'TargetVariantAsset', 'UPDATE', `OLD."assetId" IS NULL AND NEW."assetId" IS NOT NULL`],
  ['hide_approved', 'TargetVariantAsset', 'UPDATE', `OLD."assetId" IS NOT NULL AND NEW."judgeJson" IS DISTINCT FROM OLD."judgeJson"`],
  ['publication', 'Game', 'UPDATE', `NEW.status='READY' AND OLD.status <> NEW.status`],
  ...['image', 'judge'].map(scope => ['retained_' + scope, 'FileBlob', 'INSERT',
    `CASE WHEN NEW."contentType"='application/vnd.findme.retained-purchase+json' THEN
      convert_from(NEW.data,'UTF8')::jsonb->>'scope'='${scope}' ELSE false END`]),
  ...['intent','claim','submitted','outcome'].map(kind => ['background_' + kind, 'AuditLog', 'INSERT',
    `CASE WHEN NEW.action='generation:sol-background-review' THEN NEW."metaJson"::jsonb->>'kind'='${kind}' ELSE false END`]),
  ...['identity','image','judge'].flatMap(scope => ['pending','settled'].map(state => [
    'wallet_' + scope + '_' + state, 'WorldBudgetLedger', 'UPDATE',
    `NEW."snapshotJson"::jsonb->'requests'->-1->>'scope'='${scope}' AND NEW."snapshotJson"::jsonb->'requests'->-1->>'state'='${state}'`
  ]))
]

async function install(db, mode) {
  const sites = mode === '--checkpoints' ? ['source','measurement'].map(kind => [
    'checkpoint_' + kind, 'FileBlob', 'INSERT', `NEW.key LIKE 'private:board-conditioned-checkpoint:v1:%:${kind}'`
  ]) : mode === '--writes' ? extraSites : productionSites
  await db.$executeRawUnsafe(`CREATE FUNCTION "fm_paid".abort_once() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval(('fm_paid.' || TG_NAME)::regclass) = 1 THEN
        RAISE EXCEPTION 'offline serialization failure' USING ERRCODE='40001';
      END IF;
      RETURN NULL;
    END $$`)
  for (const [site, table, operation, condition] of sites) {
    await db.$executeRawUnsafe(`CREATE SEQUENCE "fm_paid".${site}`)
    await db.$executeRawUnsafe(`CREATE TRIGGER ${site} AFTER ${operation} ON "fm_paid"."${table}"
      FOR EACH ROW ${condition ? 'WHEN (' + condition + ')' : ''} EXECUTE FUNCTION "fm_paid".abort_once()`)
  }
  return async () => {
    const rows = await db.$queryRawUnsafe(sites.map(([name]) =>
      `SELECT '${name}' AS site, is_called, last_value AS visits FROM "fm_paid".${name}`).join(' UNION ALL '))
    return { injections: Object.fromEntries(rows.map(r => [r.site, Number(r.is_called)])),
      missing: rows.filter(r => !r.is_called || r.visits < 2n).map(r => r.site) }
  }
}
module.exports = { probe, install }
