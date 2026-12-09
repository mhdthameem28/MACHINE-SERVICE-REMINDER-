import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Layers, Pencil, Settings, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canAdvanceBatch, canManageSettings } from '../lib/roles';
import { formatDateTime, formatNumber, formatWithUnit } from '../lib/format';
import { ColumnDef, DataTable } from '../components/DataTable';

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
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editingBatch, setEditingBatch] = useState<BatchRow | null>(null);
  const [batchNumberInput, setBatchNumberInput] = useState('');
  const [batchNumberNote, setBatchNumberNote] = useState('');
  const [savingBatchNumber, setSavingBatchNumber] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const res = await apiFetch<{ batches: BatchRow[]; activeStages: StageRow[] }>('/api/batches');
      setBatches(res.batches);
      setStages(res.activeStages);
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

  const filteredBatches = useMemo(() => {
    if (stageFilter === 'all') return batches;
    return batches.filter((b) => String(b.currentStageId) === stageFilter);
  }, [batches, stageFilter]);

  const userCanUpdateBatch = user ? canAdvanceBatch(user.role) : false;
  const userIsAdmin = user ? canManageSettings(user.role) : false;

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
        emptyDescription="Batches are created automatically when raw materials are received."
        emptyAction={
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <Layers className="w-4 h-4" />
            <span>Try switching stage filters above</span>
          </div>
        }
      />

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
