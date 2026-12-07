import { auth } from './firebase';

export const PARTS_CATALOG_COLLECTION = 'partsCatalog';
export const PARTS_META_DOC_ID = 'meta';
export const MAX_FIRESTORE_LIST_BYTES = 950_000; // Margen seguro debajo de 1 MiB (1,048,576 bytes)

export const DEFAULT_PART_CATEGORIES: string[] = [
  'batería',
  'flex',
  'módulo',
  'glass',
  'tapa',
  'cámara',
  'parlante',
  'auricular',
  'pin de carga',
  'placa',
];

export interface PartsProvider {
  name: string;
  lastListDate: string | null;
}

export interface PartsCatalogMeta {
  providers: PartsProvider[];
  categories: string[];
}

export interface PartItem {
  id: string;
  provider: string;
  category: string;
  brand?: string;
  originalDescription: string;
  normalizedDescription: string;
  priceArs: number;
  listDate: string; // YYYY-MM-DD
}

export interface PartsListDoc {
  docId: string;
  provider: string;
  category: string;
  items: PartItem[];
  lastListDate: string;
  jsonBytes: number;
}

export type PreviewRowStatus = 'new' | 'update' | 'unchanged' | 'invalid';

export interface SimilarCandidate {
  existingItem: PartItem;
  similarity: number;
}

export interface ImportPreviewRow {
  rowIndex: number;
  brand?: string;
  previousBrand?: string;
  originalDescription: string;
  normalizedDescription: string;
  priceRaw: string;
  priceArs: number | null;
  status: PreviewRowStatus;
  previousPrice?: number;
  matchedExistingId?: string;
  similarCandidate?: SimilarCandidate;
  invalidReason?: string;
}

export function normalizeText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function slugPart(input: string): string {
  const s = normalizeText(input).replace(/\s+/g, '_').slice(0, 32);
  return s || 'item';
}

export function getListDocId(provider: string, category: string): string {
  const key = `${normalizeText(provider)}||${normalizeText(category)}`;
  return `list_${slugPart(provider)}__${slugPart(category)}__${hashString(key)}`;
}

export function getUtf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).length;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function generateItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `prt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDaysAgo(dateStr: string): number {
  if (!dateStr) return 0;
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  let target: Date;
  if (match) {
    target = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  } else {
    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) return 0;
    target = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffMs = today.getTime() - target.getTime();
  return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
}

/**
 * Interpreta precios argentinos:
 * "$ 1.234,56" -> 1234.56
 * "1234,5"     -> 1234.5
 * "1.500"      -> 1500
 * "15.000,00"  -> 15000
 * "1500"       -> 1500
 * "1234.56"    -> 1234.56
 */
export function parseArgentinePrice(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return Math.round(raw * 100) / 100;
  }

  if (raw === null || raw === undefined) return null;
  let str = String(raw).trim();
  if (!str) return null;

  // Quitar símbolos de moneda comunes y espacios
  str = str
    .replace(/\u00a0/g, ' ')
    .replace(/^(ars|ar\$|\$)\s*/i, '')
    .replace(/\s*(ars|ar\$|\$)$/i, '')
    .replace(/\s+/g, '');

  if (!str) return null;

  // Debe contener únicamente dígitos, puntos y/o comas (opcional '+' inicial)
  if (str.startsWith('+')) str = str.slice(1);
  if (!/^[0-9.,]+$/.test(str) || !/\d/.test(str)) return null;

  const dotCount = (str.match(/\./g) || []).length;
  const commaCount = (str.match(/,/g) || []).length;

  let normalizedNumeric = str;

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = str.lastIndexOf('.');
    const lastComma = str.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Formato argentino: 1.234,56
      normalizedNumeric = str.replace(/\./g, '').replace(',', '.');
    } else {
      // Formato US: 1,234.56
      normalizedNumeric = str.replace(/,/g, '');
    }
  } else if (commaCount > 0) {
    if (commaCount > 1) {
      // Varias comas como miles: 1,500,000
      normalizedNumeric = str.replace(/,/g, '');
    } else {
      const [intPart, decPart] = str.split(',');
      if (decPart.length === 3 && intPart !== '0' && intPart.length <= 3) {
        // Ambiguo tipo "1,500" -> en repuestos ARS corresponde a 1500 si no empieza con 0
        normalizedNumeric = intPart + decPart;
      } else {
        // Decimal argentino: "1234,5" o "1234,56"
        normalizedNumeric = `${intPart}.${decPart}`;
      }
    }
  } else if (dotCount > 0) {
    if (dotCount > 1) {
      // Varios puntos como miles: 1.500.000
      normalizedNumeric = str.replace(/\./g, '');
    } else {
      const [intPart, decPart] = str.split('.');
      if (decPart.length === 3 && intPart !== '0') {
        // Separador de miles argentino: "1.500", "25.000"
        normalizedNumeric = intPart + decPart;
      } else {
        // Decimal estándar: "1234.56"
        normalizedNumeric = `${intPart}.${decPart}`;
      }
    }
  }

  const parsed = Number(normalizedNumeric);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed * 100) / 100;
}

export function formatArs(value: number): string {
  const hasDecimals = Math.abs(value % 1) > 0.001;
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(value);
}

export function computeWordSimilarity(normA: string, normB: string): number {
  const wordsA = new Set(normA.split(' ').filter(Boolean));
  const wordsB = new Set(normB.split(' ').filter(Boolean));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = wordsA.size + wordsB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function parsePastedRows(rawText: string): string[][] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return [];

  const hasTabs = lines.some((l) => l.includes('\t'));
  const delimiter = hasTabs ? '\t' : lines.some((l) => l.includes(';')) ? ';' : ',';

  return lines.map((line) => line.split(delimiter).map((cell) => cell.trim()));
}

export function detectColumnsAndHeader(rows: string[][]): {
  descCol: number;
  priceCol: number;
  brandCol: number;
  hasHeader: boolean;
} {
  if (rows.length === 0) return { descCol: 0, priceCol: 1, brandCol: -1, hasHeader: false };
  const maxCols = Math.max(...rows.map((r) => r.length), 1);

  if (maxCols === 1) {
    return { descCol: 0, priceCol: 0, brandCol: -1, hasHeader: false };
  }

  const firstRow = rows[0] || [];
  const headerKeywordsDesc = ['descripcion', 'detalle', 'repuesto', 'producto', 'articulo', 'item', 'modelo', 'nombre'];
  const headerKeywordsPrice = ['precio', 'valor', 'importe', 'costo', 'ars', 'lista', 'contado', 'efectivo'];
  const headerKeywordsBrand = ['marca', 'brand', 'fabricante'];

  let headerDescMatch = -1;
  let headerPriceMatch = -1;
  let headerBrandMatch = -1;

  firstRow.forEach((cell, idx) => {
    const n = normalizeText(cell);
    if (headerDescMatch === -1 && headerKeywordsDesc.some((kw) => n.includes(kw))) {
      headerDescMatch = idx;
    }
    if (headerPriceMatch === -1 && headerKeywordsPrice.some((kw) => n.includes(kw))) {
      headerPriceMatch = idx;
    }
    if (headerBrandMatch === -1 && headerKeywordsBrand.some((kw) => n.includes(kw))) {
      headerBrandMatch = idx;
    }
  });

  const sampleRows = rows.slice(1, Math.min(rows.length, 31));
  const evalRows = sampleRows.length > 0 ? sampleRows : rows;

  const colStats = Array.from({ length: maxCols }, (_, colIdx) => {
    let validPrices = 0;
    let nonEmptyText = 0;
    let totalTextLen = 0;

    for (const r of evalRows) {
      const val = (r[colIdx] ?? '').trim();
      if (!val) continue;
      if (parseArgentinePrice(val) !== null) {
        validPrices++;
      } else {
        nonEmptyText++;
        totalTextLen += val.length;
      }
    }

    return {
      colIdx,
      validPrices,
      nonEmptyText,
      avgTextLen: nonEmptyText > 0 ? totalTextLen / nonEmptyText : 0,
    };
  });

  let priceCol = headerPriceMatch;
  if (priceCol === -1) {
    const sortedByPrice = [...colStats].sort((a, b) => b.validPrices - a.validPrices);
    priceCol = sortedByPrice[0]?.validPrices > 0 ? sortedByPrice[0].colIdx : Math.min(1, maxCols - 1);
  }

  const brandCol =
    headerBrandMatch !== -1 && headerBrandMatch !== priceCol && headerBrandMatch !== headerDescMatch
      ? headerBrandMatch
      : -1;

  let descCol = headerDescMatch;
  if (descCol === -1 || descCol === priceCol) {
    const candidates = colStats.filter((c) => c.colIdx !== priceCol && c.colIdx !== brandCol);
    const fallbackCandidates = candidates.length > 0 ? candidates : colStats.filter((c) => c.colIdx !== priceCol);
    const sortedByText = fallbackCandidates.sort(
      (a, b) => b.nonEmptyText * 10 + b.avgTextLen - (a.nonEmptyText * 10 + a.avgTextLen)
    );
    descCol = sortedByText[0]?.colIdx ?? 0;
  }

  const firstRowPriceValid = parseArgentinePrice(firstRow[priceCol] ?? '') !== null;
  const hasHeader =
    rows.length > 1 &&
    !firstRowPriceValid &&
    (headerDescMatch !== -1 ||
      headerPriceMatch !== -1 ||
      headerBrandMatch !== -1 ||
      parseArgentinePrice(rows[1]?.[priceCol] ?? '') !== null);

  return { descCol, priceCol, brandCol, hasHeader };
}

export function buildImportPreview(
  rawEntries: Array<{ description: string; priceRaw: string; brand?: string }>,
  existingItems: PartItem[]
): ImportPreviewRow[] {
  const existingByNorm = new Map<string, PartItem>();
  for (const item of existingItems) {
    existingByNorm.set(item.normalizedDescription, item);
  }

  // Detectar qué ítems existentes SÍ vienen en la lista nueva (match exacto)
  const matchedExistingIds = new Set<string>();
  const normalizedEntries = rawEntries.map((entry, idx) => {
    const originalDescription = entry.description.trim();
    const normalizedDescription = normalizeText(originalDescription);
    const brand = String(entry.brand ?? '').trim() || undefined;
    const priceArs = parseArgentinePrice(entry.priceRaw);

    if (!originalDescription || !normalizedDescription) {
      return {
        rowIndex: idx + 1,
        brand,
        originalDescription,
        normalizedDescription,
        priceRaw: entry.priceRaw,
        priceArs,
        isValid: false,
        invalidReason: 'Descripción vacía',
      };
    }

    if (priceArs === null) {
      return {
        rowIndex: idx + 1,
        brand,
        originalDescription,
        normalizedDescription,
        priceRaw: entry.priceRaw,
        priceArs: null,
        isValid: false,
        invalidReason: 'Sin precio válido',
      };
    }

    const exactExisting = existingByNorm.get(normalizedDescription);
    if (exactExisting) {
      matchedExistingIds.add(exactExisting.id);
    }

    return {
      rowIndex: idx + 1,
      brand,
      originalDescription,
      normalizedDescription,
      priceRaw: entry.priceRaw,
      priceArs,
      isValid: true,
      exactExisting,
    };
  });

  // Pool de ítems existentes que NO vinieron en la lista nueva (candidatos a "Unir")
  const unmatchedExisting = existingItems.filter((item) => !matchedExistingIds.has(item.id));

  return normalizedEntries.map((entry) => {
    if (!entry.isValid || entry.priceArs === null) {
      return {
        rowIndex: entry.rowIndex,
        brand: entry.brand,
        originalDescription: entry.originalDescription,
        normalizedDescription: entry.normalizedDescription,
        priceRaw: entry.priceRaw,
        priceArs: null,
        status: 'invalid',
        invalidReason: entry.invalidReason,
      };
    }

    if (entry.exactExisting) {
      const samePrice = Math.abs(entry.exactExisting.priceArs - entry.priceArs) < 0.005;
      const existingBrand = (entry.exactExisting.brand || '').trim();
      const brandChanged = Boolean(entry.brand && entry.brand !== existingBrand);
      return {
        rowIndex: entry.rowIndex,
        brand: entry.brand ?? (existingBrand || undefined),
        previousBrand: existingBrand || undefined,
        originalDescription: entry.originalDescription,
        normalizedDescription: entry.normalizedDescription,
        priceRaw: entry.priceRaw,
        priceArs: entry.priceArs,
        status: samePrice && !brandChanged ? 'unchanged' : 'update',
        previousPrice: entry.exactExisting.priceArs,
        matchedExistingId: entry.exactExisting.id,
      };
    }

    // Buscar similitud de palabras >= 50% entre los existentes que NO vinieron en la lista
    let bestMatch: SimilarCandidate | undefined;
    for (const candidate of unmatchedExisting) {
      const sim = computeWordSimilarity(entry.normalizedDescription, candidate.normalizedDescription);
      if (sim >= 0.5 && (!bestMatch || sim > bestMatch.similarity)) {
        bestMatch = { existingItem: candidate, similarity: sim };
      }
    }

    return {
      rowIndex: entry.rowIndex,
      brand: entry.brand,
      originalDescription: entry.originalDescription,
      normalizedDescription: entry.normalizedDescription,
      priceRaw: entry.priceRaw,
      priceArs: entry.priceArs,
      status: 'new',
      similarCandidate: bestMatch,
    };
  });
}

export function applyPreviewToItems(
  existingItems: PartItem[],
  previewRows: ImportPreviewRow[],
  mergeSelections: Record<number, boolean>,
  provider: string,
  category: string,
  listDate: string
): {
  nextItems: PartItem[];
  hasListChanges: boolean;
  serializedJson: string;
  byteSize: number;
  exceedsLimit: boolean;
} {
  const workingMap = new Map<string, PartItem>();
  for (const item of existingItems) {
    workingMap.set(item.id, { ...item });
  }

  let hasListChanges = false;
  const mergedTargetIds = new Set<string>();

  for (const row of previewRows) {
    if (row.status === 'invalid' || row.priceArs === null) continue;

    if (row.status === 'update' && row.matchedExistingId) {
      const target = workingMap.get(row.matchedExistingId);
      if (target) {
        target.originalDescription = row.originalDescription;
        target.priceArs = row.priceArs;
        target.listDate = listDate;
        if (row.brand) {
          target.brand = row.brand;
        }
        hasListChanges = true;
      }
      continue;
    }

    if (row.status === 'unchanged') {
      continue;
    }

    // status === 'new'
    const shouldMerge = Boolean(mergeSelections[row.rowIndex]) && Boolean(row.similarCandidate);
    if (shouldMerge && row.similarCandidate) {
      const targetId = row.similarCandidate.existingItem.id;
      const target = workingMap.get(targetId);
      if (target && !mergedTargetIds.has(targetId)) {
        mergedTargetIds.add(targetId);
        target.originalDescription = row.originalDescription;
        target.normalizedDescription = row.normalizedDescription;
        target.priceArs = row.priceArs;
        target.listDate = listDate;
        if (row.brand) {
          target.brand = row.brand;
        }
        hasListChanges = true;
        continue;
      }
    }

    // Si en el mismo archivo aparece repetido un ítem nuevo con la misma descripción normalizada, actualizar el recién creado
    const existingNewWithSameNorm = Array.from(workingMap.values()).find(
      (it) => it.normalizedDescription === row.normalizedDescription
    );
    if (existingNewWithSameNorm) {
      const brandDiffers = Boolean(row.brand && row.brand !== existingNewWithSameNorm.brand);
      if (
        existingNewWithSameNorm.priceArs !== row.priceArs ||
        existingNewWithSameNorm.originalDescription !== row.originalDescription ||
        existingNewWithSameNorm.listDate !== listDate ||
        brandDiffers
      ) {
        existingNewWithSameNorm.originalDescription = row.originalDescription;
        existingNewWithSameNorm.priceArs = row.priceArs;
        existingNewWithSameNorm.listDate = listDate;
        if (row.brand) {
          existingNewWithSameNorm.brand = row.brand;
        }
        hasListChanges = true;
      }
    } else {
      const newItem: PartItem = {
        id: generateItemId(),
        provider,
        category,
        ...(row.brand ? { brand: row.brand } : {}),
        originalDescription: row.originalDescription,
        normalizedDescription: row.normalizedDescription,
        priceArs: row.priceArs,
        listDate,
      };
      workingMap.set(newItem.id, newItem);
      hasListChanges = true;
    }
  }

  const nextItems = Array.from(workingMap.values());
  const serializedJson = JSON.stringify(nextItems);
  const byteSize = getUtf8ByteLength(serializedJson);

  return {
    nextItems,
    hasListChanges,
    serializedJson,
    byteSize,
    exceedsLimit: byteSize > MAX_FIRESTORE_LIST_BYTES,
  };
}

export function reportPartsFirestoreError(error: unknown, operationType: string, path: string | null): Error {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          displayName: p.displayName,
          email: p.email,
          photoUrl: p.photoURL,
        })) || [],
    },
  };
  console.error('Firestore Error (PartsCatalog): ', JSON.stringify(errInfo));
  return new Error(JSON.stringify(errInfo));
}
