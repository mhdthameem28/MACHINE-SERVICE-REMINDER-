import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Info,
  RotateCcw,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canManageSettings } from '../lib/roles';
import {
  createIdempotencyKey,
  formatNumber,
  formatWithUnit,
  todayInputValue,
} from '../lib/format';
import { MATERIAL_UNITS, normalizeMaterialUnit } from '../lib/units';
import type { MaterialStockRow, PartStockRow } from './DashboardPage';

export interface BulkStockUpdateResponse {
  movementType: 'receipt' | 'adjustment';
  updatedCount: number;
  materialUpdatedCount: number;
  partUpdatedCount: number;
  createdBatchesCount?: number;
  updatedItems: {
    itemCode: string;
    productName: string;
    entityType: 'material' | 'part';
    quantity: number;
    unit: string;
    newStock: number;
    batchId: string | null;
    batchNumber?: string | null;
  }[];
  skippedRows: {
    rowNumber: number;
    itemCode: string;
    reason: string;
  }[];
  reorderAlertCount: number;
}

export interface BulkNewProductResponse {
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

type UploadMode = 'receipt' | 'adjustment' | 'new-products';

interface ParsedStockRow {
  rowNumber: number;
  itemCode: string;
  quantity: number | null;
  rawQuantity: string;
  unit?: string;
  batchNumber?: string;
  partName?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  note?: string;
  matchedType: 'material' | 'part' | null;
  matchedName: string | null;
  matchedCurrentStock: number | null;
  matchedDefaultUnit: string | null;
  status: 'ready' | 'not_found' | 'invalid';
  reason?: string;
}

interface ParsedNewProductRow {
  rowNumber: number;
  itemCode: string;
  productName: string;
  rawProductType: string;
  productType: 'material' | 'part' | null;
  rawUnit: string;
  unit: string | null;
  reorderLevel: number;
  openingQty: number;
  batchNumber?: string;
  supplierName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  note?: string;
  status: 'ready' | 'exists' | 'duplicate' | 'invalid';
  reason?: string;
}

interface BulkStockUpdatePageProps {
  onOpenBatch?: (batchId: string) => void;
  onNavigate?: (page: string) => void;
}

function normalizeHeaderKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function pickField(row: Record<string, unknown>, aliases: string[]): unknown {
  for (const [k, v] of Object.entries(row)) {
    if (aliases.includes(normalizeHeaderKey(k))) {
      return v;
    }
  }
  return undefined;
}

function parseProductType(
  rawVal: unknown,
  defaultType: 'material' | 'part'
): 'material' | 'part' | null {
  const cleaned = String(rawVal ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (!cleaned) return defaultType;
  if (
    ['rawmaterial', 'rawmaterials', 'raw', 'material', 'materials', 'rm', 'sheet', 'sheets', 'rod', 'rods'].includes(
      cleaned
    )
  ) {
    return 'material';
  }
  if (
    ['cutpart', 'cutparts', 'cutpiece', 'cutpieces', 'part', 'parts', 'plate', 'plates', 'implant', 'finished'].includes(
      cleaned
    )
  ) {
    return 'part';
  }
  return null;
}

export const BulkStockUpdatePage: React.FC<BulkStockUpdatePageProps> = ({
  onOpenBatch,
  onNavigate,
}) => {
  const { user, apiFetch } = useAuth();
  const userIsAdmin = user ? canManageSettings(user.role) : false;

  const [materials, setMaterials] = useState<MaterialStockRow[]>([]);
  const [parts, setParts] = useState<PartStockRow[]>([]);
  const [loadingItems, setLoadingItems] = useState(true);

  const [uploadMode, setUploadMode] = useState<UploadMode>('receipt');
  const [defaultNewProductType, setDefaultNewProductType] = useState<'part' | 'material'>('part');
  const [movementDate, setMovementDate] = useState(todayInputValue());
  const [fileName, setFileName] = useState<string | null>(null);
  const [rawJsonRows, setRawJsonRows] = useState<Record<string, unknown>[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<BulkStockUpdateResponse | null>(null);
  const [newProductResult, setNewProductResult] = useState<BulkNewProductResponse | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoadingItems(true);
    try {
      const [matRes, partRes] = await Promise.all([
        apiFetch<{ materials: MaterialStockRow[] }>('/api/materials'),
        apiFetch<{ parts: PartStockRow[] }>('/api/parts'),
      ]);
      setMaterials(matRes.materials ?? []);
      setParts(partRes.parts ?? []);
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : 'Failed to load materials and parts catalog'
      );
    } finally {
      setLoadingItems(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const materialMap = useMemo(
    () => new Map(materials.map((m) => [m.code.trim().toUpperCase(), m])),
    [materials]
  );

  const partMap = useMemo(
    () => new Map(parts.map((p) => [p.code.trim().toUpperCase(), p])),
    [parts]
  );

  const parsedStockRows = useMemo<ParsedStockRow[]>(() => {
    if (uploadMode === 'new-products' || rawJsonRows.length === 0) return [];
    return rawJsonRows.map((raw, idx) => {
      const rowNumber = idx + 1;
      const codeRaw = pickField(raw, ['itemcode', 'code', 'sku', 'materialcode', 'partcode']);
      const qtyRaw = pickField(raw, [
        'quantity',
        'qty',
        'amount',
        'stock',
        'openingstock',
        'openingqty',
        'qtyopeningstock',
        'qtyopening',
      ]);
      const unitRaw = pickField(raw, ['unit', 'uom', 'unitofmeasure']);
      const batchNoRaw = pickField(raw, ['batchnumber', 'batchno', 'batch', 'lotnumber', 'lotno']);
      const partNameRaw = pickField(raw, ['partname', 'cutpart']);
      const supplierRaw = pickField(raw, ['supplier', 'suppliername']);
      const invoiceNoRaw = pickField(raw, ['invoicenumber', 'invoiceno', 'invoice']);
      const invoiceDateRaw = pickField(raw, ['invoicedate']);
      const noteRaw = pickField(raw, ['note', 'notes', 'remarks']);

      const itemCode = String(codeRaw ?? '').trim().toUpperCase();
      const rawQtyStr = String(qtyRaw ?? '').trim();
      const parsedQty = rawQtyStr === '' ? NaN : Number(qtyRaw);
      const unit = String(unitRaw ?? '').trim() || undefined;
      const batchNumber = String(batchNoRaw ?? '').trim() || undefined;
      const partName = String(partNameRaw ?? '').trim() || undefined;
      const supplierName = String(supplierRaw ?? '').trim() || undefined;
      const invoiceNumber = String(invoiceNoRaw ?? '').trim() || undefined;
      const invoiceDate = String(invoiceDateRaw ?? '').trim() || undefined;
      const note = String(noteRaw ?? '').trim() || undefined;

      const matchedMat = itemCode ? materialMap.get(itemCode) : undefined;
      const matchedPart = itemCode && !matchedMat ? partMap.get(itemCode) : undefined;

      const matchedType: 'material' | 'part' | null = matchedMat
        ? 'material'
        : matchedPart
        ? 'part'
        : null;
      const matchedName = matchedMat?.name ?? matchedPart?.name ?? null;
      const matchedCurrentStock =
        matchedMat?.currentStock ?? matchedPart?.currentStock ?? null;
      const matchedDefaultUnit = matchedMat?.unit ?? matchedPart?.unit ?? null;

      if (!itemCode) {
        return {
          rowNumber,
          itemCode: '',
          quantity: Number.isFinite(parsedQty) ? parsedQty : null,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType: null,
          matchedName: null,
          matchedCurrentStock: null,
          matchedDefaultUnit: null,
          status: 'invalid',
          reason: 'Missing Item Code',
        };
      }

      if (!matchedType) {
        return {
          rowNumber,
          itemCode,
          quantity: Number.isFinite(parsedQty) ? parsedQty : null,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType: null,
          matchedName: null,
          matchedCurrentStock: null,
          matchedDefaultUnit: null,
          status: 'not_found',
          reason: userIsAdmin
            ? 'Not in catalog — switch to "New Products (Create)" to add new items'
            : 'Item Code not found in system (will be skipped)',
        };
      }

      if (!Number.isFinite(parsedQty)) {
        return {
          rowNumber,
          itemCode,
          quantity: null,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType,
          matchedName,
          matchedCurrentStock,
          matchedDefaultUnit,
          status: 'invalid',
          reason: 'Invalid Quantity',
        };
      }

      if (uploadMode === 'receipt' && parsedQty <= 0) {
        return {
          rowNumber,
          itemCode,
          quantity: parsedQty,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType,
          matchedName,
          matchedCurrentStock,
          matchedDefaultUnit,
          status: 'invalid',
          reason: 'Receipt quantity must be > 0',
        };
      }

      if (uploadMode === 'adjustment' && parsedQty === 0) {
        return {
          rowNumber,
          itemCode,
          quantity: parsedQty,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType,
          matchedName,
          matchedCurrentStock,
          matchedDefaultUnit,
          status: 'invalid',
          reason: 'Adjustment quantity cannot be 0',
        };
      }

      if (
        uploadMode === 'adjustment' &&
        matchedCurrentStock !== null &&
        Number((matchedCurrentStock + parsedQty).toFixed(4)) < 0
      ) {
        return {
          rowNumber,
          itemCode,
          quantity: parsedQty,
          rawQuantity: rawQtyStr,
          unit,
          batchNumber,
          partName,
          supplierName,
          invoiceNumber,
          invoiceDate,
          note,
          matchedType,
          matchedName,
          matchedCurrentStock,
          matchedDefaultUnit,
          status: 'invalid',
          reason: `Would drop stock below 0 (current: ${formatNumber(matchedCurrentStock)})`,
        };
      }

      return {
        rowNumber,
        itemCode,
        quantity: parsedQty,
        rawQuantity: rawQtyStr,
        unit,
        batchNumber,
        partName,
        supplierName,
        invoiceNumber,
        invoiceDate,
        note,
        matchedType,
        matchedName,
        matchedCurrentStock,
        matchedDefaultUnit,
        status: 'ready',
      };
    });
  }, [rawJsonRows, materialMap, partMap, uploadMode, userIsAdmin]);

  const parsedNewProductRows = useMemo<ParsedNewProductRow[]>(() => {
    if (uploadMode !== 'new-products' || rawJsonRows.length === 0) return [];
    const seenInFile = new Set<string>();

    return rawJsonRows.map((raw, idx) => {
      const rowNumber = idx + 1;
      const codeRaw = pickField(raw, ['itemcode', 'code', 'sku', 'materialcode', 'partcode']);
      const nameRaw = pickField(raw, [
        'productname',
        'itemname',
        'name',
        'materialname',
        'partname',
        'description',
      ]);
      const typeRaw = pickField(raw, ['producttype', 'type', 'category', 'entitytype', 'kind']);
      const unitRaw = pickField(raw, ['unit', 'uom', 'unitofmeasure']);
      const reorderRaw = pickField(raw, ['reorderlevel', 'reorder', 'minstock', 'threshold']);
      const qtyRaw = pickField(raw, [
        'openingqty',
        'openingstock',
        'qty',
        'quantity',
        'stock',
        'amount',
        'qtyopeningstock',
        'qtyopening',
      ]);
      const batchNoRaw = pickField(raw, ['batchnumber', 'batchno', 'batch', 'lotnumber', 'lotno']);
      const supplierRaw = pickField(raw, ['supplier', 'suppliername']);
      const invoiceNoRaw = pickField(raw, ['invoicenumber', 'invoiceno', 'invoice']);
      const invoiceDateRaw = pickField(raw, ['invoicedate']);
      const noteRaw = pickField(raw, ['note', 'notes', 'remarks']);

      const itemCode = String(codeRaw ?? '').trim().toUpperCase();
      const productName = String(nameRaw ?? '').trim();
      const rawProductType = String(typeRaw ?? '').trim();
      const productType = parseProductType(typeRaw, defaultNewProductType);
      const rawUnitStr =
        String(unitRaw ?? '').trim() || (productType === 'material' ? 'kg' : 'qty');
      const normalizedUnit = normalizeMaterialUnit(rawUnitStr);
      const reorderLevel =
        reorderRaw === '' || reorderRaw === null || reorderRaw === undefined
          ? 0
          : Number(reorderRaw);
      const openingQty =
        qtyRaw === '' || qtyRaw === null || qtyRaw === undefined ? 0 : Number(qtyRaw);
      const batchNumber = String(batchNoRaw ?? '').trim() || undefined;
      const supplierName = String(supplierRaw ?? '').trim() || undefined;
      const invoiceNumber = String(invoiceNoRaw ?? '').trim() || undefined;
      const invoiceDate = String(invoiceDateRaw ?? '').trim() || undefined;
      const note = String(noteRaw ?? '').trim() || undefined;

      const base = {
        rowNumber,
        itemCode,
        productName,
        rawProductType,
        productType,
        rawUnit: rawUnitStr,
        unit: normalizedUnit,
        reorderLevel: Number.isFinite(reorderLevel) ? reorderLevel : 0,
        openingQty: Number.isFinite(openingQty) ? openingQty : 0,
        batchNumber,
        supplierName,
        invoiceNumber,
        invoiceDate,
        note,
      };

      if (!itemCode) {
        return { ...base, status: 'invalid', reason: 'Missing Item Code' };
      }
      if (!productName) {
        return { ...base, status: 'invalid', reason: 'Missing Product Name' };
      }
      if (!productType) {
        return {
          ...base,
          status: 'invalid',
          reason: `Unknown Product Type "${rawProductType}" (use Raw Material or Cut Part)`,
        };
      }
      if (!normalizedUnit) {
        return {
          ...base,
          status: 'invalid',
          reason: `Unsupported unit "${rawUnitStr}" (allowed: ${MATERIAL_UNITS.join(', ')})`,
        };
      }
      if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
        return { ...base, status: 'invalid', reason: 'Reorder Level must be >= 0' };
      }
      if (!Number.isFinite(openingQty) || openingQty < 0) {
        return { ...base, status: 'invalid', reason: 'Opening Qty must be >= 0' };
      }
      if (seenInFile.has(itemCode)) {
        return { ...base, status: 'duplicate', reason: 'Duplicate Item Code in file' };
      }
      seenInFile.add(itemCode);

      if (materialMap.has(itemCode)) {
        return {
          ...base,
          status: 'exists',
          reason: 'Already exists in Raw Materials (will skip)',
        };
      }
      if (partMap.has(itemCode)) {
        return {
          ...base,
          status: 'exists',
          reason: 'Already exists in Parts Master (will skip)',
        };
      }

      return { ...base, status: 'ready' };
    });
  }, [rawJsonRows, uploadMode, defaultNewProductType, materialMap, partMap]);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setParseError(null);
    setSubmitResult(null);
    setNewProductResult(null);
    setIdempotencyKey(createIdempotencyKey());
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName) {
        setParseError('The uploaded file contains no worksheets.');
        setRawJsonRows([]);
        return;
      }

      const sheet = wb.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
      });

      if (rows.length === 0) {
        setParseError('No data rows found in the uploaded file.');
        setRawJsonRows([]);
        return;
      }

      setRawJsonRows(rows);
    } catch {
      setParseError('Could not read this file. Please upload a valid .csv or .xlsx file.');
      setRawJsonRows([]);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      handleFileChange(droppedFile);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const downloadTemplate = (format: 'csv' | 'xlsx') => {
    let templateRows: (string | number)[][] = [];
    let sheetName = 'Bulk Stock Update';
    let baseFileName = 'bulk-stock-update-template';

    if (uploadMode === 'new-products') {
      sheetName = 'New Products';
      baseFileName = 'bulk-new-products-template';
      templateRows = [
        [
          'Item Code',
          'Product Name',
          'Product Type',
          'Unit',
          'Reorder Level',
          'Opening Qty',
          'Batch Number',
        ],
        [
          'MAT-TI-3MM',
          'Titanium Grade 5 Sheet (3mm)',
          'Raw Material',
          'sheets',
          10,
          25,
          'TI-LOT-001',
        ],
        [
          'PART-CLAV-L12',
          'Clavicle Superior Lateral Plate Left 1-12 Hole',
          'Cut Part',
          'qty',
          20,
          50,
          '',
        ],
        [
          'PART-RAD-D06',
          'Distal Radius Volar Locking Plate 6 Hole',
          'Cut Part',
          'qty',
          15,
          0,
          '',
        ],
      ];
    } else {
      templateRows = [['Item Code', 'Quantity']];
      const sampleMaterials = materials.slice(0, 2);
      const sampleParts = parts.slice(0, 2);

      if (sampleMaterials.length > 0 || sampleParts.length > 0) {
        for (const m of sampleMaterials) {
          templateRows.push([m.code, 25]);
        }
        for (const p of sampleParts) {
          templateRows.push([p.code, 50]);
        }
      } else {
        templateRows.push(['MAT-SS304', 100], ['PRT-001', 50]);
      }
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(templateRows);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    if (format === 'csv') {
      const csv = XLSX.utils.sheet_to_csv(ws);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseFileName}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } else {
      XLSX.writeFile(wb, `${baseFileName}.xlsx`);
    }
  };

  const resetUpload = () => {
    setFileName(null);
    setRawJsonRows([]);
    setParseError(null);
    setSubmitResult(null);
    setNewProductResult(null);
    setIdempotencyKey(createIdempotencyKey());
  };

  const switchMode = (nextMode: UploadMode) => {
    setUploadMode(nextMode);
    setParseError(null);
    setSubmitResult(null);
    setNewProductResult(null);
    setIdempotencyKey(createIdempotencyKey());
  };

  const readyStockRows = parsedStockRows.filter((r) => r.status === 'ready');
  const notFoundStockRows = parsedStockRows.filter((r) => r.status === 'not_found');
  const invalidStockRows = parsedStockRows.filter((r) => r.status === 'invalid');

  const readyNewRows = parsedNewProductRows.filter((r) => r.status === 'ready');
  const existingNewRows = parsedNewProductRows.filter((r) => r.status === 'exists');
  const duplicateNewRows = parsedNewProductRows.filter((r) => r.status === 'duplicate');
  const invalidNewRows = parsedNewProductRows.filter((r) => r.status === 'invalid');

  const canSubmit =
    uploadMode === 'new-products'
      ? parsedNewProductRows.length > 0 && readyNewRows.length > 0 && !submitting
      : parsedStockRows.length > 0 && readyStockRows.length > 0 && !submitting;

  const handleApplyUpdate = async () => {
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setParseError(null);
    try {
      if (uploadMode === 'new-products') {
        const payloadRows = parsedNewProductRows
          .filter((r) => r.status === 'ready' || r.status === 'exists' || r.status === 'duplicate')
          .map((r) => ({
            rowNumber: r.rowNumber,
            itemCode: r.itemCode,
            productName: r.productName,
            productType: r.productType ?? 'part',
            unit: r.unit ?? r.rawUnit,
            reorderLevel: r.reorderLevel,
            openingQty: r.openingQty,
            batchNumber: r.batchNumber,
            supplierName: r.supplierName,
            invoiceNumber: r.invoiceNumber,
            invoiceDate: r.invoiceDate,
            note: r.note,
          }));

        const res = await apiFetch<BulkNewProductResponse>('/api/stock/bulk-new-products', {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            rows: payloadRows,
            movementDate,
            idempotencyKey,
          }),
        });

        setNewProductResult(res);
      } else {
        const payloadRows = parsedStockRows.map((r) => ({
          rowNumber: r.rowNumber,
          itemCode: r.itemCode,
          quantity: r.quantity ?? NaN,
          unit: r.unit,
          batchNumber: r.batchNumber,
          partName: r.partName,
          supplierName: r.supplierName,
          invoiceNumber: r.invoiceNumber,
          invoiceDate: r.invoiceDate,
          note: r.note,
        }));

        const res = await apiFetch<BulkStockUpdateResponse>('/api/stock/bulk-update', {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            rows: payloadRows,
            movementType: uploadMode,
            movementDate,
            idempotencyKey,
          }),
        });

        setSubmitResult(res);
      }
      setIdempotencyKey(createIdempotencyKey());
      await loadCatalog();
    } catch (err) {
      setParseError(
        err instanceof Error
          ? err.message
          : uploadMode === 'new-products'
          ? 'Bulk new product creation failed'
          : 'Bulk stock update failed'
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {uploadMode === 'new-products' ? 'Bulk Create New Products' : 'Bulk Stock Update'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            {uploadMode === 'new-products'
              ? 'First-time catalog upload: create brand-new Raw Materials and Cut Pieces Parts together in one CSV or Excel sheet with optional opening stock (no stock adjustments).'
              : uploadMode === 'adjustment'
              ? 'Apply positive or negative product-level stock adjustments directly in the stock ledger (no new batches created) for existing Raw Materials and Cut Pieces Parts.'
              : 'Record stock receipts for existing Raw Materials (creating Stage 01 receipt batches) and Cut Pieces Parts (Cut Parts Inventory).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadTemplate('csv')}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:border-indigo-300 hover:text-indigo-600 hover:bg-indigo-50/50 shadow-sm inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Template (CSV)</span>
          </button>
          <button
            type="button"
            onClick={() => downloadTemplate('xlsx')}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:border-indigo-300 hover:text-indigo-600 hover:bg-indigo-50/50 shadow-sm inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Download Template (Excel)</span>
          </button>
        </div>
      </div>

      {/* Mode Explanation Banner */}
      <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200 flex items-start gap-2.5 text-xs text-slate-700">
        <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <div>
            <span className="font-semibold text-slate-900">Receipt (+) &amp; Adjustment (±)</span>{' '}
            are for <span className="font-medium text-slate-900">existing products</span> already in
            Materials or Parts Master (identified by Item Code).
          </div>
          {userIsAdmin && (
            <div>
              <span className="font-semibold text-indigo-800">
                New Products (Bulk Create)
              </span>{' '}
              is for adding <span className="font-medium text-slate-900">all brand-new products together for the first time</span>{' '}
              — it creates new Raw Materials and Cut Parts in your catalog with optional Opening Stock and zero stock adjustments.
            </div>
          )}
        </div>
      </div>

      {/* Configuration + Drag-and-Drop Card */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="text-xs text-slate-600">
            {uploadMode === 'new-products' ? (
              <>
                Required columns:{' '}
                <span className="font-semibold text-slate-900">Item Code</span> and{' '}
                <span className="font-semibold text-slate-900">Product Name</span> (optional:
                Product Type, Unit, Reorder Level, Opening Qty, Batch Number).
              </>
            ) : (
              <>
                Template format:{' '}
                <span className="font-semibold text-slate-900">Item Code</span> and{' '}
                <span className="font-semibold text-slate-900">Quantity</span> (optional: Unit,
                Batch Number, Part Name, Supplier, Invoice Number, Note).
              </>
            )}
          </div>
          <div className="text-xs text-slate-500">
            Raw Materials → <span className="font-medium text-slate-700">New Batches</span> · Cut
            Parts → <span className="font-medium text-slate-700">Inventory</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={uploadMode === 'new-products' ? 'lg:col-span-6' : 'lg:col-span-8'}>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Upload Mode
            </label>
            <div className="flex flex-wrap sm:flex-nowrap p-1 bg-slate-100 rounded-lg gap-1">
              <button
                type="button"
                onClick={() => switchMode('receipt')}
                className={`flex-1 py-2 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  uploadMode === 'receipt'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Receipt (+)
              </button>
              <button
                type="button"
                onClick={() => switchMode('adjustment')}
                className={`flex-1 py-2 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  uploadMode === 'adjustment'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Adjustment (±)
              </button>
              {userIsAdmin && (
                <button
                  type="button"
                  onClick={() => switchMode('new-products')}
                  className={`flex-1 py-2 px-2.5 text-xs font-semibold rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                    uploadMode === 'new-products'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-indigo-700 hover:bg-indigo-50'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>New Products (Bulk Create)</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {uploadMode === 'receipt'
                ? 'Existing items: Raw Materials create new Stage 01 batches + stock; Cut Pieces Parts save to Cut Parts Inventory.'
                : uploadMode === 'adjustment'
                ? 'Existing items: updates product-level stock ledger balances directly (no adjustment batches created).'
                : 'Brand-new items: creates Raw Materials & Cut Parts together for the first time with optional Opening Stock (no adjustments).'}
            </p>
          </div>

          {uploadMode === 'new-products' && (
            <div className="lg:col-span-3">
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Default Type (if blank in file)
              </label>
              <select
                value={defaultNewProductType}
                onChange={(e) =>
                  setDefaultNewProductType(
                    e.target.value === 'material' ? 'material' : 'part'
                  )
                }
                className="w-full px-3.5 py-2.5 text-sm font-normal bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              >
                <option value="part">Cut Part (Inventory)</option>
                <option value="material">Raw Material (New Batch)</option>
              </select>
            </div>
          )}

          <div className={uploadMode === 'new-products' ? 'lg:col-span-3' : 'lg:col-span-4'}>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              {uploadMode === 'new-products' ? 'Opening Stock Date' : 'Movement Date'}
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

        {/* Large Drag-and-Drop File Upload Area */}
        <label
          onDragEnter={handleDragOver}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center min-h-[210px] border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50/70 ring-4 ring-indigo-500/10'
              : 'border-slate-300 bg-slate-50/60 hover:border-indigo-500 hover:bg-indigo-50/30'
          }`}
        >
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => {
              handleFileChange(e.target.files?.[0]);
              e.target.value = '';
            }}
            className="hidden"
          />
          <div
            className={`w-12 h-12 rounded-xl flex items-center justify-center mb-3 transition-colors ${
              isDragging ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-indigo-600 shadow-sm'
            }`}
          >
            <UploadCloud className="w-6 h-6" />
          </div>
          <div className="text-sm font-semibold text-slate-900">
            {loadingItems
              ? 'Loading materials and parts catalog...'
              : fileName
              ? `Selected file: ${fileName}`
              : 'Drag and drop your CSV or Excel file here'}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {fileName
              ? 'Drop a new file or click anywhere here to replace it'
              : uploadMode === 'new-products'
              ? 'or click to browse (.csv, .xlsx, .xls) — columns: Item Code, Product Name, Product Type, Unit, Opening Qty'
              : 'or click to browse (.csv, .xlsx, .xls) — columns: Item Code, Quantity'}
          </div>
        </label>

        {parseError && (
          <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-800">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{parseError}</span>
          </div>
        )}
      </div>

      {/* Post-Upload Execution Summary: New Products */}
      {newProductResult && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Bulk New Product Creation Completed ({newProductResult.createdCount} product
                  {newProductResult.createdCount === 1 ? '' : 's'} created)
                </h3>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                  New Raw Materials: {newProductResult.materialCreatedCount} (
                  {newProductResult.createdBatchesCount} Stage 01 batch
                  {newProductResult.createdBatchesCount === 1 ? '' : 'es'}) · New Cut Parts:{' '}
                  {newProductResult.partCreatedCount} ({newProductResult.cutPartsInventoryCount}{' '}
                  with Opening Stock)
                  {newProductResult.reorderAlertCount > 0
                    ? ` · ${newProductResult.reorderAlertCount} reorder alert(s)`
                    : ''}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onNavigate && newProductResult.createdBatchesCount > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('batches')}
                  className="px-3.5 py-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100"
                >
                  View Batches
                </button>
              )}
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('dashboard')}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  View Inventory
                </button>
              )}
              <button
                type="button"
                onClick={resetUpload}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Upload Another File</span>
              </button>
            </div>
          </div>

          {newProductResult.skippedRows.length > 0 && (
            <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Skipped Rows ({newProductResult.skippedRows.length} row
                  {newProductResult.skippedRows.length === 1 ? '' : 's'})
                </span>
              </div>
              <ul className="text-[11px] text-amber-800 space-y-0.5 list-disc pl-4">
                {newProductResult.skippedRows.map((s) => (
                  <li key={`${s.rowNumber}-${s.itemCode}`}>
                    Row {s.rowNumber} (<span className="font-mono font-semibold">{s.itemCode}</span>):{' '}
                    {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {newProductResult.createdItems.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <tr>
                    <th className="px-3.5 py-2.5">Item Code</th>
                    <th className="px-3.5 py-2.5">Product Name</th>
                    <th className="px-3.5 py-2.5">Type</th>
                    <th className="px-3.5 py-2.5 text-right">Opening Qty</th>
                    <th className="px-3.5 py-2.5">Destination / Batch</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {newProductResult.createdItems.map((item, i) => (
                    <tr key={`${item.itemCode}-${i}`} className="hover:bg-slate-50">
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">
                        {item.itemCode}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-800">{item.productName}</td>
                      <td className="px-3.5 py-2.5">
                        {item.entityType === 'material' ? (
                          <span className="font-medium text-indigo-700">Raw Material</span>
                        ) : (
                          <span className="font-medium text-violet-700">Cut Part</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatWithUnit(item.openingQty, item.unit)}
                      </td>
                      <td className="px-3.5 py-2.5">
                        {item.batchId ? (
                          onOpenBatch ? (
                            <button
                              type="button"
                              onClick={() => onOpenBatch(item.batchId!)}
                              className="font-mono font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                            >
                              {item.batchNumber || item.batchId}
                            </button>
                          ) : (
                            <span className="font-mono font-semibold text-indigo-700">
                              {item.batchNumber || item.batchId}
                            </span>
                          )
                        ) : (
                          <span className="font-medium text-emerald-700">{item.destination}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Post-Upload Execution Summary: Stock Update */}
      {submitResult && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Bulk Stock Update Completed ({submitResult.updatedCount} item
                  {submitResult.updatedCount === 1 ? '' : 's'} updated)
                </h3>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                  {submitResult.movementType === 'adjustment'
                    ? `Product Stock Ledger Updated (No Batches Created): ${submitResult.materialUpdatedCount} Raw Material(s) · Cut Parts Updated: ${submitResult.partUpdatedCount}`
                    : `Raw Material Batches Created: ${
                        submitResult.createdBatchesCount ??
                        submitResult.updatedItems.filter((i) => Boolean(i.batchId)).length
                      } · Cut Parts Saved to Inventory: ${submitResult.partUpdatedCount}`}
                  {submitResult.reorderAlertCount > 0
                    ? ` · ${submitResult.reorderAlertCount} reorder alert(s) triggered`
                    : ''}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onNavigate &&
                (submitResult.createdBatchesCount ??
                  submitResult.updatedItems.filter((i) => Boolean(i.batchId)).length) > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('batches')}
                    className="px-3.5 py-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100"
                  >
                    View Batches
                  </button>
                )}
              {onNavigate && submitResult.partUpdatedCount > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('dashboard')}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  View Inventory
                </button>
              )}
              <button
                type="button"
                onClick={resetUpload}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Upload Another File</span>
              </button>
            </div>
          </div>

          {submitResult.skippedRows.length > 0 && (
            <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Failed / Skipped Item Codes Summary ({submitResult.skippedRows.length} row
                  {submitResult.skippedRows.length === 1 ? '' : 's'})
                </span>
              </div>
              <div className="text-xs text-amber-900">
                Codes skipped:{' '}
                <span className="font-mono font-semibold">
                  {submitResult.skippedRows.map((s) => s.itemCode).join(', ')}
                </span>
              </div>
              <ul className="text-[11px] text-amber-800 space-y-0.5 list-disc pl-4">
                {submitResult.skippedRows.map((s) => (
                  <li key={`${s.rowNumber}-${s.itemCode}`}>
                    Row {s.rowNumber} (<span className="font-mono font-semibold">{s.itemCode}</span>):{' '}
                    {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {submitResult.updatedItems.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <tr>
                    <th className="px-3.5 py-2.5">Item Code</th>
                    <th className="px-3.5 py-2.5">Item Name</th>
                    <th className="px-3.5 py-2.5">Type</th>
                    <th className="px-3.5 py-2.5">Saved To / Batch ID</th>
                    <th className="px-3.5 py-2.5 text-right">Movement Qty</th>
                    <th className="px-3.5 py-2.5 text-right">New Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {submitResult.updatedItems.map((item, i) => (
                    <tr key={`${item.itemCode}-${i}`} className="hover:bg-slate-50">
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">
                        {item.itemCode}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-800">{item.productName}</td>
                      <td className="px-3.5 py-2.5">
                        {item.entityType === 'material' ? (
                          <span className="font-medium text-indigo-700">Raw Material</span>
                        ) : (
                          <span className="font-medium text-violet-700">Cut Part</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        {item.batchId ? (
                          onOpenBatch ? (
                            <button
                              type="button"
                              onClick={() => onOpenBatch(item.batchId!)}
                              className="font-mono font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                            >
                              {item.batchNumber || item.batchId}
                            </button>
                          ) : (
                            <span className="font-mono font-semibold text-indigo-700">
                              {item.batchNumber || item.batchId}
                            </span>
                          )
                        ) : item.entityType === 'part' ? (
                          <span className="font-medium text-emerald-700">
                            Cut Parts Inventory
                          </span>
                        ) : (
                          <span className="font-medium text-slate-700">
                            Product Stock Ledger (No Batch)
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatWithUnit(item.quantity, item.unit)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        {formatWithUnit(item.newStock, item.unit)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Live Preview & Submit Card: New Products Mode */}
      {uploadMode === 'new-products' &&
        parsedNewProductRows.length > 0 &&
        !newProductResult && (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  New Products Creation Preview
                </h3>
                <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums mt-1">
                  <span className="text-emerald-700 font-semibold">
                    {readyNewRows.length} new ready to create
                  </span>
                  {existingNewRows.length > 0 && (
                    <span className="text-amber-700 font-semibold">
                      {existingNewRows.length} already exist (will skip)
                    </span>
                  )}
                  {(duplicateNewRows.length > 0 || invalidNewRows.length > 0) && (
                    <span className="text-rose-700 font-semibold">
                      {duplicateNewRows.length + invalidNewRows.length} invalid / duplicate (will skip)
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={resetUpload}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={handleApplyUpdate}
                  className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
                >
                  {submitting
                    ? 'Creating Products...'
                    : `Create ${readyNewRows.length} New Product${
                        readyNewRows.length === 1 ? '' : 's'
                      }`}
                </button>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-96">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <tr>
                    <th className="px-3.5 py-2.5">#</th>
                    <th className="px-3.5 py-2.5">Item Code</th>
                    <th className="px-3.5 py-2.5">Product Name</th>
                    <th className="px-3.5 py-2.5">Product Type</th>
                    <th className="px-3.5 py-2.5">Unit</th>
                    <th className="px-3.5 py-2.5 text-right">Reorder</th>
                    <th className="px-3.5 py-2.5 text-right">Opening Qty</th>
                    <th className="px-3.5 py-2.5">Destination / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {parsedNewProductRows.map((row) => (
                    <tr
                      key={row.rowNumber}
                      className={
                        row.status === 'invalid' || row.status === 'duplicate'
                          ? 'bg-rose-50/60'
                          : row.status === 'exists'
                          ? 'bg-amber-50/50'
                          : 'hover:bg-slate-50'
                      }
                    >
                      <td className="px-3.5 py-2.5 font-mono tabular-nums text-slate-500">
                        {row.rowNumber}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">
                        {row.itemCode || '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-800">{row.productName || '—'}</td>
                      <td className="px-3.5 py-2.5">
                        {row.productType === 'material' ? (
                          <span className="font-medium text-indigo-700">Raw Material</span>
                        ) : row.productType === 'part' ? (
                          <span className="font-medium text-violet-700">Cut Part</span>
                        ) : (
                          <span className="text-rose-700 font-medium">
                            {row.rawProductType || 'Invalid'}
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-slate-600">
                        {row.unit || row.rawUnit || '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {formatNumber(row.reorderLevel)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatNumber(row.openingQty)}
                      </td>
                      <td className="px-3.5 py-2.5">
                        {row.status === 'ready' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {row.productType === 'material'
                                ? row.openingQty > 0
                                  ? 'New Material + Stage 01 Batch'
                                  : 'New Material (Qty 0)'
                                : row.openingQty > 0
                                ? 'New Cut Part + Inventory'
                                : 'New Cut Part (Qty 0)'}
                            </span>
                          </span>
                        ) : row.status === 'exists' ? (
                          <span className="text-amber-700 font-medium">{row.reason}</span>
                        ) : (
                          <span className="text-rose-700 font-medium">{row.reason}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

      {/* Live Preview & Submit Card: Stock Update Mode */}
      {uploadMode !== 'new-products' && parsedStockRows.length > 0 && !submitResult && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Upload Preview</h3>
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums mt-1">
                <span className="text-emerald-700 font-semibold">
                  {readyStockRows.length} matched &amp; ready
                </span>
                {notFoundStockRows.length > 0 && (
                  <span className="text-amber-700 font-semibold">
                    {notFoundStockRows.length} unknown code{notFoundStockRows.length === 1 ? '' : 's'} (will
                    skip)
                  </span>
                )}
                {invalidStockRows.length > 0 && (
                  <span className="text-rose-700 font-semibold">
                    {invalidStockRows.length} invalid (will skip)
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={resetUpload}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleApplyUpdate}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
              >
                {submitting
                  ? 'Updating Stock...'
                  : `Apply Stock Update (${readyStockRows.length} Item${
                      readyStockRows.length === 1 ? '' : 's'
                    })`}
              </button>
            </div>
          </div>

          {(notFoundStockRows.length > 0 || invalidStockRows.length > 0) && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                {notFoundStockRows.length > 0 && (
                  <div>
                    <span className="font-semibold">Failed / Unknown Item Code(s):</span>{' '}
                    <span className="font-mono font-semibold">
                      {notFoundStockRows.map((r) => r.itemCode).join(', ')}
                    </span>
                    . These do not exist in Materials or Parts Master and will be skipped
                    {userIsAdmin
                      ? ' — switch to "New Products (Bulk Create)" above if you want to create them.'
                      : '.'}
                  </div>
                )}
                {invalidStockRows.length > 0 && (
                  <div>
                    <span className="font-semibold">Invalid row(s) that will be skipped:</span>{' '}
                    {invalidStockRows
                      .map((r) => `Row ${r.rowNumber} (${r.itemCode || 'blank'}: ${r.reason})`)
                      .join('; ')}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-96">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="px-3.5 py-2.5">#</th>
                  <th className="px-3.5 py-2.5">Item Code</th>
                  <th className="px-3.5 py-2.5">Matched Item</th>
                  <th className="px-3.5 py-2.5">Type &amp; Destination</th>
                  <th className="px-3.5 py-2.5 text-right">Quantity</th>
                  <th className="px-3.5 py-2.5">Unit</th>
                  <th className="px-3.5 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {parsedStockRows.map((row) => (
                  <tr
                    key={row.rowNumber}
                    className={
                      row.status === 'invalid'
                        ? 'bg-rose-50/60'
                        : row.status === 'not_found'
                        ? 'bg-amber-50/50'
                        : 'hover:bg-slate-50'
                    }
                  >
                    <td className="px-3.5 py-2.5 font-mono tabular-nums text-slate-500">
                      {row.rowNumber}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">
                      {row.itemCode || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-800">{row.matchedName || '—'}</td>
                    <td className="px-3.5 py-2.5">
                      {row.matchedType === 'material' ? (
                        <span className="text-indigo-700 font-medium">
                          {uploadMode === 'receipt'
                            ? 'Raw Material → New Stage 01 Batch'
                            : 'Raw Material → Product Stock Ledger (No Batch)'}
                        </span>
                      ) : row.matchedType === 'part' ? (
                        <span className="text-emerald-700 font-medium">
                          Cut Part → Cut Parts Inventory
                        </span>
                      ) : (
                        <span className="text-amber-700 font-medium">Not Found</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {row.quantity !== null ? formatNumber(row.quantity) : row.rawQuantity || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-600">
                      {row.unit || row.matchedDefaultUnit || '—'}
                    </td>
                    <td className="px-3.5 py-2.5">
                      {row.status === 'ready' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Ready</span>
                        </span>
                      ) : row.status === 'not_found' ? (
                        <span className="text-amber-700 font-medium">{row.reason}</span>
                      ) : (
                        <span className="text-rose-700 font-medium">{row.reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
