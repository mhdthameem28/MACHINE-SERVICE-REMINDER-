import React, { useState } from 'react';
import { Calculator, Check, Copy, RotateCcw, X } from 'lucide-react';

interface SheetWeightCalculatorModalProps {
  open: boolean;
  onClose: () => void;
}

interface AlloyOption {
  id: string;
  label: string;
  density: string;
  group: string;
}

type MaterialForm =
  | 'sheet'
  | 'round_bar'
  | 'square_bar'
  | 'flat_bar'
  | 'hex_bar'
  | 'round_tube';

const ALLOY_OPTIONS: AlloyOption[] = [
  // Aluminium
  { id: 'al-1050', label: 'ALUMINIUM - 1050', density: '2.71', group: 'Aluminium' },
  { id: 'al-2011', label: 'ALUMINIUM - 2011', density: '2.83', group: 'Aluminium' },
  { id: 'al-2014', label: 'ALUMINIUM - 2014', density: '2.80', group: 'Aluminium' },
  { id: 'al-2024', label: 'ALUMINIUM - 2024', density: '2.78', group: 'Aluminium' },
  { id: 'al-2618', label: 'ALUMINIUM - 2618', density: '2.76', group: 'Aluminium' },
  { id: 'al-3103', label: 'ALUMINIUM - 3103', density: '2.73', group: 'Aluminium' },
  { id: 'al-5083', label: 'ALUMINIUM - 5083', density: '2.66', group: 'Aluminium' },
  { id: 'al-5251', label: 'ALUMINIUM - 5251', density: '2.69', group: 'Aluminium' },
  { id: 'al-6000', label: 'ALUMINIUM - 6000 SERIES', density: '2.70', group: 'Aluminium' },
  { id: 'al-7020', label: 'ALUMINIUM - 7020', density: '2.78', group: 'Aluminium' },
  { id: 'al-7050', label: 'ALUMINIUM - 7050', density: '2.83', group: 'Aluminium' },
  { id: 'al-7075', label: 'ALUMINIUM - 7075', density: '2.81', group: 'Aluminium' },
  { id: 'al-7475', label: 'ALUMINIUM - 7475', density: '2.81', group: 'Aluminium' },

  // Stainless & Specialty Steels
  { id: 'ss-300', label: 'STAINLESS 300 SERIES', density: '7.93', group: 'Stainless & Steel' },
  { id: 'ss-316l', label: 'STAINLESS 316L (Medical)', density: '7.98', group: 'Stainless & Steel' },
  { id: 'ss-400', label: 'STAINLESS 400 SERIES', density: '7.75', group: 'Stainless & Steel' },
  { id: '4130', label: '4130 CHROME MOLY', density: '7.85', group: 'Stainless & Steel' },
  { id: '17-4ph', label: '17/4 PH', density: '7.78', group: 'Stainless & Steel' },
  { id: '15-5ph', label: '15/5PH', density: '7.78', group: 'Stainless & Steel' },
  { id: '13-8mo', label: '13-8Mo', density: '7.76', group: 'Stainless & Steel' },
  { id: 'a286', label: 'A286', density: '7.92', group: 'Stainless & Steel' },
  { id: 'maraging', label: 'MARAGING STEEL', density: '8.10', group: 'Stainless & Steel' },
  { id: 'ms', label: 'MILD STEEL (MS)', density: '7.85', group: 'Stainless & Steel' },

  // Copper, Brass & Bronze
  { id: 'copper', label: 'COPPER', density: '8.94', group: 'Copper & Bronze' },
  { id: 'brass', label: 'BRASS', density: '8.47', group: 'Copper & Bronze' },
  { id: 'phosphor-bronze', label: 'PHOSPHOR BRONZE', density: '8.80', group: 'Copper & Bronze' },
  {
    id: 'nickel-al-bronze',
    label: 'NICKEL ALUMINIUM BRONZE',
    density: '7.60',
    group: 'Copper & Bronze',
  },

  // Nickel & Titanium Alloys
  { id: 'inconel-625', label: 'INCONEL 625', density: '8.44', group: 'Nickel & Titanium' },
  { id: 'inconel-718', label: 'INCONEL 718', density: '8.19', group: 'Nickel & Titanium' },
  { id: 'monel-400', label: 'MONEL 400', density: '8.80', group: 'Nickel & Titanium' },
  { id: 'titanium', label: 'TITANIUM', density: '4.50', group: 'Nickel & Titanium' },
  {
    id: 'titanium-g5',
    label: 'TITANIUM - Ti-6Al-4V (Grade 5 / ELI)',
    density: '4.43',
    group: 'Nickel & Titanium',
  },
];

const QUICK_ALLOY_PRESETS = [
  { id: 'titanium', label: 'Ti (4.50)' },
  { id: 'titanium-g5', label: 'Ti-6Al-4V (4.43)' },
  { id: 'ss-316l', label: 'SS 316L (7.98)' },
  { id: 'ss-300', label: 'SS 300 (7.93)' },
  { id: 'ms', label: 'MS (7.85)' },
];

const FORM_OPTIONS: { id: MaterialForm; label: string; formulaText: string }[] = [
  { id: 'sheet', label: 'Sheet / Plate', formulaText: '(L × W × T × D) / 1,000,000' },
  { id: 'flat_bar', label: 'Flat Bar / Strip', formulaText: '(L × W × T × D) / 1,000,000' },
  { id: 'round_bar', label: 'Round Bar / Rod', formulaText: '(π × (Dia / 2)² × L × D) / 1,000,000' },
  { id: 'square_bar', label: 'Square Bar', formulaText: '(Side² × L × D) / 1,000,000' },
  { id: 'hex_bar', label: 'Hex Bar', formulaText: '((√3 / 2) × AF² × L × D) / 1,000,000' },
  {
    id: 'round_tube',
    label: 'Round Tube / Pipe',
    formulaText: '(π × ((OD/2)² − (OD/2 − Wall)²) × L × D) / 1,000,000',
  },
];

function formatKg(val: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(val);
}

export const SheetWeightCalculatorModal: React.FC<SheetWeightCalculatorModalProps> = ({
  open,
  onClose,
}) => {
  const [selectedAlloyId, setSelectedAlloyId] = useState<string>('ss-316l');
  const [formType, setFormType] = useState<MaterialForm>('sheet');
  const [lengthMm, setLengthMm] = useState('');
  const [widthMm, setWidthMm] = useState('');
  const [thicknessMm, setThicknessMm] = useState('');
  const [diameterMm, setDiameterMm] = useState('');
  const [wallMm, setWallMm] = useState('');
  const [density, setDensity] = useState('7.98');
  const [quantity, setQuantity] = useState('1');
  const [copiedField, setCopiedField] = useState<'piece' | 'total' | null>(null);

  if (!open) return null;

  const l = Number(lengthMm);
  const w = Number(widthMm);
  const t = Number(thicknessMm);
  const dia = Number(diameterMm);
  const wall = Number(wallMm);
  const d = Number(density);
  const q = Number(quantity);

  const hasDensity = density.trim() !== '' && Number.isFinite(d) && d > 0;
  const hasLength = lengthMm.trim() !== '' && Number.isFinite(l) && l > 0;

  let weightPerPiece: number | null = null;
  let validationWarning: string | null = null;

  if (hasDensity && hasLength) {
    if (formType === 'sheet' || formType === 'flat_bar') {
      if (
        widthMm.trim() !== '' &&
        thicknessMm.trim() !== '' &&
        Number.isFinite(w) &&
        Number.isFinite(t) &&
        w > 0 &&
        t > 0
      ) {
        weightPerPiece = (l * w * t * d) / 1_000_000;
      }
    } else if (formType === 'round_bar') {
      if (diameterMm.trim() !== '' && Number.isFinite(dia) && dia > 0) {
        const radius = dia / 2;
        weightPerPiece = (Math.PI * radius * radius * l * d) / 1_000_000;
      }
    } else if (formType === 'square_bar' || formType === 'hex_bar') {
      if (widthMm.trim() !== '' && Number.isFinite(w) && w > 0) {
        const areaMm2 = formType === 'square_bar' ? w * w : (Math.sqrt(3) / 2) * w * w;
        weightPerPiece = (areaMm2 * l * d) / 1_000_000;
      }
    } else if (formType === 'round_tube') {
      if (
        diameterMm.trim() !== '' &&
        wallMm.trim() !== '' &&
        Number.isFinite(dia) &&
        Number.isFinite(wall) &&
        dia > 0 &&
        wall > 0
      ) {
        if (wall * 2 >= dia) {
          validationWarning = 'Wall thickness × 2 must be less than Outer Diameter.';
        } else {
          const outerR = dia / 2;
          const innerR = outerR - wall;
          weightPerPiece = (Math.PI * (outerR * outerR - innerR * innerR) * l * d) / 1_000_000;
        }
      }
    }
  }

  const hasQty = quantity.trim() !== '' && Number.isFinite(q) && q > 0;
  const totalWeight = weightPerPiece !== null && hasQty ? weightPerPiece * q : null;
  const activeFormMeta = FORM_OPTIONS.find((f) => f.id === formType) ?? FORM_OPTIONS[0];

  const handleAlloySelect = (alloyId: string) => {
    setSelectedAlloyId(alloyId);
    if (alloyId === 'custom') return;
    const found = ALLOY_OPTIONS.find((a) => a.id === alloyId);
    if (found) {
      setDensity(found.density);
    }
  };

  const handleDensityInput = (val: string) => {
    setDensity(val);
    const matched = ALLOY_OPTIONS.find((a) => a.density === val.trim());
    setSelectedAlloyId(matched ? matched.id : 'custom');
  };

  const handleReset = () => {
    setSelectedAlloyId('ss-316l');
    setFormType('sheet');
    setLengthMm('');
    setWidthMm('');
    setThicknessMm('');
    setDiameterMm('');
    setWallMm('');
    setDensity('7.98');
    setQuantity('1');
    setCopiedField(null);
  };

  const handleCopy = async (val: number, field: 'piece' | 'total') => {
    try {
      await navigator.clipboard.writeText(String(Number(val.toFixed(4))));
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const alloyGroups = Array.from(new Set(ALLOY_OPTIONS.map((a) => a.group)));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center shrink-0">
              <Calculator className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold tracking-tight text-slate-900">
                Metal &amp; Sheet Weight Calculator
              </h3>
              <p className="text-[11px] text-slate-500">
                Select alloy, form, and dimensions to calculate weight for stock entry
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/60 transition-colors"
            aria-label="Close calculator"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Alloy & Form Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Alloy
              </label>
              <select
                value={selectedAlloyId}
                onChange={(e) => handleAlloySelect(e.target.value)}
                className="w-full px-3 py-2.5 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              >
                {alloyGroups.map((group) => (
                  <optgroup key={group} label={group}>
                    {ALLOY_OPTIONS.filter((a) => a.group === group).map((alloy) => (
                      <option key={alloy.id} value={alloy.id}>
                        {alloy.label} ({alloy.density} g/cm³)
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="custom">Custom Density</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Form
              </label>
              <select
                value={formType}
                onChange={(e) => setFormType(e.target.value as MaterialForm)}
                className="w-full px-3 py-2.5 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              >
                {FORM_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Dynamic Dimension Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Length (mm)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={lengthMm}
                onChange={(e) => setLengthMm(e.target.value)}
                placeholder="e.g., 2500"
                autoFocus
                className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              />
            </div>

            {(formType === 'sheet' || formType === 'flat_bar') && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Width (mm)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={widthMm}
                    onChange={(e) => setWidthMm(e.target.value)}
                    placeholder="e.g., 1250"
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Thickness (mm)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={thicknessMm}
                    onChange={(e) => setThicknessMm(e.target.value)}
                    placeholder="e.g., 2"
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
              </>
            )}

            {formType === 'round_bar' && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  Diameter (mm)
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={diameterMm}
                  onChange={(e) => setDiameterMm(e.target.value)}
                  placeholder="e.g., 12"
                  className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                />
              </div>
            )}

            {(formType === 'square_bar' || formType === 'hex_bar') && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">
                  {formType === 'hex_bar' ? 'Across Flats (mm)' : 'Side Width (mm)'}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={widthMm}
                  onChange={(e) => setWidthMm(e.target.value)}
                  placeholder="e.g., 20"
                  className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                />
              </div>
            )}

            {formType === 'round_tube' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Outer Diameter (mm)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={diameterMm}
                    onChange={(e) => setDiameterMm(e.target.value)}
                    placeholder="e.g., 25"
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1.5">
                    Wall Thickness (mm)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={wallMm}
                    onChange={(e) => setWallMm(e.target.value)}
                    placeholder="e.g., 2"
                    className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Pieces (Quantity)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="e.g., 10"
                className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
              />
            </div>
          </div>

          {/* Density + Quick Presets */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-medium text-slate-600">
                Density (g/cm³)
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {QUICK_ALLOY_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleAlloySelect(preset.id)}
                    className={`px-2 py-0.5 text-[10px] rounded-md border transition-colors whitespace-nowrap ${
                      selectedAlloyId === preset.id
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-600 font-semibold'
                        : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="number"
              step="any"
              min="0"
              value={density}
              onChange={(e) => handleDensityInput(e.target.value)}
              placeholder="e.g., 7.98 for SS 316L, 4.50 for Titanium"
              className="w-full px-3.5 py-2.5 text-sm font-normal tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-colors"
            />
          </div>

          {validationWarning && (
            <div className="px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              {validationWarning}
            </div>
          )}

          {/* Live Results Panel */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 divide-y divide-slate-200 overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-600">
                  Weight per {formType === 'sheet' ? 'Sheet' : 'Piece'}
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  {activeFormMeta.formulaText}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {weightPerPiece !== null ? `${formatKg(weightPerPiece)} kg` : '—'}
                </span>
                {weightPerPiece !== null && (
                  <button
                    type="button"
                    onClick={() => handleCopy(weightPerPiece, 'piece')}
                    title="Copy single piece weight"
                    className="p-1 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200/70 transition-colors"
                  >
                    {copiedField === 'piece' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="px-4 py-3.5 bg-indigo-50/70 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-900">Total Weight</div>
                <div className="text-[11px] font-mono text-slate-500">
                  Weight per {formType === 'sheet' ? 'Sheet' : 'Piece'} × Pieces
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xl font-bold font-mono tabular-nums text-indigo-600">
                  {totalWeight !== null ? `${formatKg(totalWeight)} kg` : '—'}
                </span>
                {totalWeight !== null && (
                  <button
                    type="button"
                    onClick={() => handleCopy(totalWeight, 'total')}
                    title="Copy total weight"
                    className="p-1 text-indigo-600 hover:text-indigo-700 rounded hover:bg-indigo-100 transition-colors"
                  >
                    {copiedField === 'total' ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 rounded-lg hover:bg-slate-200/60 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
