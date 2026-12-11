import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, History, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  createIdempotencyKey,
  formatDate,
  formatDateTime,
  formatNumber,
  formatWithUnit,
  todayInputValue,
} from '../lib/format';
import { MaterialStockRow } from './DashboardPage';

const ADJUSTMENT_REASONS = [
  'Physical Count Correction',
  'Material Damage',
  'Scrap / Offcut Loss',
  'Supplier Return',
  'Quality Rejection',
  'Other',
];

interface StockAdjustmentHistoryRow {
  id: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  unit: string;
  previousStock: number;
  quantity: number;
  newStock: number;
  reason: string;
  note: string | null;
  movementDate: string;
  createdAt: string;
  userId: number;
  userName: string;
  userEmail: string;
}

export const StockAdjustmentPage: React.FC = () => {
  const { apiFetch } = useAuth();
  const [materials, setMaterials] = useState<MaterialStockRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [history, setHistory] = useState<StockAdjustmentHistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyMaterialFilter, setHistoryMaterialFilter] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState('');

  const [materialId, setMaterialId] = useState('');
  const [direction, setDirection] = useState<'decrease' | 'increase'>('decrease');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState(ADJUSTMENT_REASONS[0]);
  const [customReason, setCustomReason] = useState('');
  const [movementDate, setMovementDate] = useState(todayInputValue());
  const [note, setNote] = useState('');

  const submittingRef = useRef(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadMaterials = useCallback(async () => {
    try {
      const res = await apiFetch<{ materials: MaterialStockRow[] }>('/api/materials');
      setMaterials(res.materials);
      setMaterialId((prev) =>
        prev || (res.materials.length > 0 ? String(res.materials[0].id) : '')
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load materials');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const res = await apiFetch<{ adjustments: StockAdjustmentHistoryRow[] }>(
        '/api/stock/adjustments?limit=150'
      );
      setHistory(res.adjustments ?? []);
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Failed to load stock adjustment history'
      );
    } finally {
      setLoadingHistory(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    setLoading(true);
    loadMaterials();
    loadHistory();
  }, [loadMaterials, loadHistory]);

  const selectedMaterial = materials.find((m) => String(m.id) === materialId) ?? null;
  const parsedAmt = Number(amount);
  const signedQty =
    Number.isFinite(parsedAmt) && parsedAmt > 0
      ? direction === 'decrease'
        ? -parsedAmt
        : parsedAmt
      : 0;
  const projectedStock = selectedMaterial
    ? Number((selectedMaterial.currentStock + signedQty).toFixed(4))
    : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    setSuccessMsg(null);

    if (!selectedMaterial) {
      setError('Please select a material.');
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setError('Adjustment amount must be greater than zero.');
      return;
    }
    if (projectedStock < 0) {
      setError(
        `Adjustment would make stock negative (${formatWithUnit(projectedStock, selectedMaterial.unit)}).`
      );
      return;
    }

    const finalReason = reason === 'Other' ? customReason.trim() : reason;
    if (!finalReason) {
      setError('Please provide an adjustment reason.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        previousStock: number;
        currentStock: number;
        reorderAlertTriggered: boolean;
      }>('/api/stock/adjust', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          materialId: selectedMaterial.id,
          quantity: signedQty,
          reason: finalReason,
          movementDate,
          note: note.trim() || undefined,
          idempotencyKey,
        }),
      });

      setSuccessMsg(
        `Product stock adjusted for ${selectedMaterial.code}: ${formatWithUnit(
          res.previousStock,
          selectedMaterial.unit
        )} → ${formatWithUnit(res.currentStock, selectedMaterial.unit)} (product ledger updated${
          res.reorderAlertTriggered ? ', reorder alert dispatched' : ''
        }).`
      );
      setAmount('');
      setNote('');
      setCustomReason('');
      setIdempotencyKey(createIdempotencyKey());
      await Promise.all([loadMaterials(), loadHistory()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record adjustment');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter((row) => {
      if (
        historyMaterialFilter !== 'all' &&
        String(row.materialId) !== historyMaterialFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        row.materialCode.toLowerCase().includes(q) ||
        row.materialName.toLowerCase().includes(q) ||
        row.reason.toLowerCase().includes(q) ||
        (row.note ?? '').toLowerCase().includes(q) ||
        row.userName.toLowerCase().includes(q) ||
        row.userEmail.toLowerCase().includes(q)
      );
    });
  }, [history, historyMaterialFilter, historySearch]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="max-w-3xl h-80 bg-white border border-slate-200 rounded-2xl shadow-sm animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-2xl shadow-sm animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Stock Adjustment</h1>
          <p className="text-sm text-slate-500 mt-1">
            Adjust product-level available stock up or down with an audited reason. Adjustments update the product ledger directly without creating separate batches.
          </p>
        </div>

        {successMsg && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center gap-2 text-xs font-medium text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex items-start gap-2 text-xs text-red-800">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          noValidate
          className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 space-y-5"
        >
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Product (Raw Material)
            </label>
            <select
              value={materialId}
              onChange={(e) => setMaterialId(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
            >
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} — {m.name} (Available: {formatWithUnit(m.currentStock, m.unit)})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Direction
              </label>
              <div className="flex p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setDirection('decrease')}
                  className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors ${
                    direction === 'decrease'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Deduct (−)
                </button>
                <button
                  type="button"
                  onClick={() => setDirection('increase')}
                  className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors ${
                    direction === 'increase'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Add (+)
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Quantity {selectedMaterial ? `(${selectedMaterial.unit})` : ''}
              </label>
              <input
                type="number"
                step="any"
                min="0.0001"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                required
                className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Adjustment Date
              </label>
              <input
                type="date"
                value={movementDate}
                onChange={(e) => setMovementDate(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              />
            </div>
          </div>

          {selectedMaterial && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-4 text-xs font-mono tabular-nums">
              <span className="text-slate-600">
                Current Available Stock:{' '}
                {formatWithUnit(selectedMaterial.currentStock, selectedMaterial.unit)}
              </span>
              <span
                className={`font-semibold ${
                  projectedStock < 0
                    ? 'text-red-700'
                    : projectedStock <= selectedMaterial.reorderLevel
                    ? 'text-amber-700'
                    : 'text-slate-900'
                }`}
              >
                New Product Balance: {formatWithUnit(projectedStock, selectedMaterial.unit)}
              </span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Reason
            </label>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
            >
              {ADJUSTMENT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          {reason === 'Other' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Specify Reason
              </label>
              <input
                type="text"
                value={customReason}
                onChange={(e) => setCustomReason(e.target.value)}
                required
                placeholder="Enter adjustment reason"
                className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Notes (optional)
            </label>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Audit count sheet reference, damage details, etc."
              className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
            />
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={submitting || !selectedMaterial}
              className="px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {submitting ? 'Saving Adjustment...' : 'Record Adjustment'}
            </button>
          </div>
        </form>
      </div>

      {/* Adjustment Audit History */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-slate-500 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Stock Adjustment History
              </h2>
              <p className="text-xs text-slate-500">
                Product-level adjustment audit trail showing date, quantity, reason, and user
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={historyMaterialFilter}
              onChange={(e) => setHistoryMaterialFilter(e.target.value)}
              aria-label="Filter history by material"
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            >
              <option value="all">All Products</option>
              {materials.map((m) => (
                <option key={m.id} value={String(m.id)}>
                  {m.code} — {m.name}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search reason, user, or product..."
                className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 w-56 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>
          </div>
        </div>

        {loadingHistory ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-9 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : historyError ? (
          <div className="p-5 flex items-center justify-between gap-3 text-xs text-red-700 bg-red-50/60">
            <span>{historyError}</span>
            <button
              type="button"
              onClick={loadHistory}
              className="px-3 py-1.5 bg-white border border-red-200 rounded-md font-medium text-red-800 hover:bg-red-50 whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        ) : filteredHistory.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            {history.length === 0
              ? 'No stock adjustments recorded yet.'
              : 'No adjustments match the selected filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">Previous</th>
                  <th className="px-4 py-3 text-right">Adjustment</th>
                  <th className="px-4 py-3 text-right">New Balance</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Adjusted By</th>
                  <th className="px-4 py-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredHistory.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono tabular-nums font-medium text-slate-900">
                        {formatDate(row.movementDate)}
                      </div>
                      <div className="font-mono tabular-nums text-[11px] text-slate-400">
                        {formatDateTime(row.createdAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-slate-500 mr-1.5">{row.materialCode}</span>
                      <span className="font-medium text-slate-900">{row.materialName}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatWithUnit(row.previousStock, row.unit)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                      <span
                        className={
                          row.quantity >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }
                      >
                        {row.quantity >= 0 ? '+' : '−'}
                        {formatNumber(Math.abs(row.quantity))} {row.unit}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatWithUnit(row.newStock, row.unit)}
                    </td>
                    <td className="px-4 py-3 text-slate-800 font-medium">{row.reason}</td>
                    <td className="px-4 py-3">
                      <div className="text-slate-900">{row.userName}</div>
                      <div className="text-[11px] text-slate-500">{row.userEmail}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-600 max-w-xs">
                      {row.note || <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
