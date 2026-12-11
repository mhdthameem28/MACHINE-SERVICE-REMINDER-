import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLog,
  batches,
  batchStageHistory,
  emailRecipients,
  idempotencyKeys,
  materials,
  notifications,
  parts,
  partStockMovements,
  scrapLogs,
  stages,
  stockMovements,
  users,
} from '../db/schema.ts';
import { sendAlertEmail } from './mailer.ts';
import {
  MATERIAL_UNITS,
  normalizeMaterialUnit,
  normalizeReceiveUnit,
  resolveCanonicalUnit,
} from '../lib/units.ts';

export class DomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'execute'>;

function hashIdempotencyPayload(payload: unknown): string {
  const canonical = JSON.stringify(payload, (_key, val) => {
    if (val instanceof Date) return val.toISOString();
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.keys(val)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          const v = (val as Record<string, unknown>)[k];
          if (v !== undefined) acc[k] = v;
          return acc;
        }, {});
    }
    return val;
  });
  return crypto.createHash('sha256').update(canonical || '').digest('hex');
}

async function claimIdempotencyKey(
  tx: DbExecutor,
  scope: string,
  userId: number,
  rawKey: string | undefined,
  requestHash: string
): Promise<number | null> {
  const key = rawKey?.trim();
  if (!key) return null;
  if (key.length > 128) {
    throw new DomainError('Invalid idempotency key.', 400);
  }

  const inserted = await tx
    .insert(idempotencyKeys)
    .values({
      scope,
      userId,
      key,
      requestHash,
      responseJson: null,
    })
    .onConflictDoNothing({
      target: [idempotencyKeys.scope, idempotencyKeys.userId, idempotencyKeys.key],
    })
    .returning({ id: idempotencyKeys.id });

  if (inserted.length > 0) {
    return inserted[0].id;
  }

  const existing = await tx
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.scope, scope),
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.key, key)
      )
    )
    .for('update')
    .limit(1);

  if (existing.length > 0 && existing[0].requestHash !== requestHash) {
    throw new DomainError(
      'Duplicate submission key reused with different request parameters.',
      409
    );
  }

  throw new DomainError(
    'Duplicate submission prevented. This transaction has already been recorded.',
    409
  );
}

async function finalizeIdempotencyKey(
  tx: DbExecutor,
  recordId: number | null,
  summary: unknown
) {
  if (!recordId) return;
  await tx
    .update(idempotencyKeys)
    .set({ responseJson: JSON.stringify(summary) })
    .where(eq(idempotencyKeys.id, recordId));
}

export async function getKnownPartNames(): Promise<string[]> {
  const [batchPartRows, masterPartRows] = await Promise.all([
    db
      .selectDistinct({ partName: batches.partName })
      .from(batches)
      .where(sql`${batches.partName} IS NOT NULL AND trim(${batches.partName}) <> ''`),
    db
      .select({ name: parts.name })
      .from(parts)
      .where(eq(parts.active, true)),
  ]);

  const unique = new Set<string>();
  for (const r of masterPartRows) {
    if (r.name?.trim()) unique.add(r.name.trim());
  }
  for (const r of batchPartRows) {
    if (r.partName?.trim()) unique.add(r.partName.trim());
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

export async function getMaterialStockSummary(executor: DbExecutor, materialId: number) {
  const rows = await executor
    .select({
      receipts: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'receipt' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
      issues: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'issue' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
      adjustments: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'adjustment' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
      currentStock: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'receipt' THEN ${stockMovements.quantity} WHEN ${stockMovements.type} = 'issue' THEN -${stockMovements.quantity} WHEN ${stockMovements.type} = 'adjustment' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
      movementCount: sql<number>`COUNT(*)::int`,
    })
    .from(stockMovements)
    .where(eq(stockMovements.materialId, materialId));

  return (
    rows[0] ?? {
      receipts: 0,
      issues: 0,
      adjustments: 0,
      currentStock: 0,
      movementCount: 0,
    }
  );
}

export async function getAllMaterialsWithStock(includeInactive = false) {
  try {
    const [materialRows, ledgerRows] = await Promise.all([
      includeInactive
        ? db.select().from(materials).orderBy(asc(materials.code))
        : db
            .select()
            .from(materials)
            .where(eq(materials.active, true))
            .orderBy(asc(materials.code)),
      db
        .select({
          materialId: stockMovements.materialId,
          receipts: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'receipt' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
          issues: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'issue' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
          adjustments: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'adjustment' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
          currentStock: sql<number>`COALESCE(SUM(CASE WHEN ${stockMovements.type} = 'receipt' THEN ${stockMovements.quantity} WHEN ${stockMovements.type} = 'issue' THEN -${stockMovements.quantity} WHEN ${stockMovements.type} = 'adjustment' THEN ${stockMovements.quantity} ELSE 0 END), 0)::double precision`,
          lastMovementDate: sql<string | null>`MAX(${stockMovements.movementDate})`,
        })
        .from(stockMovements)
        .groupBy(stockMovements.materialId),
    ]);

    const ledgerMap = new Map(ledgerRows.map((r) => [r.materialId, r]));

    return materialRows.map((m) => {
      const ledger = ledgerMap.get(m.id);
      const currentStock = Number((ledger?.currentStock ?? 0).toFixed(4));
      return {
        ...m,
        receipts: Number((ledger?.receipts ?? 0).toFixed(4)),
        issues: Number((ledger?.issues ?? 0).toFixed(4)),
        adjustments: Number((ledger?.adjustments ?? 0).toFixed(4)),
        currentStock,
        isBelowReorder: currentStock <= m.reorderLevel,
        lastMovementDate: ledger?.lastMovementDate ?? null,
      };
    });
  } catch (error) {
    console.error('Database query failed in getAllMaterialsWithStock:', error);
    throw new Error('Failed to load materials stock summary.', { cause: error });
  }
}

export function isLegacyAdjustmentOnlyBatchSql(
  batchIdCol: typeof batches.id | any = batches.id,
  noteCol: typeof batches.note | any = batches.note
) {
  return sql`(
    (
      EXISTS (
        SELECT 1 FROM stock_movements sm
        WHERE sm.batch_id = ${batchIdCol}
          AND sm.type = 'adjustment'
          AND sm.quantity > 0
      )
      OR COALESCE(${noteCol}, '') LIKE 'Stock Adjustment (+%'
      OR COALESCE(${noteCol}, '') LIKE 'Bulk Adjustment (+%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM stock_movements sm
      WHERE sm.batch_id = ${batchIdCol}
        AND sm.type = 'receipt'
    )
  )`;
}

async function getOpenStage1ReceiptLots(
  tx: DbExecutor,
  materialId: number,
  stage1Id: number
) {
  return tx
    .select()
    .from(batches)
    .where(
      and(
        eq(batches.materialId, materialId),
        eq(batches.currentStageId, stage1Id),
        gt(batches.quantity, 0),
        sql`NOT (${isLegacyAdjustmentOnlyBatchSql(batches.id, batches.note)})`
      )
    )
    .orderBy(asc(batches.createdAt), asc(batches.id))
    .for('update');
}

export async function getStockAdjustmentHistory(params?: {
  materialId?: number;
  limit?: number;
}) {
  const signedExpr = sql`CASE WHEN ${stockMovements.type} = 'receipt' THEN ${stockMovements.quantity} WHEN ${stockMovements.type} = 'issue' THEN -${stockMovements.quantity} WHEN ${stockMovements.type} = 'adjustment' THEN ${stockMovements.quantity} ELSE 0 END`;

  const running = db
    .select({
      id: stockMovements.id,
      materialId: stockMovements.materialId,
      type: stockMovements.type,
      quantity: stockMovements.quantity,
      unit: stockMovements.unit,
      reason: stockMovements.reason,
      note: stockMovements.note,
      movementDate: stockMovements.movementDate,
      createdAt: stockMovements.createdAt,
      userId: stockMovements.userId,
      runningAfter: sql<number>`SUM(${signedExpr}) OVER (PARTITION BY ${stockMovements.materialId} ORDER BY ${stockMovements.movementDate} ASC, ${stockMovements.id} ASC)::double precision`.as(
        'running_after'
      ),
    })
    .from(stockMovements)
    .as('running');

  const conditions = [eq(running.type, 'adjustment')];
  if (params?.materialId) {
    conditions.push(eq(running.materialId, params.materialId));
  }

  const limit = Math.min(Math.max(params?.limit ?? 100, 1), 500);

  const rows = await db
    .select({
      id: running.id,
      materialId: running.materialId,
      materialCode: materials.code,
      materialName: materials.name,
      unit: sql<string>`COALESCE(${running.unit}, ${materials.unit})`,
      quantity: running.quantity,
      newStock: running.runningAfter,
      reason: running.reason,
      note: running.note,
      movementDate: running.movementDate,
      createdAt: running.createdAt,
      userId: running.userId,
      userName: users.name,
      userEmail: users.email,
    })
    .from(running)
    .innerJoin(materials, eq(running.materialId, materials.id))
    .innerJoin(users, eq(running.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(running.movementDate), desc(running.id))
    .limit(limit);

  return rows.map((r) => {
    const newStock = Number(r.newStock.toFixed(4));
    const quantity = Number(r.quantity.toFixed(4));
    const previousStock = Number((newStock - quantity).toFixed(4));
    return {
      id: r.id,
      materialId: r.materialId,
      materialCode: r.materialCode,
      materialName: r.materialName,
      unit: r.unit,
      previousStock,
      quantity,
      newStock,
      reason: r.reason ?? 'Stock Adjustment',
      note: r.note ?? null,
      movementDate: r.movementDate,
      createdAt: r.createdAt,
      userId: r.userId,
      userName: r.userName,
      userEmail: r.userEmail,
    };
  });
}

async function evaluateReorderAlert(
  tx: DbExecutor,
  materialId: number,
  triggeredByUserId: number
): Promise<{
  currentStock: number;
  alertTriggered: boolean;
  emailQueuedForDispatch?: { recipients: string[]; subject: string; body: string };
}> {
  const matRows = await tx
    .select()
    .from(materials)
    .where(eq(materials.id, materialId))
    .limit(1);
  const material = matRows[0];
  if (!material) {
    throw new DomainError('Material not found', 404);
  }

  const summary = await getMaterialStockSummary(tx, materialId);
  const currentStock = Number(summary.currentStock.toFixed(4));

  if (currentStock <= material.reorderLevel) {
    if (!material.reorderAlertSent) {
      // Throttle: alert once per breach
      const targetUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.active, true),
            inArray(users.role, ['admin', 'store_keeper'])
          )
        );

      const recipientRows = await tx
        .select({ email: emailRecipients.email })
        .from(emailRecipients)
        .where(eq(emailRecipients.active, true));

      const recipientEmails = recipientRows.map((r) => r.email);
      const title = `Reorder Alert: ${material.code} (${material.name})`;
      const message = `${material.name} (${material.code}) is at ${currentStock} ${material.unit}, at or below its reorder level of ${material.reorderLevel} ${material.unit}.`;

      if (targetUsers.length > 0) {
        await tx.insert(notifications).values(
          targetUsers.map((u) => ({
            userId: u.id,
            type: 'reorder_alert',
            title,
            message,
            entityType: 'material',
            entityId: String(material.id),
            emailSent: false,
            emailRecipientsCount: recipientEmails.length,
            isRead: false,
          }))
        );
      }

      await tx
        .update(materials)
        .set({ reorderAlertSent: true })
        .where(eq(materials.id, material.id));

      await tx.insert(auditLog).values({
        userId: triggeredByUserId,
        action: 'REORDER_ALERT_TRIGGERED',
        entity: 'material',
        entityId: String(material.id),
        details: JSON.stringify({
          code: material.code,
          currentStock,
          reorderLevel: material.reorderLevel,
          recipientCount: recipientEmails.length,
        }),
      });

      return {
        currentStock,
        alertTriggered: true,
        emailQueuedForDispatch: {
          recipients: recipientEmails,
          subject: `[Abone Cut Pieces Tracking] Reorder Level Reached: ${material.code} — ${material.name}`,
          body: `${message}\n\nPlease arrange replenishment for ${material.name} (${material.code}).\nCurrent ledger balance: ${currentStock} ${material.unit}\nConfigured reorder threshold: ${material.reorderLevel} ${material.unit}`,
        },
      };
    }
    return { currentStock, alertTriggered: false };
  }

  // Stock recovered above reorder level -> reset breach flag
  if (material.reorderAlertSent) {
    await tx
      .update(materials)
      .set({ reorderAlertSent: false })
      .where(eq(materials.id, material.id));
  }

  return { currentStock, alertTriggered: false };
}

async function generateNextBatchId(tx: DbExecutor, refDate: Date): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('generate_batch_id'))`);

  const y = refDate.getUTCFullYear();
  const m = String(refDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(refDate.getUTCDate()).padStart(2, '0');
  const prefix = `BATCH-${y}${m}${d}-`;

  const existing = await tx
    .select({ id: batches.id })
    .from(batches)
    .where(sql`${batches.id} LIKE ${prefix + '%'}`)
    .orderBy(desc(batches.id))
    .limit(1);

  let nextSeq = 1;
  if (existing.length > 0) {
    const tail = existing[0].id.slice(prefix.length);
    const parsed = Number.parseInt(tail, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextSeq = parsed + 1;
    }
  }
  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

async function assertBatchNumberUnique(
  tx: DbExecutor,
  batchNumber: string,
  excludeBatchId?: string
): Promise<void> {
  const trimmed = batchNumber.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`batchno:${lower}`}))`
  );
  const dup = await tx
    .select({ id: batches.id })
    .from(batches)
    .where(
      excludeBatchId
        ? and(
            ne(batches.id, excludeBatchId),
            sql`${batches.batchNumber} IS NOT NULL AND lower(trim(${batches.batchNumber})) = ${lower}`
          )
        : sql`${batches.batchNumber} IS NOT NULL AND lower(trim(${batches.batchNumber})) = ${lower}`
    )
    .limit(1);
  if (dup.length > 0) {
    throw new DomainError(
      `Duplicate batch number "${trimmed}". A batch with this number (${dup[0].id}) already exists.`,
      409
    );
  }
}

async function generateUniqueChildBatchNumber(
  tx: DbExecutor,
  baseBatchNumber: string,
  fallbackBatchId: string
): Promise<string> {
  const trimmedBase = baseBatchNumber.trim() || fallbackBatchId;
  for (let suffix = 1; suffix <= 99; suffix += 1) {
    const candidate = `${trimmedBase}-R${suffix}`.slice(0, 100);
    const lower = candidate.toLowerCase();
    const existing = await tx
      .select({ id: batches.id })
      .from(batches)
      .where(
        sql`${batches.batchNumber} IS NOT NULL AND lower(trim(${batches.batchNumber})) = ${lower}`
      )
      .limit(1);
    if (existing.length === 0) {
      return candidate;
    }
  }
  return fallbackBatchId;
}

export async function receiveStock(params: {
  materialId: number;
  quantity: number;
  unit?: string;
  batchNumber?: string;
  movementDate: Date;
  sendToLaserCutting: boolean;
  partName?: string;
  piecesQuantity?: number;
  note?: string;
  userId: number;
  idempotencyKey?: string;
}) {
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
    throw new DomainError('Quantity must be a positive number.');
  }

  let requestedUnit: string | undefined;
  if (params.unit !== undefined && params.unit !== null && String(params.unit).trim() !== '') {
    const normalized = normalizeReceiveUnit(params.unit);
    if (!normalized) {
      throw new DomainError(
        'Invalid unit selected. Allowed units: kg, sheets, rods, pcs, liters, meters, qty.'
      );
    }
    requestedUnit = normalized;
  }

  const trimmedBatchNumber = params.batchNumber?.trim() || '';
  if (trimmedBatchNumber.length > 100) {
    throw new DomainError('Batch number must be 100 characters or fewer.');
  }

  const trimmedPartName = params.partName?.trim() || '';
  const piecesQty =
    params.piecesQuantity !== undefined && params.piecesQuantity !== null
      ? Number(params.piecesQuantity)
      : NaN;

  if (params.sendToLaserCutting) {
    if (!trimmedPartName) {
      throw new DomainError('Part Name is required when dispatching directly to Laser Cutting.');
    }
    if (!Number.isInteger(piecesQty) || piecesQty <= 0) {
      throw new DomainError(
        'Quantity of pieces must be a positive whole number when dispatching directly to Laser Cutting.'
      );
    }
  }

  const normalizedNote = params.note?.trim() || null;

  try {
    const result = await db.transaction(async (tx) => {
      const idempotencyRecordId = await claimIdempotencyKey(
        tx,
        'stock_receive',
        params.userId,
        params.idempotencyKey,
        hashIdempotencyPayload({
          materialId: params.materialId,
          quantity: params.quantity,
          unit: requestedUnit ?? null,
          batchNumber: trimmedBatchNumber || null,
          movementDate: params.movementDate.toISOString(),
          sendToLaserCutting: params.sendToLaserCutting,
          partName: params.sendToLaserCutting ? trimmedPartName : null,
          piecesQuantity: params.sendToLaserCutting ? piecesQty : null,
          note: normalizedNote,
        })
      );

      // Lock material row to serialize stock & opening checks and reorder evaluation
      const matRows = await tx
        .select()
        .from(materials)
        .where(eq(materials.id, params.materialId))
        .for('update')
        .limit(1);
      const material = matRows[0];
      if (!material || !material.active) {
        throw new DomainError('Selected material is inactive or does not exist.', 404);
      }

      const unitResolution = resolveCanonicalUnit(
        requestedUnit,
        material.unit,
        `${material.code} (${material.name})`
      );
      if (!unitResolution.ok) {
        throw new DomainError(unitResolution.error, 400);
      }
      const canonicalMaterialUnit = unitResolution.unit;

      // Duplicate custom batch number protection on new receipts
      if (trimmedBatchNumber) {
        const lowerBatchNo = trimmedBatchNumber.toLowerCase();
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`batchno:${lowerBatchNo}`}))`
        );
        const dupBatch = await tx
          .select({ id: batches.id })
          .from(batches)
          .where(
            sql`${batches.batchNumber} IS NOT NULL AND lower(trim(${batches.batchNumber})) = ${lowerBatchNo}`
          )
          .limit(1);
        if (dupBatch.length > 0) {
          throw new DomainError(
            `Duplicate batch number "${trimmedBatchNumber}". A batch with this number (${dupBatch[0].id}) already exists.`,
            409
          );
        }
      } else if (!params.idempotencyKey?.trim()) {
        // Fallback protection against rapid accidental double-POSTs without Idempotency-Key or custom Batch Number
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`receive_dup:${params.userId}:${material.id}`}))`
        );
        const recentCutoff = new Date(Date.now() - 3000);
        const targetUnit = requestedUnit ?? material.unit;
        const recentDuplicates = await tx
          .select({ id: batches.id })
          .from(stockMovements)
          .innerJoin(batches, eq(stockMovements.batchId, batches.id))
          .where(
            and(
              eq(stockMovements.materialId, material.id),
              eq(stockMovements.type, 'receipt'),
              eq(stockMovements.userId, params.userId),
              eq(stockMovements.quantity, params.quantity),
              sql`COALESCE(${stockMovements.unit}, ${material.unit}) = ${targetUnit}`,
              eq(stockMovements.movementDate, params.movementDate),
              sql`${stockMovements.createdAt} >= ${recentCutoff}`,
              sql`${batches.partName} IS NOT DISTINCT FROM ${params.sendToLaserCutting ? trimmedPartName : null}`,
              sql`${batches.piecesQuantity} IS NOT DISTINCT FROM ${params.sendToLaserCutting ? piecesQty : null}`,
              sql`${stockMovements.note} IS NOT DISTINCT FROM ${normalizedNote}`
            )
          )
          .limit(1);

        if (recentDuplicates.length > 0) {
          throw new DomainError(
            `Duplicate stock receipt prevented. An identical receipt (${recentDuplicates[0].id}) was just recorded.`,
            409
          );
        }
      }

      const activeStages = await tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id));

      if (activeStages.length === 0) {
        throw new DomainError('No active production stages are configured.');
      }

      const stage1 = activeStages[0];
      const stage2 = activeStages[1];
      if (params.sendToLaserCutting && !stage2) {
        throw new DomainError(
          'Cannot send immediately to next stage because fewer than two active stages exist.'
        );
      }

      // Check if this is the first stock movement for this material
      const priorMovements = await tx
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(stockMovements)
        .where(eq(stockMovements.materialId, material.id));
      const isOpening = (priorMovements[0]?.count ?? 0) === 0;

      const now = new Date();
      const batchId = await generateNextBatchId(tx, now);
      const effectiveBatchNumber = trimmedBatchNumber || batchId;
      const targetStage = params.sendToLaserCutting ? stage2 : stage1;
      const effectiveUnit = canonicalMaterialUnit;

      const [createdBatch] = await tx
        .insert(batches)
        .values({
          id: batchId,
          batchNumber: effectiveBatchNumber,
          materialId: material.id,
          currentStageId: targetStage.id,
          quantity: params.quantity,
          unit: effectiveUnit,
          partName: params.sendToLaserCutting ? trimmedPartName : null,
          piecesQuantity: params.sendToLaserCutting ? piecesQty : null,
          note: params.note?.trim() || null,
          createdAt: now,
          createdBy: params.userId,
        })
        .returning();

      // Stage 01 history row
      await tx.insert(batchStageHistory).values({
        batchId,
        batchNumber: effectiveBatchNumber,
        stageId: stage1.id,
        qtyIn: null,
        qtyRejected: 0,
        qtyOut: params.sendToLaserCutting ? piecesQty : null,
        rejectionReason: null,
        movedAt: now,
        movedBy: params.userId,
        note: params.note?.trim() || 'Received into raw material store',
      });

      // If immediate dispatch checked -> second history row with exact same timestamp & user ID
      if (params.sendToLaserCutting && stage2) {
        await tx.insert(batchStageHistory).values({
          batchId,
          batchNumber: effectiveBatchNumber,
          stageId: stage2.id,
          qtyIn: piecesQty,
          qtyRejected: 0,
          qtyOut: piecesQty,
          rejectionReason: null,
          movedAt: now,
          movedBy: params.userId,
          note: `Immediate dispatch to ${stage2.name} · Part: ${trimmedPartName} (${piecesQty} pcs)`,
        });
      }

      // Ledger receipt row
      const [receiptMovement] = await tx
        .insert(stockMovements)
        .values({
          materialId: material.id,
          type: 'receipt',
          quantity: params.quantity,
          unit: effectiveUnit,
          batchId,
          isOpening,
          reason: isOpening ? 'Opening Stock' : 'Stock Receipt',
          movementDate: params.movementDate,
          createdAt: now,
          userId: params.userId,
          note: params.note?.trim() || null,
        })
        .returning();

      // If sent immediately to Stage 02 (Laser Cutting), record ledger issue from raw material store
      if (params.sendToLaserCutting && stage2) {
        await tx.insert(stockMovements).values({
          materialId: material.id,
          type: 'issue',
          quantity: params.quantity,
          unit: effectiveUnit,
          batchId,
          isOpening: false,
          reason: `Dispatched to ${stage2.name}`,
          movementDate: params.movementDate,
          createdAt: now,
          userId: params.userId,
          note: `Immediate dispatch from ${stage1.name} to ${stage2.name} (${trimmedPartName}, ${piecesQty} pcs)`,
        });

        // Stage-advance notifications for Operators + Admins
        const opUsers = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(eq(users.active, true), inArray(users.role, ['admin', 'operator']))
          );
        if (opUsers.length > 0) {
          await tx.insert(notifications).values(
            opUsers.map((u) => ({
              userId: u.id,
              type: 'stage_advanced',
              title: `Batch Dispatched: ${batchId}`,
              message: `${batchId} (${params.quantity} ${effectiveUnit} of ${material.name} → ${trimmedPartName}, ${piecesQty} pcs) received and sent directly to ${stage2.name}.`,
              entityType: 'batch',
              entityId: batchId,
              emailSent: false,
              emailRecipientsCount: 0,
              isRead: false,
            }))
          );
        }
      }

      await tx.insert(auditLog).values({
        userId: params.userId,
        action: 'RECEIVE_STOCK',
        entity: 'stock_movement',
        entityId: String(receiptMovement.id),
        details: JSON.stringify({
          batchId,
          materialCode: material.code,
          quantity: params.quantity,
          unit: effectiveUnit,
          isOpening,
          sentToNextStage: params.sendToLaserCutting,
          stage: targetStage.name,
          ...(params.sendToLaserCutting
            ? { partName: trimmedPartName, piecesQuantity: piecesQty }
            : {}),
        }),
        timestamp: now,
      });

      const reorderOutcome = await evaluateReorderAlert(tx, material.id, params.userId);

      await finalizeIdempotencyKey(tx, idempotencyRecordId, {
        batchId: createdBatch.id,
        currentStock: reorderOutcome.currentStock,
      });

      return {
        batch: createdBatch,
        material,
        unit: effectiveUnit,
        currentStage: targetStage,
        isOpening,
        currentStock: reorderOutcome.currentStock,
        reorderAlertTriggered: reorderOutcome.alertTriggered,
        emailQueuedForDispatch: reorderOutcome.emailQueuedForDispatch,
      };
    });

    // Send SMTP email outside DB transaction if alert triggered
    if (result.emailQueuedForDispatch) {
      const emailResult = await sendAlertEmail(
        result.emailQueuedForDispatch.recipients,
        result.emailQueuedForDispatch.subject,
        result.emailQueuedForDispatch.body
      );
      if (emailResult.sent) {
        await db
          .update(notifications)
          .set({ emailSent: true })
          .where(
            and(
              eq(notifications.entityType, 'material'),
              eq(notifications.entityId, String(result.material.id)),
              eq(notifications.type, 'reorder_alert')
            )
          );
      }
    }

    return result;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database transaction failed in receiveStock:', error);
    throw new Error('Failed to record stock receipt.', { cause: error });
  }
}

export async function adjustStock(params: {
  materialId: number;
  quantity: number;
  reason: string;
  movementDate: Date;
  note?: string;
  userId: number;
  idempotencyKey?: string;
}) {
  if (!Number.isFinite(params.quantity) || params.quantity === 0) {
    throw new DomainError('Adjustment quantity must be a non-zero number.');
  }
  if (!params.reason.trim()) {
    throw new DomainError('Adjustment reason is required.');
  }

  try {
    const result = await db.transaction(async (tx) => {
      const idempotencyRecordId = await claimIdempotencyKey(
        tx,
        'stock_adjust',
        params.userId,
        params.idempotencyKey,
        hashIdempotencyPayload({
          materialId: params.materialId,
          quantity: params.quantity,
          reason: params.reason.trim(),
          movementDate: params.movementDate.toISOString(),
          note: params.note?.trim() || null,
        })
      );

      const matRows = await tx
        .select()
        .from(materials)
        .where(eq(materials.id, params.materialId))
        .for('update')
        .limit(1);
      const material = matRows[0];
      if (!material || !material.active) {
        throw new DomainError('Selected material is inactive or does not exist.', 404);
      }

      const trimmedReason = params.reason.trim();
      const trimmedNote = params.note?.trim() || null;

      if (!params.idempotencyKey?.trim()) {
        // Fallback protection against rapid accidental double-POSTs without Idempotency-Key
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`adjust_dup:${params.userId}:${material.id}`}))`
        );
        const recentCutoff = new Date(Date.now() - 3000);
        const recentDuplicates = await tx
          .select({
            id: stockMovements.id,
            batchId: stockMovements.batchId,
          })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.materialId, material.id),
              eq(stockMovements.type, 'adjustment'),
              eq(stockMovements.userId, params.userId),
              eq(stockMovements.quantity, params.quantity),
              sql`${stockMovements.reason} IS NOT DISTINCT FROM ${trimmedReason}`,
              eq(stockMovements.movementDate, params.movementDate),
              sql`${stockMovements.createdAt} >= ${recentCutoff}`,
              sql`${stockMovements.note} IS NOT DISTINCT FROM ${trimmedNote}`
            )
          )
          .limit(1);

        if (recentDuplicates.length > 0) {
          const dupRef = recentDuplicates[0].batchId
            ? `${recentDuplicates[0].batchId}`
            : `#${recentDuplicates[0].id}`;
          throw new DomainError(
            `Duplicate stock adjustment prevented. An identical adjustment (${dupRef}) was just recorded.`,
            409
          );
        }
      }

      const activeStages = await tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id));
      const stage1 = activeStages[0] ?? null;

      const ledger = await getMaterialStockSummary(tx, material.id);
      const previousStock = Number(ledger.currentStock.toFixed(4));
      const projected = Number((previousStock + params.quantity).toFixed(4));
      if (projected < 0) {
        throw new DomainError(
          `Adjustment would result in negative stock (${projected} ${material.unit}). Current stock is ${previousStock} ${material.unit}.`
        );
      }

      const now = new Date();
      const fifoLotsTrimmed: {
        batchId: string;
        batchNumber: string;
        deductedQty: number;
        remainingQty: number;
      }[] = [];

      // Product-level adjustments NEVER create adjustment batches.
      // Negative adjustments consume the unallocated positive adjustment buffer first (L - R),
      // then trim open Stage 01 receipt lots FIFO so open receipt total R never exceeds L.
      if (params.quantity < 0 && stage1) {
        const openLots = await getOpenStage1ReceiptLots(tx, material.id, stage1.id);
        const openReceiptTotal = Number(
          openLots.reduce((sum, lot) => sum + lot.quantity, 0).toFixed(4)
        );
        let fifoTrimNeeded = Number(
          Math.max(0, openReceiptTotal - projected).toFixed(4)
        );

        for (const sb of openLots) {
          if (fifoTrimNeeded <= 1e-6) break;
          const take = Number(Math.min(sb.quantity, fifoTrimNeeded).toFixed(4));
          if (take <= 0) continue;

          const newBatchQty = Number(Math.max(0, sb.quantity - take).toFixed(4));
          await tx
            .update(batches)
            .set({ quantity: newBatchQty })
            .where(eq(batches.id, sb.id));

          await tx.insert(batchStageHistory).values({
            batchId: sb.id,
            batchNumber: sb.batchNumber?.trim() || sb.id,
            stageId: stage1.id,
            qtyIn: null,
            qtyRejected: 0,
            qtyOut: null,
            rejectionReason: null,
            movedAt: now,
            movedBy: params.userId,
            note: `Stock Adjustment (−${take} ${material.unit}): ${trimmedReason} · Open receipt balance ${sb.quantity} → ${newBatchQty} ${material.unit}`,
          });

          fifoLotsTrimmed.push({
            batchId: sb.id,
            batchNumber: sb.batchNumber?.trim() || sb.id,
            deductedQty: take,
            remainingQty: newBatchQty,
          });
          fifoTrimNeeded = Number(Math.max(0, fifoTrimNeeded - take).toFixed(4));
        }
      }

      const [movement] = await tx
        .insert(stockMovements)
        .values({
          materialId: material.id,
          type: 'adjustment',
          quantity: params.quantity,
          unit: material.unit,
          batchId: null,
          isOpening: false,
          reason: trimmedReason,
          movementDate: params.movementDate,
          createdAt: now,
          userId: params.userId,
          note: trimmedNote,
        })
        .returning();

      await tx.insert(auditLog).values({
        userId: params.userId,
        action: 'ADJUST_STOCK',
        entity: 'stock_movement',
        entityId: String(movement.id),
        details: JSON.stringify({
          materialId: material.id,
          materialCode: material.code,
          materialName: material.name,
          productLevel: true,
          batchId: null,
          previousStock,
          adjustment: params.quantity,
          newStock: projected,
          unit: material.unit,
          reason: trimmedReason,
          note: trimmedNote,
          movementDate: params.movementDate.toISOString(),
          ...(fifoLotsTrimmed.length > 0 ? { fifoLotsTrimmed } : {}),
        }),
        timestamp: now,
      });

      const reorderOutcome = await evaluateReorderAlert(tx, material.id, params.userId);

      await finalizeIdempotencyKey(tx, idempotencyRecordId, {
        movementId: movement.id,
        batchId: null,
        currentStock: reorderOutcome.currentStock,
      });

      return {
        movement,
        batchId: null,
        material,
        previousStock,
        currentStock: reorderOutcome.currentStock,
        reorderAlertTriggered: reorderOutcome.alertTriggered,
        emailQueuedForDispatch: reorderOutcome.emailQueuedForDispatch,
      };
    });

    if (result.emailQueuedForDispatch) {
      const emailResult = await sendAlertEmail(
        result.emailQueuedForDispatch.recipients,
        result.emailQueuedForDispatch.subject,
        result.emailQueuedForDispatch.body
      );
      if (emailResult.sent) {
        await db
          .update(notifications)
          .set({ emailSent: true })
          .where(
            and(
              eq(notifications.entityType, 'material'),
              eq(notifications.entityId, String(result.material.id)),
              eq(notifications.type, 'reorder_alert')
            )
          );
      }
    }

    return result;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database transaction failed in adjustStock:', error);
    throw new Error('Failed to record stock adjustment.', { cause: error });
  }
}

export async function issueMaterialToProduction(params: {
  materialId: number;
  quantityIssued: number;
  unit?: string;
  partName: string;
  batchNumber?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  movementDate?: Date;
  note?: string;
  userId: number;
  idempotencyKey?: string;
}) {
  if (!Number.isFinite(params.quantityIssued) || params.quantityIssued <= 0) {
    throw new DomainError('Quantity to issue must be greater than zero.');
  }

  let requestedUnit: string | undefined;
  if (params.unit !== undefined && params.unit !== null && String(params.unit).trim() !== '') {
    const normalized = normalizeReceiveUnit(params.unit);
    if (!normalized) {
      throw new DomainError(
        'Invalid unit selected. Allowed units: kg, sheets, rods, pcs, liters, meters, qty.'
      );
    }
    requestedUnit = normalized;
  }

  const trimmedPartName = params.partName?.trim() || '';
  if (!trimmedPartName) {
    throw new DomainError('Part Name is required when issuing material to Laser Cutting.');
  }

  const requestedBatchNumber = params.batchNumber?.trim() || '';
  if (requestedBatchNumber.length > 100) {
    throw new DomainError('Batch number must be 100 characters or fewer.');
  }

  const customNote = params.note?.trim() || null;
  const effectiveMovementDate = params.movementDate ?? new Date();

  try {
    const result = await db.transaction(async (tx) => {
      const idempotencyRecordId = await claimIdempotencyKey(
        tx,
        'stock_issue',
        params.userId,
        params.idempotencyKey,
        hashIdempotencyPayload({
          materialId: params.materialId,
          quantityIssued: params.quantityIssued,
          unit: requestedUnit ?? null,
          partName: trimmedPartName,
          batchNumber: requestedBatchNumber || null,
          supplierName: params.supplierName?.trim() || null,
          invoiceNumber: params.invoiceNumber?.trim() || null,
          invoiceDate: params.invoiceDate?.trim() || null,
          movementDate: effectiveMovementDate.toISOString(),
          note: customNote,
        })
      );

      // Lock target material row so ledger checks, FIFO allocation, issue insert & reorder check serialize
      const matRows = await tx
        .select()
        .from(materials)
        .where(eq(materials.id, params.materialId))
        .for('update')
        .limit(1);
      const material = matRows[0];
      if (!material || !material.active) {
        throw new DomainError('Selected material is inactive or does not exist.', 404);
      }

      const unitResolution = resolveCanonicalUnit(
        requestedUnit,
        material.unit,
        `${material.code} (${material.name})`
      );
      if (!unitResolution.ok) {
        throw new DomainError(unitResolution.error, 400);
      }
      const effectiveUnit = unitResolution.unit;

      const activeStages = await tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id));

      if (activeStages.length < 2) {
        throw new DomainError(
          'Cannot issue material to production because fewer than two active stages exist.'
        );
      }

      const stage1 = activeStages[0];
      const stage2 = activeStages[1];

      if (requestedBatchNumber) {
        await assertBatchNumberUnique(tx, requestedBatchNumber);
      } else if (!params.idempotencyKey?.trim()) {
        // Fallback guard against rapid double-POSTs without Idempotency-Key
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`issue_dup:${params.userId}:${material.id}`}))`
        );
        const recentCutoff = new Date(Date.now() - 3000);
        const recentDuplicates = await tx
          .select({ id: batches.id })
          .from(stockMovements)
          .innerJoin(batches, eq(stockMovements.batchId, batches.id))
          .where(
            and(
              eq(stockMovements.materialId, material.id),
              eq(stockMovements.type, 'issue'),
              eq(stockMovements.userId, params.userId),
              eq(stockMovements.quantity, Number(params.quantityIssued.toFixed(4))),
              sql`${batches.partName} IS NOT DISTINCT FROM ${trimmedPartName}`,
              sql`${stockMovements.createdAt} >= ${recentCutoff}`
            )
          )
          .limit(1);
        if (recentDuplicates.length > 0) {
          throw new DomainError(
            `Duplicate production issue prevented. An identical issue (${recentDuplicates[0].id}) was just recorded.`,
            409
          );
        }
      }

      const ledger = await getMaterialStockSummary(tx, material.id);
      const availableStock = Number(ledger.currentStock.toFixed(4));
      const requestedIssueQty = Number(params.quantityIssued.toFixed(4));

      if (requestedIssueQty > availableStock + 1e-6) {
        throw new DomainError(
          `Insufficient available stock for ${material.code}. Requested ${requestedIssueQty} ${effectiveUnit}, but only ${availableStock} ${effectiveUnit} is available.`
        );
      }

      const actualIssued = Math.min(requestedIssueQty, availableStock);
      const now = new Date();
      const newBatchId = await generateNextBatchId(tx, now);
      const effectiveBatchNumber = requestedBatchNumber || newBatchId;

      // Step 1: Consume open Stage 01 receipt lots oldest-first (FIFO) without creating extra ledger rows
      const openLots = await getOpenStage1ReceiptLots(tx, material.id, stage1.id);
      const fifoAllocations: {
        batchId: string;
        batchNumber: string;
        allocatedQty: number;
        remainingAfter: number;
        supplierName: string | null;
        invoiceNumber: string | null;
        invoiceDate: string | null;
      }[] = [];

      let remainingToAllocate = actualIssued;
      for (const lot of openLots) {
        if (remainingToAllocate <= 1e-6) break;
        const take = Number(Math.min(lot.quantity, remainingToAllocate).toFixed(4));
        if (take <= 0) continue;

        const newLotQty = Number(Math.max(0, lot.quantity - take).toFixed(4));
        await tx
          .update(batches)
          .set({ quantity: newLotQty })
          .where(eq(batches.id, lot.id));

        const lotLabel = lot.batchNumber?.trim() || lot.id;
        await tx.insert(batchStageHistory).values({
          batchId: lot.id,
          batchNumber: lotLabel,
          stageId: stage1.id,
          qtyIn: null,
          qtyRejected: 0,
          qtyOut: null,
          rejectionReason: null,
          movedAt: now,
          movedBy: params.userId,
          note: `Allocated ${take} ${effectiveUnit} FIFO to ${stage2.name} (${effectiveBatchNumber}) · Open receipt balance ${lot.quantity} → ${newLotQty} ${effectiveUnit}`,
        });

        fifoAllocations.push({
          batchId: lot.id,
          batchNumber: lotLabel,
          allocatedQty: take,
          remainingAfter: newLotQty,
          supplierName: lot.supplierName ?? null,
          invoiceNumber: lot.invoiceNumber ?? null,
          invoiceDate: lot.invoiceDate ?? null,
        });

        remainingToAllocate = Number(
          Math.max(0, remainingToAllocate - take).toFixed(4)
        );
      }

      // Step 2: Any remainder beyond open receipt lots draws from the product-level adjustment pool
      const adjustmentPoolUsed =
        remainingToAllocate > 1e-6 ? Number(remainingToAllocate.toFixed(4)) : 0;

      let adjustmentSources: {
        movementId: number;
        quantity: number;
        reason: string;
        movementDate: string;
      }[] = [];

      if (adjustmentPoolUsed > 0) {
        const recentPositiveAdjustments = await tx
          .select({
            id: stockMovements.id,
            quantity: stockMovements.quantity,
            reason: stockMovements.reason,
            movementDate: stockMovements.movementDate,
          })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.materialId, material.id),
              eq(stockMovements.type, 'adjustment'),
              gt(stockMovements.quantity, 0)
            )
          )
          .orderBy(desc(stockMovements.movementDate), desc(stockMovements.id))
          .limit(5);

        adjustmentSources = recentPositiveAdjustments.map((adj) => ({
          movementId: adj.id,
          quantity: Number(adj.quantity.toFixed(4)),
          reason: adj.reason || 'Stock Adjustment',
          movementDate: new Date(adj.movementDate).toISOString().slice(0, 10),
        }));
      }

      // Carry forward supplier / invoice provenance from FIFO lots unless explicitly provided
      const lotSuppliers = Array.from(
        new Set(
          fifoAllocations
            .map((a) => a.supplierName?.trim())
            .filter((v): v is string => Boolean(v))
        )
      );
      const lotInvoices = Array.from(
        new Set(
          fifoAllocations
            .map((a) => a.invoiceNumber?.trim())
            .filter((v): v is string => Boolean(v))
        )
      );
      const lotInvoiceDates = Array.from(
        new Set(
          fifoAllocations
            .map((a) => a.invoiceDate?.trim())
            .filter((v): v is string => Boolean(v))
        )
      );

      const effectiveSupplierName =
        params.supplierName?.trim() ||
        (lotSuppliers.length > 0 ? lotSuppliers.join(', ') : null);
      const effectiveInvoiceNumber =
        params.invoiceNumber?.trim() ||
        (lotInvoices.length > 0 ? lotInvoices.join(', ') : null);
      const effectiveInvoiceDate =
        params.invoiceDate?.trim() ||
        (lotInvoiceDates.length === 1 ? lotInvoiceDates[0] : null);

      const sourceParts: string[] = fifoAllocations.map(
        (a) => `${a.allocatedQty} ${effectiveUnit} from ${a.batchNumber}`
      );
      if (adjustmentPoolUsed > 0) {
        const adjRefs =
          adjustmentSources.length > 0
            ? ` (${adjustmentSources
                .slice(0, 2)
                .map((s) => `Adj #${s.movementId}: ${s.reason}`)
                .join('; ')})`
            : '';
        sourceParts.push(
          `${adjustmentPoolUsed} ${effectiveUnit} from Product Adjustment Pool${adjRefs}`
        );
      }
      const sourceSummary =
        sourceParts.length > 0
          ? sourceParts.join(' + ')
          : `${actualIssued} ${effectiveUnit} from Product Stock`;

      const stage2BatchNote = customNote
        ? `${customNote} · Sources: ${sourceSummary}`
        : `Issued from product stock (${sourceSummary})`;

      const [createdBatch] = await tx
        .insert(batches)
        .values({
          id: newBatchId,
          batchNumber: effectiveBatchNumber,
          materialId: material.id,
          currentStageId: stage2.id,
          quantity: actualIssued,
          unit: effectiveUnit,
          partName: trimmedPartName,
          piecesQuantity: null,
          supplierName: effectiveSupplierName,
          invoiceNumber: effectiveInvoiceNumber,
          invoiceDate: effectiveInvoiceDate,
          note: stage2BatchNote,
          createdAt: now,
          createdBy: params.userId,
        })
        .returning();

      await tx.insert(batchStageHistory).values({
        batchId: newBatchId,
        batchNumber: effectiveBatchNumber,
        stageId: stage1.id,
        qtyIn: null,
        qtyRejected: 0,
        qtyOut: null,
        rejectionReason: null,
        movedAt: now,
        movedBy: params.userId,
        supplierName: effectiveSupplierName,
        invoiceNumber: effectiveInvoiceNumber,
        invoiceDate: effectiveInvoiceDate,
        note: `Pooled raw material source allocation: ${sourceSummary}`,
      });

      await tx.insert(batchStageHistory).values({
        batchId: newBatchId,
        batchNumber: effectiveBatchNumber,
        stageId: stage2.id,
        qtyIn: actualIssued,
        qtyRejected: 0,
        qtyOut: null,
        rejectionReason: null,
        movedAt: now,
        movedBy: params.userId,
        supplierName: effectiveSupplierName,
        invoiceNumber: effectiveInvoiceNumber,
        invoiceDate: effectiveInvoiceDate,
        note: `Issued ${actualIssued} ${effectiveUnit} to ${stage2.name} · Part: ${trimmedPartName} · Sources: ${sourceSummary}${
          customNote ? ` · ${customNote}` : ''
        }`,
      });

      // Insert ONE ledger issue row for actualIssued
      const [issueMovement] = await tx
        .insert(stockMovements)
        .values({
          materialId: material.id,
          type: 'issue',
          quantity: actualIssued,
          unit: effectiveUnit,
          batchId: newBatchId,
          isOpening: false,
          reason: `Issued to ${stage2.name}`,
          movementDate: effectiveMovementDate,
          createdAt: now,
          userId: params.userId,
          note: `Issued ${actualIssued} ${effectiveUnit} (${trimmedPartName}) · Sources: ${sourceSummary}`,
        })
        .returning();

      const reorderOutcome = await evaluateReorderAlert(
        tx,
        material.id,
        params.userId
      );

      await tx.insert(auditLog).values({
        userId: params.userId,
        action: 'ISSUE_TO_PRODUCTION',
        entity: 'batch',
        entityId: newBatchId,
        details: JSON.stringify({
          movementId: issueMovement.id,
          materialId: material.id,
          materialCode: material.code,
          materialName: material.name,
          batchId: newBatchId,
          batchNumber: effectiveBatchNumber,
          toStage: stage2.name,
          partName: trimmedPartName,
          previousStock: availableStock,
          quantityIssued: actualIssued,
          newStock: reorderOutcome.currentStock,
          unit: effectiveUnit,
          fifoAllocations,
          adjustmentPoolUsed,
          adjustmentSources,
          supplierName: effectiveSupplierName,
          invoiceNumber: effectiveInvoiceNumber,
          invoiceDate: effectiveInvoiceDate,
        }),
        timestamp: now,
      });

      const targetUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(eq(users.active, true), inArray(users.role, ['admin', 'operator']))
        );

      if (targetUsers.length > 0) {
        await tx.insert(notifications).values(
          targetUsers.map((u) => ({
            userId: u.id,
            type: 'stage_advanced',
            title: `Issued to ${stage2.name}: ${effectiveBatchNumber}`,
            message: `${actualIssued} ${effectiveUnit} of ${material.name} (${material.code}) issued to ${stage2.name} for ${trimmedPartName}. Remaining stock: ${reorderOutcome.currentStock} ${effectiveUnit}.`,
            entityType: 'batch',
            entityId: newBatchId,
            emailSent: false,
            emailRecipientsCount: 0,
            isRead: false,
          }))
        );
      }

      await finalizeIdempotencyKey(tx, idempotencyRecordId, {
        batchId: newBatchId,
        batchNumber: effectiveBatchNumber,
        quantityIssued: actualIssued,
        currentStock: reorderOutcome.currentStock,
      });

      return {
        batch: createdBatch,
        material,
        toStage: stage2,
        previousStock: availableStock,
        quantityIssued: actualIssued,
        currentStock: reorderOutcome.currentStock,
        unit: effectiveUnit,
        fifoAllocations,
        adjustmentPoolUsed,
        adjustmentSources,
        sourceSummary,
        reorderAlertTriggered: reorderOutcome.alertTriggered,
        emailQueuedForDispatch: reorderOutcome.emailQueuedForDispatch,
      };
    });

    if (result.emailQueuedForDispatch) {
      const emailResult = await sendAlertEmail(
        result.emailQueuedForDispatch.recipients,
        result.emailQueuedForDispatch.subject,
        result.emailQueuedForDispatch.body
      );
      if (emailResult.sent) {
        await db
          .update(notifications)
          .set({ emailSent: true })
          .where(
            and(
              eq(notifications.entityType, 'material'),
              eq(notifications.entityId, String(result.material.id)),
              eq(notifications.type, 'reorder_alert')
            )
          );
      }
    }

    return result;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database transaction failed in issueMaterialToProduction:', error);
    throw new Error('Failed to issue material to production.', { cause: error });
  }
}

export async function advanceBatch(params: {
  batchId: string;
  batchNumber?: string;
  partName?: string;
  quantityIssued?: number;
  piecesQuantity?: number;
  quantityProcessed?: number;
  quantityRejected?: number;
  rejectionReason?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  bendingInchargeName?: string;
  machiningInchargeName?: string;
  note?: string;
  userId: number;
  expectedStageId?: number;
  idempotencyKey?: string;
}) {
  try {
    const result = await db.transaction(async (tx) => {
      const idempotencyRecordId = await claimIdempotencyKey(
        tx,
        'batch_advance',
        params.userId,
        params.idempotencyKey,
        hashIdempotencyPayload({
          batchId: params.batchId,
          expectedStageId: params.expectedStageId ?? null,
          batchNumber: params.batchNumber?.trim() || null,
          partName: params.partName?.trim() || null,
          quantityIssued: params.quantityIssued ?? null,
          piecesQuantity: params.piecesQuantity ?? null,
          quantityProcessed: params.quantityProcessed ?? null,
          quantityRejected: params.quantityRejected ?? null,
          rejectionReason: params.rejectionReason?.trim() || null,
          supplierName: params.supplierName?.trim() || null,
          invoiceNumber: params.invoiceNumber?.trim() || null,
          invoiceDate: params.invoiceDate?.trim() || null,
          bendingInchargeName: params.bendingInchargeName?.trim() || null,
          machiningInchargeName: params.machiningInchargeName?.trim() || null,
          note: params.note?.trim() || null,
        })
      );

      // Row-level lock on the batch prevents concurrent double-advances / overselling
      const batchRows = await tx
        .select()
        .from(batches)
        .where(eq(batches.id, params.batchId))
        .for('update')
        .limit(1);
      const batch = batchRows[0];
      if (!batch) {
        throw new DomainError('Batch not found.', 404);
      }

      if (
        params.expectedStageId !== undefined &&
        batch.currentStageId !== params.expectedStageId
      ) {
        throw new DomainError(
          'Batch stage has already changed (likely updated by another user). Please refresh and try again.',
          409
        );
      }

      // Lock material row so ledger checks + stock issue + reorder alert evaluation are atomic
      const matRows = await tx
        .select()
        .from(materials)
        .where(eq(materials.id, batch.materialId))
        .for('update')
        .limit(1);
      const material = matRows[0];

      const currentStageRows = await tx
        .select()
        .from(stages)
        .where(eq(stages.id, batch.currentStageId))
        .limit(1);
      const currentStage = currentStageRows[0];
      if (!currentStage) {
        throw new DomainError('Batch current stage not found.', 404);
      }

      const activeStages = await tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id));

      const nextStageRows = await tx
        .select()
        .from(stages)
        .where(and(eq(stages.active, true), gt(stages.sequence, currentStage.sequence)))
        .orderBy(asc(stages.sequence), asc(stages.id))
        .limit(1);
      const nextStage = nextStageRows[0];
      if (!nextStage) {
        throw new DomainError(
          `Batch is already at the final active stage (${currentStage.name}).`
        );
      }

      const firstActiveStage = activeStages[0];
      const isTransitionFromRawToCutting = Boolean(
        firstActiveStage && currentStage.id === firstActiveStage.id
      );

      const now = new Date();
      const customNote = params.note?.trim();
      const batchUnit = batch.unit || material?.unit || '';
      const previousBatchNumber = batch.batchNumber?.trim() || batch.id;
      const requestedBatchNumber = params.batchNumber?.trim();
      if (requestedBatchNumber && requestedBatchNumber.length > 100) {
        throw new DomainError('Batch number must be 100 characters or fewer.');
      }
      const nextBatchNumber = requestedBatchNumber || previousBatchNumber;
      if (
        requestedBatchNumber &&
        nextBatchNumber.toLowerCase() !== previousBatchNumber.toLowerCase()
      ) {
        await assertBatchNumberUnique(tx, nextBatchNumber, batch.id);
      }

      if (isTransitionFromRawToCutting) {
        const legacyAdjCheck = await tx
          .select({ id: batches.id })
          .from(batches)
          .where(
            and(
              eq(batches.id, batch.id),
              isLegacyAdjustmentOnlyBatchSql(batches.id, batches.note)
            )
          )
          .limit(1);
        if (legacyAdjCheck.length > 0) {
          throw new DomainError(
            'Legacy Stage 01 adjustment entries are now pooled at the product level. Please use "Issue to Laser Cutting" on the Batches page to issue available stock.',
            409
          );
        }

        const trimmedPartName = params.partName?.trim() || '';
        if (!trimmedPartName) {
          throw new DomainError(
            `Part Name is required when advancing from ${currentStage.name} to ${nextStage.name}.`
          );
        }

        const rawIssued =
          params.quantityIssued !== undefined && params.quantityIssued !== null
            ? Number(params.quantityIssued)
            : batch.quantity;

        if (!Number.isFinite(rawIssued) || rawIssued <= 0) {
          throw new DomainError(
            `Quantity Issued must be a positive number when advancing from ${currentStage.name} to ${nextStage.name}.`
          );
        }
        if (batch.quantity <= 0 || rawIssued > batch.quantity + 1e-6) {
          throw new DomainError(
            `Quantity Issued (${rawIssued}${batchUnit ? ` ${batchUnit}` : ''}) cannot exceed available batch quantity (${batch.quantity}${batchUnit ? ` ${batchUnit}` : ''}).`
          );
        }

        const issuedQty = Math.min(Number(rawIssued.toFixed(4)), batch.quantity);
        const ledger = await getMaterialStockSummary(tx, batch.materialId);
        const projectedLedger = Number((ledger.currentStock - issuedQty).toFixed(4));
        if (projectedLedger < 0) {
          throw new DomainError(
            `Insufficient raw material stock. Only ${Number(ledger.currentStock.toFixed(4))}${
              batchUnit ? ` ${batchUnit}` : ''
            } available in ledger.`
          );
        }

        const remainingDiff = Number((batch.quantity - issuedQty).toFixed(4));
        const remainingQty = remainingDiff > 1e-6 ? remainingDiff : 0;
        const trimmedSupplierName = params.supplierName?.trim() || null;
        const trimmedInvoiceNumber = params.invoiceNumber?.trim() || null;
        const trimmedInvoiceDate = params.invoiceDate?.trim() || null;

        const [updatedBatch] = await tx
          .update(batches)
          .set({
            currentStageId: nextStage.id,
            batchNumber: nextBatchNumber,
            quantity: issuedQty,
            partName: trimmedPartName,
            piecesQuantity: null,
            supplierName: trimmedSupplierName,
            invoiceNumber: trimmedInvoiceNumber,
            invoiceDate: trimmedInvoiceDate,
          })
          .where(eq(batches.id, batch.id))
          .returning();

        let remainingBatch: typeof updatedBatch | null = null;
        if (remainingQty > 0) {
          const splitBatchId = await generateNextBatchId(tx, now);
          const originalCustomNumber = batch.batchNumber?.trim();
          const splitBatchNumber =
            originalCustomNumber &&
            originalCustomNumber.toLowerCase() !== nextBatchNumber.toLowerCase()
              ? originalCustomNumber
              : await generateUniqueChildBatchNumber(
                  tx,
                  originalCustomNumber || batch.id,
                  splitBatchId
                );
          const splitNote = `Remaining balance split from ${batch.id}${
            batch.note ? ` (${batch.note})` : ''
          }`;

          const [insertedSplit] = await tx
            .insert(batches)
            .values({
              id: splitBatchId,
              batchNumber: splitBatchNumber,
              materialId: batch.materialId,
              currentStageId: currentStage.id,
              quantity: remainingQty,
              unit: batchUnit || null,
              partName: null,
              piecesQuantity: null,
              note: splitNote,
              createdAt: now,
              createdBy: params.userId,
            })
            .returning();
          remainingBatch = insertedSplit;

          await tx.insert(batchStageHistory).values({
            batchId: splitBatchId,
            batchNumber: splitBatchNumber,
            stageId: currentStage.id,
            qtyIn: null,
            qtyRejected: 0,
            qtyOut: null,
            rejectionReason: null,
            movedAt: now,
            movedBy: params.userId,
            note: `Remaining ${remainingQty}${
              batchUnit ? ` ${batchUnit}` : ''
            } retained in ${currentStage.name} after issuing ${issuedQty}${
              batchUnit ? ` ${batchUnit}` : ''
            } from ${batch.id}`,
          });
        }

        const unitLabel = batchUnit ? ` ${batchUnit}` : '';
        const splitSummary = remainingBatch
          ? ` · Remaining ${remainingQty}${unitLabel} retained in ${currentStage.name} (${remainingBatch.id})`
          : '';
        const historyNote = customNote
          ? `${customNote} · Part: ${trimmedPartName} · Issued: ${issuedQty}${unitLabel}${splitSummary}`
          : `Part assigned: ${trimmedPartName} · Issued: ${issuedQty}${unitLabel} to ${nextStage.name}${splitSummary}`;

        await tx.insert(batchStageHistory).values({
          batchId: batch.id,
          batchNumber: nextBatchNumber,
          stageId: nextStage.id,
          qtyIn: issuedQty,
          qtyRejected: 0,
          qtyOut: null,
          rejectionReason: null,
          movedAt: now,
          movedBy: params.userId,
          supplierName: trimmedSupplierName,
          invoiceNumber: trimmedInvoiceNumber,
          invoiceDate: trimmedInvoiceDate,
          note: historyNote,
        });

        // Deduct only the issued quantity from raw material stock ledger
        let reorderOutcome: Awaited<ReturnType<typeof evaluateReorderAlert>> | null = null;
        const existingIssue = await tx
          .select({ id: stockMovements.id })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.batchId, batch.id),
              eq(stockMovements.type, 'issue')
            )
          )
          .limit(1);

        if (existingIssue.length === 0) {
          await tx.insert(stockMovements).values({
            materialId: batch.materialId,
            type: 'issue',
            quantity: issuedQty,
            unit: batchUnit || null,
            batchId: batch.id,
            isOpening: false,
            reason: `Issued to ${nextStage.name}`,
            movementDate: now,
            createdAt: now,
            userId: params.userId,
            note: `Issued ${issuedQty}${unitLabel} from ${currentStage.name} to ${nextStage.name} (${trimmedPartName})${
              remainingBatch
                ? `; remaining ${remainingQty}${unitLabel} kept as ${remainingBatch.id}`
                : ''
            }`,
          });

          reorderOutcome = await evaluateReorderAlert(tx, batch.materialId, params.userId);
        }

        await tx.insert(auditLog).values({
          userId: params.userId,
          action: 'ADVANCE_BATCH',
          entity: 'batch',
          entityId: batch.id,
          details: JSON.stringify({
            fromStage: currentStage.name,
            toStage: nextStage.name,
            previousBatchNumber,
            batchNumber: nextBatchNumber,
            materialCode: material?.code,
            availableQuantity: batch.quantity,
            quantityIssued: issuedQty,
            unit: batchUnit,
            remainingQuantity: remainingQty,
            remainingBatchId: remainingBatch?.id ?? null,
            partName: trimmedPartName,
            supplierName: trimmedSupplierName,
            invoiceNumber: trimmedInvoiceNumber,
            invoiceDate: trimmedInvoiceDate,
          }),
          timestamp: now,
        });

        const targetUsers = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(eq(users.active, true), inArray(users.role, ['admin', 'operator']))
          );

        if (targetUsers.length > 0) {
          await tx.insert(notifications).values(
            targetUsers.map((u) => ({
              userId: u.id,
              type: 'stage_advanced',
              title: `Issued to ${nextStage.name}: ${batch.id}`,
              message: `${issuedQty}${unitLabel} of ${material?.name ?? ''} issued from ${batch.id} to ${nextStage.name} (Part: ${trimmedPartName})${
                remainingBatch
                  ? `. Remaining ${remainingQty}${unitLabel} stayed in ${currentStage.name} as ${remainingBatch.id}`
                  : ''
              }.`,
              entityType: 'batch',
              entityId: batch.id,
              emailSent: false,
              emailRecipientsCount: 0,
              isRead: false,
            }))
          );
        }

        await finalizeIdempotencyKey(tx, idempotencyRecordId, {
          batchId: updatedBatch.id,
          fromStage: currentStage.name,
          toStage: nextStage.name,
          issuedQuantity: issuedQty,
        });

        return {
          batch: updatedBatch,
          remainingBatch,
          fromStage: currentStage,
          toStage: nextStage,
          material,
          issuedQuantity: issuedQty,
          remainingQuantity: remainingQty,
          quantityProcessed: null,
          quantityRejected: 0,
          goodQuantity: null,
          emailQueuedForDispatch: reorderOutcome?.emailQueuedForDispatch,
          reorderAlertTriggered: reorderOutcome?.alertTriggered ?? false,
        };
      }

      // Stage 02+ transitions (piece yield & rejection tracking)
      const assignedPartName = batch.partName ?? null;

      const rawProcessed =
        params.quantityProcessed !== undefined && params.quantityProcessed !== null
          ? Number(params.quantityProcessed)
          : params.piecesQuantity !== undefined && params.piecesQuantity !== null
          ? Number(params.piecesQuantity)
          : batch.piecesQuantity ?? NaN;

      const rawRejected =
        params.quantityRejected !== undefined && params.quantityRejected !== null
          ? Number(params.quantityRejected)
          : 0;

      if (!Number.isInteger(rawProcessed) || rawProcessed <= 0) {
        throw new DomainError(
          `Quantity Processed must be a positive whole number when advancing from ${currentStage.name} to ${nextStage.name}.`
        );
      }
      if (!Number.isInteger(rawRejected) || rawRejected < 0) {
        throw new DomainError(
          'Quantity Rejected must be a non-negative whole number.'
        );
      }
      if (batch.piecesQuantity !== null && rawProcessed > batch.piecesQuantity) {
        const avail = Math.max(0, batch.piecesQuantity);
        throw new DomainError(
          `Insufficient available quantity. Only ${avail} ${
            avail === 1 ? 'piece is' : 'pieces are'
          } available.`
        );
      }
      if (rawRejected > rawProcessed) {
        throw new DomainError(
          `Quantity Rejected (${rawRejected}) cannot exceed Quantity Processed (${rawProcessed}).`
        );
      }

      const goodQty = rawProcessed - rawRejected;
      if (
        params.piecesQuantity !== undefined &&
        params.piecesQuantity !== null &&
        params.quantityProcessed !== undefined &&
        params.quantityProcessed !== null &&
        Number(params.piecesQuantity) > goodQty
      ) {
        throw new DomainError(
          `Insufficient available quantity. Only ${goodQty} ${
            goodQty === 1 ? 'piece is' : 'pieces are'
          } available.`
        );
      }
      const trimmedReason = params.rejectionReason?.trim() || null;
      const isBendingTransition = currentStage.sequence === 2;
      const isMachiningTransition = currentStage.sequence === 3;
      const trimmedBendingIncharge = params.bendingInchargeName?.trim() || null;
      const trimmedMachiningIncharge = params.machiningInchargeName?.trim() || null;

      if (isBendingTransition && !trimmedBendingIncharge) {
        throw new DomainError(
          `Bending Incharge Name is required when advancing from ${currentStage.name} to ${nextStage.name}.`
        );
      }

      const stageInchargeName = isBendingTransition
        ? trimmedBendingIncharge
        : isMachiningTransition
        ? trimmedMachiningIncharge
        : null;

      const remainingPieces =
        batch.piecesQuantity !== null && rawProcessed < batch.piecesQuantity
          ? batch.piecesQuantity - rawProcessed
          : 0;

      const movedRawQty =
        remainingPieces > 0 && batch.piecesQuantity && batch.piecesQuantity > 0
          ? Number(((batch.quantity * rawProcessed) / batch.piecesQuantity).toFixed(4))
          : batch.quantity;
      const remainingRawQty =
        remainingPieces > 0
          ? Number(Math.max(0, batch.quantity - movedRawQty).toFixed(4))
          : 0;

      const [updatedBatch] = await tx
        .update(batches)
        .set({
          currentStageId: nextStage.id,
          batchNumber: nextBatchNumber,
          piecesQuantity: goodQty,
          quantity: movedRawQty,
          ...(isBendingTransition
            ? { bendingInchargeName: trimmedBendingIncharge }
            : {}),
          ...(isMachiningTransition && trimmedMachiningIncharge
            ? { machiningInchargeName: trimmedMachiningIncharge }
            : {}),
        })
        .where(eq(batches.id, batch.id))
        .returning();

      let remainingBatch: typeof updatedBatch | null = null;
      if (remainingPieces > 0) {
        const splitBatchId = await generateNextBatchId(tx, now);
        const splitBatchNumber =
          previousBatchNumber.toLowerCase() !== nextBatchNumber.toLowerCase()
            ? previousBatchNumber
            : await generateUniqueChildBatchNumber(tx, previousBatchNumber, splitBatchId);
        const splitNote = `Remaining piece balance split from ${batch.id}${
          batch.note ? ` (${batch.note})` : ''
        }`;

        const [insertedSplit] = await tx
          .insert(batches)
          .values({
            id: splitBatchId,
            batchNumber: splitBatchNumber,
            materialId: batch.materialId,
            currentStageId: currentStage.id,
            quantity: remainingRawQty,
            unit: batchUnit || null,
            partName: assignedPartName,
            piecesQuantity: remainingPieces,
            supplierName: batch.supplierName,
            invoiceNumber: batch.invoiceNumber,
            invoiceDate: batch.invoiceDate,
            bendingInchargeName: batch.bendingInchargeName,
            machiningInchargeName: batch.machiningInchargeName,
            note: splitNote,
            createdAt: now,
            createdBy: params.userId,
          })
          .returning();
        remainingBatch = insertedSplit;

        await tx.insert(batchStageHistory).values({
          batchId: splitBatchId,
          batchNumber: splitBatchNumber,
          stageId: currentStage.id,
          qtyIn: remainingPieces,
          qtyRejected: 0,
          qtyOut: null,
          rejectionReason: null,
          movedAt: now,
          movedBy: params.userId,
          supplierName: batch.supplierName,
          invoiceNumber: batch.invoiceNumber,
          invoiceDate: batch.invoiceDate,
          note: `Remaining ${remainingPieces} unprocessed pcs retained in ${currentStage.name} after processing ${rawProcessed} pcs from ${batch.id}`,
        });
      }

      const qtySummary =
        rawRejected > 0
          ? `Processed: ${rawProcessed}, Rejected: ${rawRejected}${
              trimmedReason ? ` (${trimmedReason})` : ''
            }, Good Out: ${goodQty} pcs${
              remainingBatch ? `, Remaining: ${remainingPieces} pcs (${remainingBatch.id})` : ''
            }`
          : `Processed: ${rawProcessed}, Good Out: ${goodQty} pcs${
              remainingBatch ? `, Remaining: ${remainingPieces} pcs (${remainingBatch.id})` : ''
            }`;

      const historyNote = customNote
        ? `${customNote} · ${qtySummary}`
        : `Advanced from ${currentStage.name} to ${nextStage.name} · ${qtySummary}`;

      await tx.insert(batchStageHistory).values({
        batchId: batch.id,
        batchNumber: nextBatchNumber,
        stageId: nextStage.id,
        qtyIn: rawProcessed,
        qtyRejected: rawRejected,
        qtyOut: goodQty,
        rejectionReason: trimmedReason,
        movedAt: now,
        movedBy: params.userId,
        inchargeName: stageInchargeName,
        note: historyNote,
      });

      if (rawRejected > 0) {
        await tx.insert(scrapLogs).values({
          batchId: batch.id,
          materialId: batch.materialId,
          stageId: currentStage.id,
          partName: assignedPartName,
          quantityProcessed: rawProcessed,
          quantityRejected: rawRejected,
          quantityGood: goodQty,
          reason: trimmedReason,
          loggedBy: params.userId,
          loggedAt: now,
        });
      }

      await tx.insert(auditLog).values({
        userId: params.userId,
        action: 'ADVANCE_BATCH',
        entity: 'batch',
        entityId: batch.id,
        details: JSON.stringify({
          fromStage: currentStage.name,
          toStage: nextStage.name,
          previousBatchNumber,
          batchNumber: nextBatchNumber,
          materialCode: material?.code,
          quantity: movedRawQty,
          partName: assignedPartName,
          quantityProcessed: rawProcessed,
          quantityRejected: rawRejected,
          goodQuantity: goodQty,
          remainingPieces,
          remainingBatchId: remainingBatch?.id ?? null,
          rejectionReason: trimmedReason,
          ...(isBendingTransition
            ? { bendingInchargeName: trimmedBendingIncharge }
            : {}),
          ...(isMachiningTransition
            ? { machiningInchargeName: trimmedMachiningIncharge }
            : {}),
        }),
        timestamp: now,
      });

      // Notify Operators + Admins about stage advancement
      const targetUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(eq(users.active, true), inArray(users.role, ['admin', 'operator']))
        );

      const partSummary = assignedPartName
        ? ` · Part: ${assignedPartName} (${goodQty} good pcs${
            rawRejected > 0 ? `, ${rawRejected} rejected` : ''
          }${remainingBatch ? `, ${remainingPieces} remaining` : ''})`
        : ` (${goodQty} good pcs${rawRejected > 0 ? `, ${rawRejected} rejected` : ''}${
            remainingBatch ? `, ${remainingPieces} remaining` : ''
          })`;

      if (targetUsers.length > 0) {
        await tx.insert(notifications).values(
          targetUsers.map((u) => ({
            userId: u.id,
            type: 'stage_advanced',
            title: `Stage Completed: ${batch.id} → ${nextStage.name}`,
            message: `Batch ${batch.id} (${movedRawQty} ${material?.unit ?? ''} ${material?.name ?? ''}${partSummary}) moved from ${currentStage.name} to ${nextStage.name}.`,
            entityType: 'batch',
            entityId: batch.id,
            emailSent: false,
            emailRecipientsCount: 0,
            isRead: false,
          }))
        );
      }

      await finalizeIdempotencyKey(tx, idempotencyRecordId, {
        batchId: updatedBatch.id,
        fromStage: currentStage.name,
        toStage: nextStage.name,
        goodQuantity: goodQty,
        quantityRejected: rawRejected,
        remainingPieces,
        remainingBatchId: remainingBatch?.id ?? null,
      });

      return {
        batch: updatedBatch,
        remainingBatch,
        fromStage: currentStage,
        toStage: nextStage,
        material,
        issuedQuantity: null,
        remainingQuantity: 0,
        remainingPieces,
        quantityProcessed: rawProcessed,
        quantityRejected: rawRejected,
        goodQuantity: goodQty,
        emailQueuedForDispatch: undefined,
        reorderAlertTriggered: false,
      };
    });

    if (result.emailQueuedForDispatch && result.material) {
      const emailResult = await sendAlertEmail(
        result.emailQueuedForDispatch.recipients,
        result.emailQueuedForDispatch.subject,
        result.emailQueuedForDispatch.body
      );
      if (emailResult.sent) {
        await db
          .update(notifications)
          .set({ emailSent: true })
          .where(
            and(
              eq(notifications.entityType, 'material'),
              eq(notifications.entityId, String(result.material.id)),
              eq(notifications.type, 'reorder_alert')
            )
          );
      }
    }

    return result;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database transaction failed in advanceBatch:', error);
    throw new Error('Failed to advance batch stage.', { cause: error });
  }
}

export async function updateStageBatchNumber(params: {
  batchId: string;
  stageId?: number;
  batchNumber: string;
  note?: string;
  userId: number;
}) {
  const trimmedBatchNumber = params.batchNumber?.trim() || '';
  if (!trimmedBatchNumber) {
    throw new DomainError('Batch number cannot be empty.');
  }
  if (trimmedBatchNumber.length > 100) {
    throw new DomainError('Batch number must be 100 characters or fewer.');
  }

  const trimmedNote = params.note?.trim() || null;

  try {
    return await db.transaction(async (tx) => {
      const batchRows = await tx
        .select()
        .from(batches)
        .where(eq(batches.id, params.batchId))
        .for('update')
        .limit(1);
      const batch = batchRows[0];
      if (!batch) {
        throw new DomainError('Batch not found.', 404);
      }

      const targetStageId = params.stageId ?? batch.currentStageId;
      const stageRows = await tx
        .select()
        .from(stages)
        .where(eq(stages.id, targetStageId))
        .limit(1);
      const targetStage = stageRows[0];
      if (!targetStage) {
        throw new DomainError('Production stage not found.', 404);
      }

      const historyRows = await tx
        .select()
        .from(batchStageHistory)
        .where(
          and(
            eq(batchStageHistory.batchId, batch.id),
            eq(batchStageHistory.stageId, targetStage.id)
          )
        )
        .orderBy(desc(batchStageHistory.movedAt), desc(batchStageHistory.id))
        .limit(1);
      const existingHistory = historyRows[0] ?? null;

      if (!existingHistory && targetStage.id !== batch.currentStageId) {
        throw new DomainError(
          `Batch has not reached ${targetStage.name} yet. Enter its batch number when advancing to that stage.`
        );
      }

      const now = new Date();
      const previousBatchNumber =
        existingHistory?.batchNumber?.trim() || batch.batchNumber?.trim() || batch.id;

      if (trimmedBatchNumber.toLowerCase() !== previousBatchNumber.toLowerCase()) {
        await assertBatchNumberUnique(tx, trimmedBatchNumber, batch.id);
      }

      if (existingHistory) {
        const nextNote = trimmedNote
          ? existingHistory.note
            ? `${existingHistory.note} · Batch No. updated (${trimmedBatchNumber}: ${trimmedNote})`
            : trimmedNote
          : existingHistory.note;

        await tx
          .update(batchStageHistory)
          .set({
            batchNumber: trimmedBatchNumber,
            note: nextNote,
          })
          .where(eq(batchStageHistory.id, existingHistory.id));
      } else {
        await tx.insert(batchStageHistory).values({
          batchId: batch.id,
          batchNumber: trimmedBatchNumber,
          stageId: targetStage.id,
          qtyIn: null,
          qtyRejected: 0,
          qtyOut: null,
          rejectionReason: null,
          movedAt: now,
          movedBy: params.userId,
          note: trimmedNote || `Batch number set to ${trimmedBatchNumber} at ${targetStage.name}`,
        });
      }

      let updatedBatch = batch;
      if (targetStage.id === batch.currentStageId) {
        const [saved] = await tx
          .update(batches)
          .set({ batchNumber: trimmedBatchNumber })
          .where(eq(batches.id, batch.id))
          .returning();
        if (saved) updatedBatch = saved;
      }

      await tx.insert(auditLog).values({
        userId: params.userId,
        action: 'UPDATE_STAGE_BATCH_NUMBER',
        entity: 'batch',
        entityId: batch.id,
        details: JSON.stringify({
          stageId: targetStage.id,
          stageName: targetStage.name,
          stageSequence: targetStage.sequence,
          previousBatchNumber,
          newBatchNumber: trimmedBatchNumber,
          note: trimmedNote,
        }),
        timestamp: now,
      });

      return {
        batch: updatedBatch,
        stage: targetStage,
        previousBatchNumber,
        batchNumber: trimmedBatchNumber,
      };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database transaction failed in updateStageBatchNumber:', error);
    throw new Error('Failed to update stage batch number.', { cause: error });
  }
}

export async function getPartStockSummary(executor: DbExecutor, partId: number) {
  const rows = await executor
    .select({
      receipts: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'receipt' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
      issues: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'issue' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
      adjustments: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'adjustment' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
      currentStock: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'receipt' THEN ${partStockMovements.quantity} WHEN ${partStockMovements.type} = 'issue' THEN -${partStockMovements.quantity} WHEN ${partStockMovements.type} = 'adjustment' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
      movementCount: sql<number>`COUNT(*)::int`,
    })
    .from(partStockMovements)
    .where(eq(partStockMovements.partId, partId));

  return (
    rows[0] ?? {
      receipts: 0,
      issues: 0,
      adjustments: 0,
      currentStock: 0,
      movementCount: 0,
    }
  );
}

export async function evaluatePartReorderAlert(
  tx: DbExecutor,
  partId: number,
  triggeredByUserId: number
): Promise<{
  partId: number;
  currentStock: number;
  alertTriggered: boolean;
  emailQueuedForDispatch?: { recipients: string[]; subject: string; body: string };
}> {
  const partRows = await tx
    .select()
    .from(parts)
    .where(eq(parts.id, partId))
    .limit(1);
  const part = partRows[0];
  if (!part) {
    throw new DomainError('Part not found', 404);
  }

  const summary = await getPartStockSummary(tx, partId);
  const currentStock = Number(summary.currentStock.toFixed(4));

  if (currentStock <= part.reorderLevel) {
    if (!part.reorderAlertSent) {
      const targetUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.active, true),
            inArray(users.role, ['admin', 'store_keeper'])
          )
        );

      const recipientRows = await tx
        .select({ email: emailRecipients.email })
        .from(emailRecipients)
        .where(eq(emailRecipients.active, true));

      const recipientEmails = recipientRows.map((r) => r.email);
      const title = `Cut Part Reorder Alert: ${part.code} (${part.name})`;
      const message = `${part.name} (${part.code}) is at ${currentStock} ${part.unit}, at or below its reorder level of ${part.reorderLevel} ${part.unit}.`;

      if (targetUsers.length > 0) {
        await tx.insert(notifications).values(
          targetUsers.map((u) => ({
            userId: u.id,
            type: 'reorder_alert',
            title,
            message,
            entityType: 'part',
            entityId: String(part.id),
            emailSent: false,
            emailRecipientsCount: recipientEmails.length,
            isRead: false,
          }))
        );
      }

      await tx
        .update(parts)
        .set({ reorderAlertSent: true })
        .where(eq(parts.id, part.id));

      await tx.insert(auditLog).values({
        userId: triggeredByUserId,
        action: 'REORDER_ALERT_TRIGGERED',
        entity: 'part',
        entityId: String(part.id),
        details: JSON.stringify({
          code: part.code,
          currentStock,
          reorderLevel: part.reorderLevel,
          recipientCount: recipientEmails.length,
        }),
      });

      return {
        partId: part.id,
        currentStock,
        alertTriggered: true,
        emailQueuedForDispatch: {
          recipients: recipientEmails,
          subject: `[Abone Cut Pieces Tracking] Cut Part Reorder Level Reached: ${part.code} — ${part.name}`,
          body: `${message}\n\nPlease arrange production or replenishment for cut part ${part.name} (${part.code}).\nCurrent ledger balance: ${currentStock} ${part.unit}\nConfigured reorder threshold: ${part.reorderLevel} ${part.unit}`,
        },
      };
    }
    return { partId: part.id, currentStock, alertTriggered: false };
  }

  if (part.reorderAlertSent) {
    await tx
      .update(parts)
      .set({ reorderAlertSent: false })
      .where(eq(parts.id, part.id));
  }

  return { partId: part.id, currentStock, alertTriggered: false };
}

export async function getAllPartsWithStock(includeInactive = false) {
  try {
    const [partRows, ledgerRows] = await Promise.all([
      includeInactive
        ? db.select().from(parts).orderBy(asc(parts.code))
        : db
            .select()
            .from(parts)
            .where(eq(parts.active, true))
            .orderBy(asc(parts.code)),
      db
        .select({
          partId: partStockMovements.partId,
          receipts: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'receipt' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
          issues: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'issue' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
          adjustments: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'adjustment' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
          currentStock: sql<number>`COALESCE(SUM(CASE WHEN ${partStockMovements.type} = 'receipt' THEN ${partStockMovements.quantity} WHEN ${partStockMovements.type} = 'issue' THEN -${partStockMovements.quantity} WHEN ${partStockMovements.type} = 'adjustment' THEN ${partStockMovements.quantity} ELSE 0 END), 0)::double precision`,
          lastMovementDate: sql<string | null>`MAX(${partStockMovements.movementDate})`,
        })
        .from(partStockMovements)
        .groupBy(partStockMovements.partId),
    ]);

    const ledgerMap = new Map(ledgerRows.map((r) => [r.partId, r]));

    return partRows.map((p) => {
      const ledger = ledgerMap.get(p.id);
      const currentStock = Number((ledger?.currentStock ?? 0).toFixed(4));
      return {
        ...p,
        receipts: Number((ledger?.receipts ?? 0).toFixed(4)),
        issues: Number((ledger?.issues ?? 0).toFixed(4)),
        adjustments: Number((ledger?.adjustments ?? 0).toFixed(4)),
        currentStock,
        isBelowReorder: currentStock <= p.reorderLevel,
        lastMovementDate: ledger?.lastMovementDate ?? null,
      };
    });
  } catch (error) {
    console.error('Database query failed in getAllPartsWithStock:', error);
    throw new Error('Failed to load parts stock summary.', { cause: error });
  }
}

export async function bulkImportMaterialsWithOpeningStock(params: {
  items: {
    code: string;
    name: string;
    unit: string;
    reorderLevel: number;
    qty: number;
  }[];
  existingItems?: {
    id: number;
    code: string;
    unit: string;
    qty: number;
  }[];
  skippedCodes: string[];
  userId: number;
}) {
  return await db.transaction(async (tx) => {
    const inserted =
      params.items.length > 0
        ? await tx
            .insert(materials)
            .values(
              params.items.map((item) => ({
                code: item.code,
                name: item.name,
                unit: item.unit,
                reorderLevel: item.reorderLevel,
                active: true,
              }))
            )
            .returning()
        : [];

    const itemByCode = new Map(params.items.map((it) => [it.code, it]));
    const newItemsWithQty = inserted
      .map((mat) => ({
        materialId: mat.id,
        code: mat.code,
        unit: mat.unit,
        qty: itemByCode.get(mat.code)?.qty ?? 0,
        isNewMaterial: true,
      }))
      .filter((entry) => entry.qty > 0);

    const existingItemsWithQty = (params.existingItems ?? [])
      .filter((it) => it.qty > 0)
      .map((it) => ({
        materialId: it.id,
        code: it.code,
        unit: it.unit,
        qty: it.qty,
        isNewMaterial: false,
      }));

    const batchTargets = [...newItemsWithQty, ...existingItemsWithQty];
    const createdBatchIds: string[] = [];
    let openingCount = 0;
    let existingBatchCount = 0;

    if (batchTargets.length > 0) {
      const now = new Date();
      const activeStages = await tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id));
      const stage1 = activeStages[0] ?? null;

      if (!stage1) {
        throw new DomainError(
          'Cannot create batches for uploaded raw materials because no active production stage is configured.'
        );
      }

      const y = now.getUTCFullYear();
      const m = String(now.getUTCMonth() + 1).padStart(2, '0');
      const d = String(now.getUTCDate()).padStart(2, '0');
      const prefix = `BATCH-${y}${m}${d}-`;
      let nextSeq = 1;

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('generate_batch_id'))`);

      const existingBatch = await tx
        .select({ id: batches.id })
        .from(batches)
        .where(sql`${batches.id} LIKE ${prefix + '%'}`)
        .orderBy(desc(batches.id))
        .limit(1);
      if (existingBatch.length > 0) {
        const parsed = Number.parseInt(existingBatch[0].id.slice(prefix.length), 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
          nextSeq = parsed + 1;
        }
      }

      for (const target of batchTargets) {
        const summary = target.isNewMaterial
          ? { movementCount: 0 }
          : await getMaterialStockSummary(tx, target.materialId);
        const isOpening = summary.movementCount === 0;

        const batchId = `${prefix}${String(nextSeq).padStart(4, '0')}`;
        nextSeq += 1;
        createdBatchIds.push(batchId);

        await tx.insert(batches).values({
          id: batchId,
          batchNumber: batchId,
          materialId: target.materialId,
          currentStageId: stage1.id,
          quantity: target.qty,
          unit: target.unit,
          note: isOpening
            ? 'Opening Stock (Bulk Import)'
            : 'Bulk Material Upload (New Batch)',
          createdAt: now,
          createdBy: params.userId,
        });

        await tx.insert(batchStageHistory).values({
          batchId,
          batchNumber: batchId,
          stageId: stage1.id,
          movedAt: now,
          movedBy: params.userId,
          note: isOpening
            ? 'Opening Stock imported via bulk CSV/Excel upload'
            : 'Raw material received into new batch via bulk CSV/Excel upload',
        });

        await tx.insert(stockMovements).values({
          materialId: target.materialId,
          type: 'receipt',
          quantity: target.qty,
          unit: target.unit,
          batchId,
          isOpening,
          reason: isOpening ? 'Opening Stock' : 'Stock Receipt',
          movementDate: now,
          createdAt: now,
          userId: params.userId,
          note: isOpening
            ? 'Bulk import opening stock'
            : 'Bulk import stock receipt (new batch)',
        });

        await evaluateReorderAlert(tx, target.materialId, params.userId);

        openingCount += 1;
        if (!target.isNewMaterial) {
          existingBatchCount += 1;
        }
      }
    }

    await tx.insert(auditLog).values({
      userId: params.userId,
      action: 'BULK_IMPORT_MATERIALS',
      entity: 'material',
      entityId: `${inserted.length} new, ${createdBatchIds.length} batches`,
      details: JSON.stringify({
        insertedCount: inserted.length,
        openingStockCount: openingCount,
        existingBatchCount,
        createdBatchIds,
        skippedCount: params.skippedCodes.length,
        codes: [
          ...inserted.map((m) => m.code),
          ...existingItemsWithQty.map((m) => m.code),
        ],
      }),
    });

    return { inserted, openingCount, existingBatchCount, createdBatchIds };
  });
}

export async function bulkImportPartsWithOpeningStock(params: {
  items: {
    code: string;
    name: string;
    unit: string;
    reorderLevel: number;
    qty: number;
  }[];
  existingItems?: {
    id: number;
    code: string;
    unit: string;
    qty: number;
  }[];
  skippedCodes: string[];
  userId: number;
}) {
  const result = await db.transaction(async (tx) => {
    const inserted =
      params.items.length > 0
        ? await tx
            .insert(parts)
            .values(
              params.items.map((item) => ({
                code: item.code,
                name: item.name,
                unit: item.unit,
                reorderLevel: item.reorderLevel,
                active: true,
              }))
            )
            .returning()
        : [];

    const itemByCode = new Map(params.items.map((it) => [it.code, it]));
    const now = new Date();
    let openingCount = 0;
    let existingStockCount = 0;
    const touchedPartIds = new Set<number>();

    const newMovementValues = inserted
      .map((part) => {
        const qty = itemByCode.get(part.code)?.qty ?? 0;
        if (qty <= 0) return null;
        openingCount += 1;
        touchedPartIds.add(part.id);
        return {
          partId: part.id,
          type: 'receipt',
          quantity: qty,
          batchId: null,
          isOpening: true,
          reason: 'Opening Stock',
          movementDate: now,
          createdAt: now,
          userId: params.userId,
          note: 'Bulk import opening stock',
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    const existingMovementValues: {
      partId: number;
      type: string;
      quantity: number;
      batchId: null;
      isOpening: boolean;
      reason: string;
      movementDate: Date;
      createdAt: Date;
      userId: number;
      note: string;
    }[] = [];

    for (const existingItem of params.existingItems ?? []) {
      if (existingItem.qty <= 0) continue;
      const summary = await getPartStockSummary(tx, existingItem.id);
      const isOpening = summary.movementCount === 0;
      existingStockCount += 1;
      openingCount += 1;
      touchedPartIds.add(existingItem.id);
      existingMovementValues.push({
        partId: existingItem.id,
        type: 'receipt',
        quantity: existingItem.qty,
        batchId: null,
        isOpening,
        reason: isOpening ? 'Opening Stock' : 'Stock Receipt',
        movementDate: now,
        createdAt: now,
        userId: params.userId,
        note: 'Bulk upload cut parts inventory',
      });
    }

    const allMovementValues = [...newMovementValues, ...existingMovementValues];
    if (allMovementValues.length > 0) {
      await tx.insert(partStockMovements).values(allMovementValues);
    }

    const queuedEmails: {
      partId: number;
      recipients: string[];
      subject: string;
      body: string;
    }[] = [];
    let reorderAlertCount = 0;

    for (const partId of touchedPartIds) {
      const alertOutcome = await evaluatePartReorderAlert(
        tx,
        partId,
        params.userId
      );
      if (alertOutcome.alertTriggered) {
        reorderAlertCount += 1;
        if (alertOutcome.emailQueuedForDispatch) {
          queuedEmails.push({
            partId,
            ...alertOutcome.emailQueuedForDispatch,
          });
        }
      }
    }

    await tx.insert(auditLog).values({
      userId: params.userId,
      action: 'BULK_IMPORT_PARTS',
      entity: 'part',
      entityId: `${inserted.length} new, ${existingStockCount} inventory receipts`,
      details: JSON.stringify({
        insertedCount: inserted.length,
        openingStockCount: openingCount,
        existingStockCount,
        reorderAlertCount,
        skippedCount: params.skippedCodes.length,
        codes: [
          ...inserted.map((p) => p.code),
          ...(params.existingItems ?? []).filter((e) => e.qty > 0).map((e) => e.code),
        ],
      }),
    });

    return {
      inserted,
      openingCount,
      existingStockCount,
      reorderAlertCount,
      queuedEmails,
    };
  });

  for (const email of result.queuedEmails) {
    const emailResult = await sendAlertEmail(
      email.recipients,
      email.subject,
      email.body
    );
    if (emailResult.sent) {
      await db
        .update(notifications)
        .set({ emailSent: true })
        .where(
          and(
            eq(notifications.entityType, 'part'),
            eq(notifications.entityId, String(email.partId)),
            eq(notifications.type, 'reorder_alert')
          )
        );
    }
  }

  return {
    inserted: result.inserted,
    openingCount: result.openingCount,
    existingStockCount: result.existingStockCount,
    reorderAlertCount: result.reorderAlertCount,
  };
}

export interface BulkStockUpdateInputRow {
  rowNumber?: number;
  itemCode: string;
  productName?: string;
  quantity: number;
  unit?: string;
  batchNumber?: string;
  partName?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  note?: string;
}

export interface BulkStockUpdateResult {
  movementType: 'receipt' | 'adjustment';
  updatedCount: number;
  materialUpdatedCount: number;
  partUpdatedCount: number;
  createdBatchesCount: number;
  updatedItems: {
    itemCode: string;
    productName: string;
    entityType: 'material' | 'part';
    quantity: number;
    unit: string;
    newStock: number;
    batchId: string | null;
  }[];
  skippedRows: {
    rowNumber: number;
    itemCode: string;
    reason: string;
  }[];
  reorderAlertCount: number;
}

export async function bulkUpdateStockFromUpload(params: {
  rows: BulkStockUpdateInputRow[];
  movementType: 'receipt' | 'adjustment';
  movementDate: Date;
  userId: number;
  idempotencyKey?: string;
}): Promise<BulkStockUpdateResult> {
  if (!Array.isArray(params.rows) || params.rows.length === 0) {
    throw new DomainError('No rows provided for bulk stock update.');
  }

  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const batchPrefix = `BATCH-${y}${m}${d}-`;

  const txOutcome = await db.transaction(async (tx) => {
    const idempotencyRecordId = await claimIdempotencyKey(
      tx,
      'bulk_stock_update',
      params.userId,
      params.idempotencyKey,
      hashIdempotencyPayload({
        movementType: params.movementType,
        movementDate: params.movementDate.toISOString(),
        rows: params.rows,
      })
    );

    const [activeMaterials, activeParts, activeStages] = await Promise.all([
      tx.select().from(materials).where(eq(materials.active, true)).for('update'),
      tx.select().from(parts).where(eq(parts.active, true)).for('update'),
      tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id)),
    ]);

    const materialByCode = new Map(
      activeMaterials.map((mat) => [mat.code.trim().toUpperCase(), mat])
    );
    const partByCode = new Map(
      activeParts.map((part) => [part.code.trim().toUpperCase(), part])
    );
    const stage1 = activeStages[0] ?? null;

    let nextBatchSeq = 1;
    const existingBatchNumbersLower = new Set<string>();
    if (stage1) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('generate_batch_id'))`);
      const [existingBatch, allBatchNumbers] = await Promise.all([
        tx
          .select({ id: batches.id })
          .from(batches)
          .where(sql`${batches.id} LIKE ${batchPrefix + '%'}`)
          .orderBy(desc(batches.id))
          .limit(1),
        tx
          .select({ batchNumber: batches.batchNumber })
          .from(batches)
          .where(sql`${batches.batchNumber} IS NOT NULL AND trim(${batches.batchNumber}) <> ''`),
      ]);
      for (const b of allBatchNumbers) {
        if (b.batchNumber) {
          existingBatchNumbersLower.add(b.batchNumber.trim().toLowerCase());
        }
      }
      if (existingBatch.length > 0) {
        const parsedSeq = Number.parseInt(
          existingBatch[0].id.slice(batchPrefix.length),
          10
        );
        if (Number.isFinite(parsedSeq) && parsedSeq >= 1) {
          nextBatchSeq = parsedSeq + 1;
        }
      }
    }

    const updatedItems: BulkStockUpdateResult['updatedItems'] = [];
    const skippedRows: BulkStockUpdateResult['skippedRows'] = [];
    const queuedEmails: {
      entityType: 'material' | 'part';
      entityId: number;
      recipients: string[];
      subject: string;
      body: string;
    }[] = [];
    let materialUpdatedCount = 0;
    let partUpdatedCount = 0;
    let createdBatchesCount = 0;
    let reorderAlertCount = 0;

    for (let i = 0; i < params.rows.length; i += 1) {
      const rawRow = params.rows[i];
      const rowNumber = rawRow.rowNumber ?? i + 1;
      const normalizedCode = String(rawRow.itemCode ?? '').trim().toUpperCase();
      const qty = Number(rawRow.quantity);

      if (!normalizedCode) {
        skippedRows.push({
          rowNumber,
          itemCode: '(blank)',
          reason: 'Missing Item Code.',
        });
        continue;
      }

      if (!Number.isFinite(qty)) {
        skippedRows.push({
          rowNumber,
          itemCode: normalizedCode,
          reason: 'Invalid quantity value.',
        });
        continue;
      }

      if (params.movementType === 'receipt' && qty <= 0) {
        skippedRows.push({
          rowNumber,
          itemCode: normalizedCode,
          reason: 'Receipt quantity must be greater than zero.',
        });
        continue;
      }

      if (params.movementType === 'adjustment' && qty === 0) {
        skippedRows.push({
          rowNumber,
          itemCode: normalizedCode,
          reason: 'Adjustment quantity cannot be zero.',
        });
        continue;
      }

      const rawUnit = rawRow.unit !== undefined && rawRow.unit !== null ? String(rawRow.unit).trim() : '';
      const normalizedUnit = rawUnit ? normalizeReceiveUnit(rawUnit) : undefined;
      if (rawUnit && !normalizedUnit) {
        skippedRows.push({
          rowNumber,
          itemCode: normalizedCode,
          reason: `Unsupported unit "${rawUnit}".`,
        });
        continue;
      }

      const matchedMaterial = materialByCode.get(normalizedCode);
      const matchedPart = !matchedMaterial ? partByCode.get(normalizedCode) : undefined;

      if (!matchedMaterial && !matchedPart) {
        skippedRows.push({
          rowNumber,
          itemCode: normalizedCode,
          reason: 'Item Code does not exist in active Materials or Parts Master.',
        });
        continue;
      }

      const rowNote = rawRow.note?.trim() || 'Bulk Stock Update Upload';

      if (matchedMaterial) {
        const unitCheck = resolveCanonicalUnit(
          rawUnit || undefined,
          matchedMaterial.unit,
          matchedMaterial.code
        );
        if (!unitCheck.ok) {
          skippedRows.push({
            rowNumber,
            itemCode: matchedMaterial.code,
            reason: `Skipped: ${unitCheck.error}`,
          });
          continue;
        }

        const summary = await getMaterialStockSummary(tx, matchedMaterial.id);
        const effectiveUnit = unitCheck.unit;

        if (params.movementType === 'adjustment') {
          const projected = Number((summary.currentStock + qty).toFixed(4));
          if (projected < 0) {
            skippedRows.push({
              rowNumber,
              itemCode: matchedMaterial.code,
              reason: `Skipped: adjustment (${qty}) would make stock negative (${projected} ${matchedMaterial.unit}).`,
            });
            continue;
          }
        }

        if (params.movementType === 'receipt' && !stage1) {
          throw new DomainError(
            'Cannot create new production batches for Raw Materials because no active production stage is configured.'
          );
        }

        const isOpening =
          params.movementType === 'receipt' && summary.movementCount === 0;
        let linkedBatchId: string | null = null;

        if (params.movementType === 'receipt' && stage1) {
          const customRowBatchNo = rawRow.batchNumber?.trim() || '';
          if (customRowBatchNo) {
            const lowerRowBatchNo = customRowBatchNo.toLowerCase();
            if (existingBatchNumbersLower.has(lowerRowBatchNo)) {
              skippedRows.push({
                rowNumber,
                itemCode: matchedMaterial.code,
                reason: `Skipped: duplicate batch number "${customRowBatchNo}".`,
              });
              continue;
            }
            existingBatchNumbersLower.add(lowerRowBatchNo);
          }
          linkedBatchId = `${batchPrefix}${String(nextBatchSeq).padStart(4, '0')}`;
          const rowBatchNumber = customRowBatchNo || linkedBatchId;
          nextBatchSeq += 1;
          createdBatchesCount += 1;

          await tx.insert(batches).values({
            id: linkedBatchId,
            batchNumber: rowBatchNumber,
            materialId: matchedMaterial.id,
            currentStageId: stage1.id,
            quantity: qty,
            unit: effectiveUnit,
            partName: rawRow.partName?.trim() || null,
            supplierName: rawRow.supplierName?.trim() || null,
            invoiceNumber: rawRow.invoiceNumber?.trim() || null,
            invoiceDate: rawRow.invoiceDate?.trim() || null,
            note: rowNote,
            createdAt: now,
            createdBy: params.userId,
          });

          await tx.insert(batchStageHistory).values({
            batchId: linkedBatchId,
            batchNumber: rowBatchNumber,
            stageId: stage1.id,
            qtyIn: null,
            qtyRejected: 0,
            qtyOut: null,
            rejectionReason: null,
            movedAt: now,
            movedBy: params.userId,
            supplierName: rawRow.supplierName?.trim() || null,
            invoiceNumber: rawRow.invoiceNumber?.trim() || null,
            invoiceDate: rawRow.invoiceDate?.trim() || null,
            note: rowNote,
          });
        } else if (params.movementType === 'adjustment') {
          // Product-level bulk adjustments NEVER create Stage 01 adjustment batches.
          // Negative bulk adjustments absorb unallocated adjustment stock first, then trim open Stage 01 receipt lots FIFO.
          if (qty < 0 && stage1) {
            const projected = Number((summary.currentStock + qty).toFixed(4));
            const openLots = await getOpenStage1ReceiptLots(
              tx,
              matchedMaterial.id,
              stage1.id
            );
            const openReceiptTotal = Number(
              openLots.reduce((sum, lot) => sum + lot.quantity, 0).toFixed(4)
            );
            let fifoTrimNeeded = Number(
              Math.max(0, openReceiptTotal - projected).toFixed(4)
            );

            for (const sb of openLots) {
              if (fifoTrimNeeded <= 1e-6) break;
              const take = Number(Math.min(sb.quantity, fifoTrimNeeded).toFixed(4));
              if (take <= 0) continue;

              const newBatchQty = Number(Math.max(0, sb.quantity - take).toFixed(4));
              await tx
                .update(batches)
                .set({ quantity: newBatchQty })
                .where(eq(batches.id, sb.id));

              await tx.insert(batchStageHistory).values({
                batchId: sb.id,
                batchNumber: sb.batchNumber?.trim() || sb.id,
                stageId: stage1.id,
                qtyIn: null,
                qtyRejected: 0,
                qtyOut: null,
                rejectionReason: null,
                movedAt: now,
                movedBy: params.userId,
                note: `Bulk Adjustment (−${take} ${effectiveUnit}): ${rowNote} · Open receipt balance ${sb.quantity} → ${newBatchQty} ${effectiveUnit}`,
              });

              fifoTrimNeeded = Number(
                Math.max(0, fifoTrimNeeded - take).toFixed(4)
              );
            }
          }
        }

        await tx.insert(stockMovements).values({
          materialId: matchedMaterial.id,
          type: params.movementType,
          quantity: qty,
          unit: effectiveUnit,
          batchId: linkedBatchId,
          isOpening,
          reason:
            params.movementType === 'receipt'
              ? isOpening
                ? 'Opening Stock'
                : 'Stock Receipt'
              : 'Bulk Stock Update',
          movementDate: params.movementDate,
          createdAt: now,
          userId: params.userId,
          note: rowNote,
        });

        const alertOutcome = await evaluateReorderAlert(
          tx,
          matchedMaterial.id,
          params.userId
        );
        if (alertOutcome.alertTriggered) {
          reorderAlertCount += 1;
          if (alertOutcome.emailQueuedForDispatch) {
            queuedEmails.push({
              entityType: 'material',
              entityId: matchedMaterial.id,
              ...alertOutcome.emailQueuedForDispatch,
            });
          }
        }

        materialUpdatedCount += 1;
        updatedItems.push({
          itemCode: matchedMaterial.code,
          productName: matchedMaterial.name,
          entityType: 'material',
          quantity: qty,
          unit: effectiveUnit,
          newStock: alertOutcome.currentStock,
          batchId: linkedBatchId,
        });
      } else if (matchedPart) {
        const partUnitCheck = resolveCanonicalUnit(
          rawUnit || undefined,
          matchedPart.unit,
          matchedPart.code
        );
        if (!partUnitCheck.ok) {
          skippedRows.push({
            rowNumber,
            itemCode: matchedPart.code,
            reason: `Skipped: ${partUnitCheck.error}`,
          });
          continue;
        }

        const summary = await getPartStockSummary(tx, matchedPart.id);
        const effectiveUnit = partUnitCheck.unit;

        if (params.movementType === 'adjustment') {
          const projected = Number((summary.currentStock + qty).toFixed(4));
          if (projected < 0) {
            skippedRows.push({
              rowNumber,
              itemCode: matchedPart.code,
              reason: `Skipped: adjustment (${qty}) would make stock negative (${projected} ${matchedPart.unit}).`,
            });
            continue;
          }
        }

        const isOpening =
          params.movementType === 'receipt' && summary.movementCount === 0;

        await tx.insert(partStockMovements).values({
          partId: matchedPart.id,
          type: params.movementType,
          quantity: qty,
          batchId: null,
          isOpening,
          reason:
            params.movementType === 'receipt'
              ? isOpening
                ? 'Opening Stock'
                : 'Stock Receipt'
              : 'Bulk Stock Update',
          movementDate: params.movementDate,
          createdAt: now,
          userId: params.userId,
          note: rowNote,
        });

        const alertOutcome = await evaluatePartReorderAlert(
          tx,
          matchedPart.id,
          params.userId
        );
        if (alertOutcome.alertTriggered) {
          reorderAlertCount += 1;
          if (alertOutcome.emailQueuedForDispatch) {
            queuedEmails.push({
              entityType: 'part',
              entityId: matchedPart.id,
              ...alertOutcome.emailQueuedForDispatch,
            });
          }
        }

        partUpdatedCount += 1;
        updatedItems.push({
          itemCode: matchedPart.code,
          productName: matchedPart.name,
          entityType: 'part',
          quantity: qty,
          unit: effectiveUnit,
          newStock: alertOutcome.currentStock,
          batchId: null,
        });
      }
    }

    await tx.insert(auditLog).values({
      userId: params.userId,
      action: 'BULK_STOCK_UPDATE',
      entity: 'stock_movement',
      entityId: `${updatedItems.length} updated`,
      details: JSON.stringify({
        movementType: params.movementType,
        updatedCount: updatedItems.length,
        materialUpdatedCount,
        partUpdatedCount,
        createdBatchesCount,
        skippedCount: skippedRows.length,
        skippedCodes: skippedRows.map((s) => s.itemCode),
        updatedItems: updatedItems.slice(0, 50).map((it) => ({
          itemCode: it.itemCode,
          entityType: it.entityType,
          quantity: it.quantity,
          newStock: it.newStock,
          unit: it.unit,
        })),
        note:
          params.movementType === 'adjustment'
            ? 'Bulk Product-Level Stock Adjustment'
            : 'Bulk Stock Receipt Upload',
      }),
      timestamp: now,
    });

    await finalizeIdempotencyKey(tx, idempotencyRecordId, {
      updatedCount: updatedItems.length,
    });

    return {
      movementType: params.movementType,
      updatedCount: updatedItems.length,
      materialUpdatedCount,
      partUpdatedCount,
      createdBatchesCount,
      updatedItems,
      skippedRows,
      reorderAlertCount,
      queuedEmails,
    };
  });

  for (const email of txOutcome.queuedEmails) {
    const emailResult = await sendAlertEmail(
      email.recipients,
      email.subject,
      email.body
    );
    if (emailResult.sent) {
      await db
        .update(notifications)
        .set({ emailSent: true })
        .where(
          and(
            eq(notifications.entityType, email.entityType),
            eq(notifications.entityId, String(email.entityId)),
            eq(notifications.type, 'reorder_alert')
          )
        );
    }
  }

  return {
    movementType: txOutcome.movementType,
    updatedCount: txOutcome.updatedCount,
    materialUpdatedCount: txOutcome.materialUpdatedCount,
    partUpdatedCount: txOutcome.partUpdatedCount,
    createdBatchesCount: txOutcome.createdBatchesCount,
    updatedItems: txOutcome.updatedItems,
    skippedRows: txOutcome.skippedRows,
    reorderAlertCount: txOutcome.reorderAlertCount,
  };
}

export interface BulkNewProductInputRow {
  rowNumber?: number;
  itemCode: string;
  productName: string;
  productType: 'material' | 'part';
  unit?: string;
  reorderLevel?: number;
  openingQty?: number;
  batchNumber?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  note?: string;
}

export interface BulkNewProductResult {
  createdCount: number;
  materialCreatedCount: number;
  partCreatedCount: number;
  createdBatchesCount: number;
  cutPartsInventoryCount: number;
  createdItems: {
    itemCode: string;
    productName: string;
    entityType: 'material' | 'part';
    openingQty: number;
    unit: string;
    reorderLevel: number;
    batchId: string | null;
    batchNumber: string | null;
    destination: string;
  }[];
  skippedRows: {
    rowNumber: number;
    itemCode: string;
    reason: string;
  }[];
  reorderAlertCount: number;
}

export async function bulkCreateProductsFromUpload(params: {
  rows: BulkNewProductInputRow[];
  movementDate: Date;
  userId: number;
  idempotencyKey?: string;
}): Promise<BulkNewProductResult> {
  if (!Array.isArray(params.rows) || params.rows.length === 0) {
    throw new DomainError('No product rows provided for creation.');
  }

  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const batchPrefix = `BATCH-${y}${m}${d}-`;

  const txOutcome = await db.transaction(async (tx) => {
    const idempotencyRecordId = await claimIdempotencyKey(
      tx,
      'bulk_new_products',
      params.userId,
      params.idempotencyKey,
      hashIdempotencyPayload({
        movementDate: params.movementDate.toISOString(),
        rows: params.rows,
      })
    );

    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bulk_create_products'))`);

    const [existingMaterials, existingParts, activeStages] = await Promise.all([
      tx.select({ code: materials.code }).from(materials),
      tx.select({ code: parts.code }).from(parts),
      tx
        .select()
        .from(stages)
        .where(eq(stages.active, true))
        .orderBy(asc(stages.sequence), asc(stages.id)),
    ]);

    const existingMaterialCodes = new Set(
      existingMaterials.map((mat) => mat.code.trim().toUpperCase())
    );
    const existingPartCodes = new Set(
      existingParts.map((part) => part.code.trim().toUpperCase())
    );
    const seenInUpload = new Set<string>();
    const existingBatchNumbersLower = new Set<string>();
    const stage1 = activeStages[0] ?? null;

    let nextBatchSeq = 1;
    if (stage1) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('generate_batch_id'))`);
      const [existingBatch, allBatchNumbers] = await Promise.all([
        tx
          .select({ id: batches.id })
          .from(batches)
          .where(sql`${batches.id} LIKE ${batchPrefix + '%'}`)
          .orderBy(desc(batches.id))
          .limit(1),
        tx
          .select({ batchNumber: batches.batchNumber })
          .from(batches)
          .where(sql`${batches.batchNumber} IS NOT NULL AND trim(${batches.batchNumber}) <> ''`),
      ]);
      for (const b of allBatchNumbers) {
        if (b.batchNumber) {
          existingBatchNumbersLower.add(b.batchNumber.trim().toLowerCase());
        }
      }
      if (existingBatch.length > 0) {
        const parsedSeq = Number.parseInt(
          existingBatch[0].id.slice(batchPrefix.length),
          10
        );
        if (Number.isFinite(parsedSeq) && parsedSeq >= 1) {
          nextBatchSeq = parsedSeq + 1;
        }
      }
    }

    const createdItems: BulkNewProductResult['createdItems'] = [];
    const skippedRows: BulkNewProductResult['skippedRows'] = [];
    const queuedEmails: {
      entityType: 'material' | 'part';
      entityId: number;
      recipients: string[];
      subject: string;
      body: string;
    }[] = [];

    let materialCreatedCount = 0;
    let partCreatedCount = 0;
    let createdBatchesCount = 0;
    let cutPartsInventoryCount = 0;
    let reorderAlertCount = 0;

    for (let i = 0; i < params.rows.length; i += 1) {
      const raw = params.rows[i];
      const rowNumber = raw.rowNumber ?? i + 1;
      const itemCode = String(raw.itemCode ?? '').trim().toUpperCase();
      const productName = String(raw.productName ?? '').trim();
      const productType = raw.productType === 'material' ? 'material' : 'part';
      const defaultUnit = productType === 'material' ? 'kg' : 'qty';
      const rawUnitStr =
        raw.unit !== undefined && raw.unit !== null && String(raw.unit).trim() !== ''
          ? String(raw.unit).trim()
          : defaultUnit;
      const normalizedUnit = normalizeMaterialUnit(rawUnitStr);
      const reorderLevel =
        raw.reorderLevel === undefined || raw.reorderLevel === null
          ? 0
          : Number(raw.reorderLevel);
      const openingQty =
        raw.openingQty === undefined || raw.openingQty === null
          ? 0
          : Number(raw.openingQty);
      const customBatchNo = raw.batchNumber?.trim() || '';

      if (!itemCode) {
        skippedRows.push({
          rowNumber,
          itemCode: '(blank)',
          reason: 'Missing Item Code.',
        });
        continue;
      }

      if (!productName) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Missing Product Name.',
        });
        continue;
      }

      if (!normalizedUnit) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: `Unsupported unit "${rawUnitStr}" (allowed: ${MATERIAL_UNITS.join(', ')}).`,
        });
        continue;
      }

      if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Reorder Level must be 0 or greater.',
        });
        continue;
      }

      if (!Number.isFinite(openingQty) || openingQty < 0) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Opening Qty must be 0 or greater.',
        });
        continue;
      }

      if (customBatchNo.length > 100) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Batch Number must be 100 characters or fewer.',
        });
        continue;
      }

      if (seenInUpload.has(itemCode)) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Duplicate Item Code in upload.',
        });
        continue;
      }

      if (existingMaterialCodes.has(itemCode)) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Item Code already exists in Raw Materials.',
        });
        continue;
      }

      if (existingPartCodes.has(itemCode)) {
        skippedRows.push({
          rowNumber,
          itemCode,
          reason: 'Item Code already exists in Parts Master.',
        });
        continue;
      }

      if (productType === 'material' && openingQty > 0 && customBatchNo) {
        const lowerNo = customBatchNo.toLowerCase();
        if (existingBatchNumbersLower.has(lowerNo)) {
          skippedRows.push({
            rowNumber,
            itemCode,
            reason: `Duplicate batch number "${customBatchNo}".`,
          });
          continue;
        }
        existingBatchNumbersLower.add(lowerNo);
      }

      seenInUpload.add(itemCode);
      const rowNote = raw.note?.trim() || 'First-Time Bulk Product Creation';

      if (productType === 'material') {
        const [insertedMat] = await tx
          .insert(materials)
          .values({
            code: itemCode,
            name: productName,
            unit: normalizedUnit,
            reorderLevel,
            active: true,
          })
          .returning();

        existingMaterialCodes.add(itemCode);
        materialCreatedCount += 1;

        let createdBatchId: string | null = null;
        let effectiveBatchNumber: string | null = null;

        if (openingQty > 0) {
          if (!stage1) {
            throw new DomainError(
              'Cannot create Stage 01 batch for new Raw Material because no active production stage is configured.'
            );
          }

          createdBatchId = `${batchPrefix}${String(nextBatchSeq).padStart(4, '0')}`;
          effectiveBatchNumber = customBatchNo || createdBatchId;
          nextBatchSeq += 1;
          createdBatchesCount += 1;

          await tx.insert(batches).values({
            id: createdBatchId,
            batchNumber: effectiveBatchNumber,
            materialId: insertedMat.id,
            currentStageId: stage1.id,
            quantity: openingQty,
            unit: normalizedUnit,
            supplierName: raw.supplierName?.trim() || null,
            invoiceNumber: raw.invoiceNumber?.trim() || null,
            invoiceDate: raw.invoiceDate?.trim() || null,
            note: rowNote,
            createdAt: now,
            createdBy: params.userId,
          });

          await tx.insert(batchStageHistory).values({
            batchId: createdBatchId,
            batchNumber: effectiveBatchNumber,
            stageId: stage1.id,
            qtyIn: null,
            qtyRejected: 0,
            qtyOut: null,
            rejectionReason: null,
            movedAt: now,
            movedBy: params.userId,
            supplierName: raw.supplierName?.trim() || null,
            invoiceNumber: raw.invoiceNumber?.trim() || null,
            invoiceDate: raw.invoiceDate?.trim() || null,
            note: rowNote,
          });

          await tx.insert(stockMovements).values({
            materialId: insertedMat.id,
            type: 'receipt',
            quantity: openingQty,
            unit: normalizedUnit,
            batchId: createdBatchId,
            isOpening: true,
            reason: 'Opening Stock',
            movementDate: params.movementDate,
            createdAt: now,
            userId: params.userId,
            note: rowNote,
          });

          if (reorderLevel > 0 && openingQty <= reorderLevel) {
            const alertOutcome = await evaluateReorderAlert(
              tx,
              insertedMat.id,
              params.userId
            );
            if (alertOutcome.alertTriggered) {
              reorderAlertCount += 1;
              if (alertOutcome.emailQueuedForDispatch) {
                queuedEmails.push({
                  entityType: 'material',
                  entityId: insertedMat.id,
                  ...alertOutcome.emailQueuedForDispatch,
                });
              }
            }
          }
        }

        createdItems.push({
          itemCode: insertedMat.code,
          productName: insertedMat.name,
          entityType: 'material',
          openingQty,
          unit: normalizedUnit,
          reorderLevel,
          batchId: createdBatchId,
          batchNumber: effectiveBatchNumber,
          destination:
            openingQty > 0
              ? `New Material + Stage 01 Batch`
              : 'New Material Catalog (Qty 0)',
        });
      } else {
        const [insertedPart] = await tx
          .insert(parts)
          .values({
            code: itemCode,
            name: productName,
            unit: normalizedUnit,
            reorderLevel,
            active: true,
          })
          .returning();

        existingPartCodes.add(itemCode);
        partCreatedCount += 1;

        if (openingQty > 0) {
          cutPartsInventoryCount += 1;
          await tx.insert(partStockMovements).values({
            partId: insertedPart.id,
            type: 'receipt',
            quantity: openingQty,
            batchId: null,
            isOpening: true,
            reason: 'Opening Stock',
            movementDate: params.movementDate,
            createdAt: now,
            userId: params.userId,
            note: rowNote,
          });

          if (reorderLevel > 0 && openingQty <= reorderLevel) {
            const alertOutcome = await evaluatePartReorderAlert(
              tx,
              insertedPart.id,
              params.userId
            );
            if (alertOutcome.alertTriggered) {
              reorderAlertCount += 1;
              if (alertOutcome.emailQueuedForDispatch) {
                queuedEmails.push({
                  entityType: 'part',
                  entityId: insertedPart.id,
                  ...alertOutcome.emailQueuedForDispatch,
                });
              }
            }
          }
        }

        createdItems.push({
          itemCode: insertedPart.code,
          productName: insertedPart.name,
          entityType: 'part',
          openingQty,
          unit: normalizedUnit,
          reorderLevel,
          batchId: null,
          batchNumber: null,
          destination:
            openingQty > 0
              ? 'New Cut Part + Cut Parts Inventory'
              : 'New Cut Part Catalog (Qty 0)',
        });
      }
    }

    await tx.insert(auditLog).values({
      userId: params.userId,
      action: 'BULK_CREATE_NEW_PRODUCTS',
      entity: 'catalog',
      entityId: `${createdItems.length} created`,
      details: JSON.stringify({
        createdCount: createdItems.length,
        materialCreatedCount,
        partCreatedCount,
        createdBatchesCount,
        cutPartsInventoryCount,
        skippedCount: skippedRows.length,
        skippedCodes: skippedRows.map((s) => s.itemCode),
      }),
      timestamp: now,
    });

    await finalizeIdempotencyKey(tx, idempotencyRecordId, {
      createdCount: createdItems.length,
    });

    return {
      createdCount: createdItems.length,
      materialCreatedCount,
      partCreatedCount,
      createdBatchesCount,
      cutPartsInventoryCount,
      createdItems,
      skippedRows,
      reorderAlertCount,
      queuedEmails,
    };
  });

  for (const email of txOutcome.queuedEmails) {
    const emailResult = await sendAlertEmail(
      email.recipients,
      email.subject,
      email.body
    );
    if (emailResult.sent) {
      await db
        .update(notifications)
        .set({ emailSent: true })
        .where(
          and(
            eq(notifications.entityType, email.entityType),
            eq(notifications.entityId, String(email.entityId)),
            eq(notifications.type, 'reorder_alert')
          )
        );
    }
  }

  return {
    createdCount: txOutcome.createdCount,
    materialCreatedCount: txOutcome.materialCreatedCount,
    partCreatedCount: txOutcome.partCreatedCount,
    createdBatchesCount: txOutcome.createdBatchesCount,
    cutPartsInventoryCount: txOutcome.cutPartsInventoryCount,
    createdItems: txOutcome.createdItems,
    skippedRows: txOutcome.skippedRows,
    reorderAlertCount: txOutcome.reorderAlertCount,
  };
}



