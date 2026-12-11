import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Layers,
  Package,
  Pencil,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canAdvanceBatch, canManageSettings } from '../lib/roles';
import {
  createIdempotencyKey,
  formatDateTime,
  formatNumber,
  formatWithUnit,
  todayInputValue,
} from '../lib/format';
import { ColumnDef, DataTable } from '../components/DataTable';
import type { MaterialStockRow } from './DashboardPage';

interface BatchRow {
  id: string;
  batchNumber: string | null;
  materialId: number;
  materialCode: string;
  materialName: string;
  materialUnit: string;
  currentStageId: number;
  stageName: string;
  stageSequence: number;
  quantity: number;
  partName: string | null;
  piecesQuantity: number | null;
  note: string | null;
  createdAt: string;
  createdBy: number;
  createdByName: string;
  createdByEmail: string;
}

interface StageRow {
  id: number;
  name: string;
  sequence: number;
  active: boolean;
}

interface BatchesPageProps {
  onOpenBatch: (batchId: string) => void;
  onManageStages?: () => void;
}

export const BatchesPage: React.FC<BatchesPageProps> = ({
  onOpenBatch,
  onManageStages,
}) => {
  const { user, apiFetch } = useAuth();
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [stages, setStages] = useState<StageRow[]>([]);
  const [materials, setMaterials] = useState<MaterialStockRow[]>([]);
  const [knownPartNames, setKnownPartNames] = useState<string[]>([]);
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [productSearch, setProductSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Batch Number modal state
  const [editingBatch, setEditingBatch] = useState<BatchRow | null>(null);
  const [batchNumberInput, setBatchNumberInput] = useState('');
  const [batchNumberNote, setBatchNumberNote] = useState('');
  const [savingBatchNumber, setSavingBatchNumber] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Issue to Production (Pooled Product Stock -> Laser Cutting) modal state
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueMaterialId, setIssueMaterialId] = useState('');
  const [issueQtyInput, setIssueQtyInput] = useState('');
  const [issuePartName, setIssuePartName] = useState('');
  const [issueBatchNumber, setIssueBatchNumber] = useState('');
  const [issueMovementDate, setIssueMovementDate] = useState(todayInputValue());
  const [issueSupplierName, setIssueSupplierName] = useState('');
  const [issueInvoiceNumber, setIssueInvoiceNumber] = useState('');
  const [issueInvoiceDate, setIssueInvoiceDate] = useState('');
  const [issueNote, setIssueNote] = useState('');
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  const issueSubmittingRef = useRef(false);
  const [issueIdempotencyKey, setIssueIdempotencyKey] = useState<string>(() =>
    createIdempotencyKey()
  );
  const [issueFeedback, setIssueFeedback] = useState<{
    message: string;
    batchId: string;
    batchLabel: string;
  } | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const res = await apiFetch<{
        batches: BatchRow[];
        activeStages: StageRow[];
        knownPartNames?: string[];
        materials?: MaterialStockRow[];
      }>('/api/batches');
      setBatches(res.batches);
      setStages(res.activeStages);
      setKnownPartNames(res.knownPartNames ?? []);
      setMaterials(res.materials ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load batches');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    setLoading(true);
    loadBatches();
  }, [loadBatches]);

  const openBatchNumberEditor = (row: BatchRow) => {
    setModalError(null);
    setBatchNumberInput(row.batchNumber?.trim() || row.id);
    setBatchNumberNote('');
    setEditingBatch(row);
  };

  const handleSaveBatchNumber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBatch) return;
    const trimmed = batchNumberInput.trim();
    if (!trimmed) {
      setModalError('Batch Number is required.');
      return;
    }
    if (trimmed.length > 100) {
      setModalError('Batch Number must be 100 characters or fewer.');
      return;
    }
    setSavingBatchNumber(true);
    setModalError(null);
    try {
      await apiFetch(`/api/batches/${encodeURIComponent(editingBatch.id)}/batch-number`, {
        method: 'PATCH',
        body: JSON.stringify({
          stageId: editingBatch.currentStageId,
          batchNumber: trimmed,
          note: batchNumberNote.trim() || undefined,
        }),
      });
      setEditingBatch(null);
      setBatchNumberNote('');
      await loadBatches();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to update batch number');
    } finally {
      setSavingBatchNumber(false);
    }
  };

  const openIssueModal = (preselectMaterialId?: number) => {
    const defaultMat =
      (preselectMaterialId
        ? materials.find((m) => m.id === preselectMaterialId)
        : undefined) ??
      materials.find((m) => m.currentStock > 0) ??
      materials[0];

    issueSubmittingRef.current = false;
    setIssueIdempotencyKey(createIdempotencyKey());
    setIssueError(null);
    setIssueMaterialId(defaultMat ? String(defaultMat.id) : '');
    setIssueQtyInput('');
    setIssuePartName('');
    setIssueBatchNumber('');
    setIssueMovementDate(todayInputValue());
    setIssueSupplierName('');
    setIssueInvoiceNumber('');
    setIssueInvoiceDate('');
    setIssueNote('');
    setIssueModalOpen(true);
  };

  const selectedIssueMaterial = useMemo(
    () => materials.find((m) => String(m.id) === issueMaterialId) ?? null,
    [materials, issueMaterialId]
  );

  const parsedIssueQty = Number(issueQtyInput);
  const validIssueQty =
    Boolean(selectedIssueMaterial) &&
    issueQtyInput.trim() !== '' &&
    Number.isFinite(parsedIssueQty) &&
    parsedIssueQty > 0 &&
    parsedIssueQty <= (selectedIssueMaterial?.currentStock ?? 0) + 1e-6;
  const remainingAfterIssue =
    selectedIssueMaterial && issueQtyInput.trim() !== '' && Number.isFinite(parsedIssueQty)
      ? Math.max(0, Number((selectedIssueMaterial.currentStock - parsedIssueQty).toFixed(4)))
      : null;

  const handleConfirmIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (issueSubmittingRef.current) return;
    setIssueError(null);

    if (!selectedIssueMaterial) {
      setIssueError('Please select a raw material.');
      return;
    }
    if (!Number.isFinite(parsedIssueQty) || parsedIssueQty <= 0) {
      setIssueError('Quantity to issue must be greater than zero.');
      return;
    }
    if (parsedIssueQty > selectedIssueMaterial.currentStock + 1e-6) {
      setIssueError(
        `Insufficient available stock for ${selectedIssueMaterial.code}. Available: ${formatWithUnit(
          selectedIssueMaterial.currentStock,
          selectedIssueMaterial.unit
        )}.`
      );
      return;
    }
    const trimmedPart = issuePartName.trim();
    if (!trimmedPart) {
      setIssueError('Please enter or select an Assigned Part Name.');
      return;
    }

    issueSubmittingRef.current = true;
    setIssuing(true);
    try {
      const res = await apiFetch<{
        batch: { id: string; batchNumber: string | null };
        toStage: { name: string };
        quantityIssued: number;
        currentStock: number;
        unit: string;
        reorderAlertTriggered: boolean;
      }>('/api/stock/issue', {
        method: 'POST',
        headers: {
          'Idempotency-Key': issueIdempotencyKey,
        },
        body: JSON.stringify({
          materialId: selectedIssueMaterial.id,
          quantityIssued: parsedIssueQty,
          unit: selectedIssueMaterial.unit,
          partName: trimmedPart,
          batchNumber: issueBatchNumber.trim() || undefined,
          supplierName: issueSupplierName.trim() || undefined,
          invoiceNumber: issueInvoiceNumber.trim() || undefined,
          invoiceDate: issueInvoiceDate.trim() || undefined,
          movementDate: issueMovementDate,
          note: issueNote.trim() || undefined,
          idempotencyKey: issueIdempotencyKey,
        }),
      });

      const batchLabel = res.batch.batchNumber?.trim() || res.batch.id;
      setIssueModalOpen(false);
      setIssueIdempotencyKey(createIdempotencyKey());
      setIssueFeedback({
        message: `Issued ${formatWithUnit(res.quantityIssued, res.unit)} of ${
          selectedIssueMaterial.code
        } to ${res.toStage.name} (${trimmedPart}) as ${batchLabel}. Remaining product stock: ${formatWithUnit(
          res.currentStock,
          res.unit
        )}${res.reorderAlertTriggered ? ' · Reorder alert triggered' : ''}.`,
        batchId: res.batch.id,
        batchLabel,
      });
      await loadBatches();
    } catch (err) {
      setIssueError(err instanceof Error ? err.message : 'Failed to issue material');
    } finally {
      issueSubmittingRef.current = false;
      setIssuing(false);
    }
  };

  const filteredMaterials = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return materials;
    return materials.filter(
      (m) =>
        m.code.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.unit.toLowerCase().includes(q)
    );
  }, [materials, productSearch]);

  const filteredBatches = useMemo(() => {
    if (stageFilter === 'all') return batches;
    return batches.filter((b) => String(b.currentStageId) === stageFilter);
  }, [batches, stageFilter]);

  const userCanUpdateBatch = user ? canAdvanceBatch(user.role) : false;
  const userIsAdmin = user ? canManageSettings(user.role) : false;
  const stage2Name = stages.find((s) => s.sequence === 2)?.name ?? 'Laser Cutting';

  const columns: ColumnDef<BatchRow>[] = [
    {
      key: 'id',
      label: 'Batch No. / ID',
      sortValue: (r) => r.batchNumber?.trim() || r.id,
      render: (r) => {
        const displayNo = r.batchNumber?.trim() || r.id;
        return (
          <div>
            <div className="font-mono text-xs font-semibold text-slate-900">{displayNo}</div>
            {displayNo !== r.id && (
              <div className="font-mono text-[11px] text-slate-500">ID: {r.id}</div>
            )}
          </div>
        );
      },
    },
    {
      key: 'materialName',
      label: 'Raw Material',
      render: (r) => (
        <div>
          <span className="font-mono text-xs text-slate-500 mr-1.5">{r.materialCode}</span>
          <span className="text-slate-900">{r.materialName}</span>
        </div>
      ),
    },
    {
      key: 'partName',
      label: 'Part Name',
      sortValue: (r) => r.partName ?? '',
      render: (r) =>
        r.partName ? (
          <span className="font-medium text-slate-900">{r.partName}</span>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        ),
    },
    {
      key: 'quantity',
      label: 'Raw Qty',
      numeric: true,
      render: (r) => formatWithUnit(r.quantity, r.materialUnit),
    },
    {
      key: 'piecesQuantity',
      label: 'Pieces',
      numeric: true,
      sortValue: (r) => r.piecesQuantity ?? 0,
      render: (r) =>
        r.piecesQuantity !== null ? (
          <span className="font-mono text-slate-900">{formatNumber(r.piecesQuantity)} pcs</span>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        ),
    },
    {
      key: 'stageSequence',
      label: 'Current Stage',
      render: (r) => (
        <span className="inline-flex items-center gap-1.5 text-slate-900 font-medium whitespace-nowrap">
          <span className="font-mono text-xs text-slate-500">
            {String(r.stageSequence).padStart(2, '0')}
          </span>
          <span>{r.stageName}</span>
        </span>
      ),
    },
    {
      key: 'createdByName',
      label: 'Created By',
      render: (r) => (
        <div>
          <div className="text-slate-800">{r.createdByName}</div>
          <div className="text-xs text-slate-500">{r.createdByEmail}</div>
        </div>
      ),
    },
    {
      key: 'createdAt',
      label: 'Created Date',
      render: (r) => (
        <span className="font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
          {formatDateTime(r.createdAt)}
        </span>
      ),
    },
    ...(userCanUpdateBatch
      ? [
          {
            key: 'actions',
            label: 'Actions',
            sortable: false,
            render: (r: BatchRow) => (
              <div
                className="flex items-center gap-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => openBatchNumberEditor(r)}
                  className="px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 inline-flex items-center gap-1 whitespace-nowrap"
                  title={`Update batch number for ${r.stageName}`}
                >
                  <Pencil className="w-3 h-3" />
                  <span>Batch No.</span>
                </button>
              </div>
            ),
          } as ColumnDef<BatchRow>,
        ]
      : []),
  ];

  if (loading) {
    return <div className="h-96 bg-white border border-slate-200 rounded-2xl shadow-sm animate-pulse" />;
  }

  if (error) {
    return (
      <div className="p-4 bg-white border border-red-200 rounded-2xl shadow-sm text-sm text-red-700">
        {error}
      </div>
    );
  }

  const stageSummaryText =
    stages.length > 0
      ? `Track each batch across active stages: ${stages
          .map((s) => `${String(s.sequence).padStart(2, '0')}. ${s.name}`)
          .join(' → ')}.`
      : 'Track each production batch across active workflow stages.';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Production Batches</h1>
          <p className="text-sm text-slate-500 mt-1">{stageSummaryText}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {userCanUpdateBatch && materials.length > 0 && (
            <button
              type="button"
              onClick={() => openIssueModal()}
              className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Issue to {stage2Name}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {userIsAdmin && onManageStages && (
            <button
              type="button"
              onClick={onManageStages}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:border-indigo-300 hover:text-indigo-700 hover:bg-indigo-50/50 shadow-sm inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Manage Stages</span>
            </button>
          )}
        </div>
      </div>

      {issueFeedback && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs font-medium text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{issueFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => onOpenBatch(issueFeedback.batchId)}
            className="px-3 py-1.5 bg-white border border-emerald-300 rounded-lg font-mono text-xs font-semibold text-emerald-800 hover:bg-emerald-100 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <span>Open {issueFeedback.batchLabel}</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Product Available Stock Summary (Single Unified Balance per Product) */}
      {materials.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-indigo-600 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Available Raw Material Stock (Product Balance)
                </h2>
                <p className="text-xs text-slate-500">
                  Live available stock per product ready to issue into {stage2Name}
                </p>
              </div>
            </div>

            {materials.length > 4 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Filter products..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 w-48 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filteredMaterials.map((m) => (
              <div
                key={m.id}
                className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-mono text-slate-500 truncate">{m.code}</div>
                  <div className="text-xs font-semibold text-slate-900 truncate" title={m.name}>
                    {m.name}
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span
                      className={`text-sm font-bold font-mono tabular-nums ${
                        m.currentStock <= 0
                          ? 'text-slate-400'
                          : m.isBelowReorder
                          ? 'text-rose-600'
                          : 'text-slate-900'
                      }`}
                    >
                      {formatWithUnit(m.currentStock, m.unit)}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      · Min {formatNumber(m.reorderLevel)}
                    </span>
                  </div>
                </div>

                {userCanUpdateBatch && m.currentStock > 0 && (
                  <button
                    type="button"
                    onClick={() => openIssueModal(m.id)}
                    className="px-2.5 py-1.5 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 rounded-lg hover:bg-indigo-50 whitespace-nowrap shrink-0 transition-colors"
                  >
                    Issue
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Dynamic stage filter tabs driven from stages table */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl shadow-sm w-fit">
        <button
          type="button"
          onClick={() => setStageFilter('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
            stageFilter === 'all'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          All Stages ({batches.length})
        </button>
        {stages.map((st) => {
          const count = batches.filter((b) => b.currentStageId === st.id).length;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setStageFilter(String(st.id))}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                stageFilter === String(st.id)
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {String(st.sequence).padStart(2, '0')}. {st.name} ({count})
            </button>
          );
        })}
      </div>

      <DataTable
        data={filteredBatches}
        columns={columns}
        keyField={(r) => r.id}
        searchPlaceholder="Search by Batch No., ID, raw material, part name, or creator..."
        searchFilter={(r, q) =>
          r.id.toLowerCase().includes(q) ||
          (r.batchNumber ?? '').toLowerCase().includes(q) ||
          r.materialCode.toLowerCase().includes(q) ||
          r.materialName.toLowerCase().includes(q) ||
          (r.partName ?? '').toLowerCase().includes(q) ||
          r.createdByName.toLowerCase().includes(q)
        }
        onRowClick={(r) => onOpenBatch(r.id)}
        emptyTitle="No batches match this view"
        emptyDescription="Batches are created when raw materials are received or issued to production."
        emptyAction={
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <Layers className="w-4 h-4" />
            <span>Try switching stage filters above</span>
          </div>
        }
      />

      {/* Issue Material to Laser Cutting Modal */}
      {issueModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => !issuing && setIssueModalOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold tracking-tight text-slate-900">
                  Issue Product Stock to {stage2Name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Issues from total available product stock (FIFO across receipt lots first) into one {stage2Name} batch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !issuing && setIssueModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmIssue} noValidate className="p-6 space-y-4 overflow-y-auto">
              {issueError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-800">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{issueError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Product (Raw Material) <span className="text-red-600">*</span>
                </label>
                <select
                  value={issueMaterialId}
                  onChange={(e) => {
                    setIssueMaterialId(e.target.value);
                    setIssueQtyInput('');
                  }}
                  required
                  className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                >
                  {materials.map((m) => (
                    <option key={m.id} value={m.id} disabled={m.currentStock <= 0}>
                      {m.code} — {m.name} (Available: {formatWithUnit(m.currentStock, m.unit)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-xs font-medium text-slate-600">
                      Quantity to Issue {selectedIssueMaterial ? `(${selectedIssueMaterial.unit})` : ''}{' '}
                      <span className="text-red-600">*</span>
                    </label>
                    {selectedIssueMaterial && selectedIssueMaterial.currentStock > 0 && (
                      <button
                        type="button"
                        onClick={() => setIssueQtyInput(String(selectedIssueMaterial.currentStock))}
                        className="text-[11px] font-medium text-indigo-600 hover:text-indigo-700"
                      >
                        Use all ({formatWithUnit(selectedIssueMaterial.currentStock, selectedIssueMaterial.unit)})
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    min="0.0001"
                    max={selectedIssueMaterial?.currentStock ?? undefined}
                    step="any"
                    value={issueQtyInput}
                    onChange={(e) => setIssueQtyInput(e.target.value)}
                    placeholder="0.00"
                    required
                    autoFocus
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Issue Date
                  </label>
                  <input
                    type="date"
                    value={issueMovementDate}
                    onChange={(e) => setIssueMovementDate(e.target.value)}
                    required
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
              </div>

              {selectedIssueMaterial && (
                <div
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 text-xs ${
                    issueQtyInput.trim() !== '' && !validIssueQty
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <div>
                    <div className="font-semibold">
                      {issueQtyInput.trim() !== '' && !validIssueQty
                        ? 'Exceeds Available Product Stock'
                        : 'Remaining Product Available Stock'}
                    </div>
                    <div className="text-[11px] opacity-85 mt-0.5">
                      Current available: {formatWithUnit(selectedIssueMaterial.currentStock, selectedIssueMaterial.unit)}
                    </div>
                  </div>
                  <div className="text-base font-bold font-mono tabular-nums shrink-0">
                    {validIssueQty && remainingAfterIssue !== null
                      ? formatWithUnit(remainingAfterIssue, selectedIssueMaterial.unit)
                      : '—'}
                  </div>
                </div>
              )}

              {knownPartNames.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Select Previously Used Part Name (optional)
                  </label>
                  <select
                    value={knownPartNames.includes(issuePartName) ? issuePartName : ''}
                    onChange={(e) => {
                      if (e.target.value) setIssuePartName(e.target.value);
                    }}
                    className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  >
                    <option value="">-- Choose an existing part or enter below --</option>
                    {knownPartNames.map((pn) => (
                      <option key={pn} value={pn}>
                        {pn}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Assigned Part Name <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="text"
                    value={issuePartName}
                    onChange={(e) => setIssuePartName(e.target.value)}
                    placeholder="e.g., Clavicle Plate 12H"
                    required
                    className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Batch Number (optional)
                  </label>
                  <input
                    type="text"
                    value={issueBatchNumber}
                    onChange={(e) => setIssueBatchNumber(e.target.value)}
                    maxLength={100}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3.5 py-2.5 text-sm font-mono font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-3">
                <div className="text-xs font-semibold text-slate-700">
                  Optional Supplier &amp; Note Overrides
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    value={issueSupplierName}
                    onChange={(e) => setIssueSupplierName(e.target.value)}
                    placeholder="Supplier (auto from lot)"
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  <input
                    type="text"
                    value={issueInvoiceNumber}
                    onChange={(e) => setIssueInvoiceNumber(e.target.value)}
                    placeholder="Invoice No."
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  <input
                    type="date"
                    value={issueInvoiceDate}
                    onChange={(e) => setIssueInvoiceDate(e.target.value)}
                    aria-label="Invoice Date"
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
                <input
                  type="text"
                  value={issueNote}
                  onChange={(e) => setIssueNote(e.target.value)}
                  placeholder="Optional production remarks or job order reference"
                  className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIssueModalOpen(false)}
                  disabled={issuing}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={issuing || !validIssueQty || !issuePartName.trim()}
                  className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-50 inline-flex items-center gap-1.5 transition-colors"
                >
                  <span>{issuing ? 'Issuing...' : `Issue to ${stage2Name}`}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingBatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => !savingBatchNumber && setEditingBatch(null)}
        >
          <div
            className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-slate-500">
                  Stage {String(editingBatch.stageSequence).padStart(2, '0')}. {editingBatch.stageName} ·{' '}
                  {editingBatch.id}
                </div>
                <h3 className="text-base font-bold tracking-tight text-slate-900">
                  Update Batch Number
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !savingBatchNumber && setEditingBatch(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveBatchNumber} className="p-6 space-y-4">
              {modalError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2 text-xs text-red-800">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{modalError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Batch Number for {editingBatch.stageName} <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  value={batchNumberInput}
                  onChange={(e) => setBatchNumberInput(e.target.value)}
                  maxLength={100}
                  required
                  autoFocus
                  placeholder="Enter batch number"
                  className="w-full px-3.5 py-2.5 text-sm font-mono font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Update Note (optional)
                </label>
                <input
                  type="text"
                  value={batchNumberNote}
                  onChange={(e) => setBatchNumberNote(e.target.value)}
                  placeholder="Optional reason or operator note"
                  className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setEditingBatch(null)}
                  disabled={savingBatchNumber}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingBatchNumber || !batchNumberInput.trim()}
                  className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-50 transition-colors"
                >
                  {savingBatchNumber ? 'Saving...' : 'Save Batch Number'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
