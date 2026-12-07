import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Layers,
  PackageSearch,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { db } from '../firebase';
import { cn } from '../lib/utils';
import {
  applyPreviewToItems,
  buildImportPreview,
  DEFAULT_PART_CATEGORIES,
  detectColumnsAndHeader,
  formatArs,
  formatBytes,
  getDaysAgo,
  getListDocId,
  getTodayDateStr,
  getUtf8ByteLength,
  MAX_FIRESTORE_LIST_BYTES,
  normalizeText,
  parseArgentinePrice,
  parsePastedRows,
  PartItem,
  PARTS_CATALOG_COLLECTION,
  PARTS_META_DOC_ID,
  PartsCatalogMeta,
  PartsListDoc,
  PartsProvider,
  reportPartsFirestoreError,
} from '../partsLookupUtils';

interface PartsLookupModalProps {
  onClose: () => void;
  user: User;
}

type ActiveTab = 'buscar' | 'proveedores' | 'cargar' | 'categorias';
type ImportSource = 'excel' | 'sheets' | 'ai';

export const PartsLookupModal: React.FC<PartsLookupModalProps> = ({ onClose, user }) => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('buscar');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Datos sincronizados de Firestore (colección independiente partsCatalog)
  const [meta, setMeta] = useState<PartsCatalogMeta>({
    providers: [],
    categories: DEFAULT_PART_CATEGORIES,
  });
  const [metaExists, setMetaExists] = useState(false);
  const [lists, setLists] = useState<PartsListDoc[]>([]);

  useEffect(() => {
    const colRef = collection(db, PARTS_CATALOG_COLLECTION);
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        let foundMeta = false;
        const loadedLists: PartsListDoc[] = [];

        for (const d of snapshot.docs) {
          const data = d.data();
          if (d.id === PARTS_META_DOC_ID) {
            foundMeta = true;
            setMeta({
              providers: Array.isArray(data.providers) ? data.providers : [],
              categories:
                Array.isArray(data.categories) && data.categories.length > 0
                  ? data.categories
                  : DEFAULT_PART_CATEGORIES,
            });
          } else if (data.docType === 'list') {
            let parsedItems: PartItem[] = [];
            try {
              const raw = JSON.parse(data.itemsJson || '[]');
              if (Array.isArray(raw)) parsedItems = raw;
            } catch {
              parsedItems = [];
            }
            loadedLists.push({
              docId: d.id,
              provider: String(data.provider || ''),
              category: String(data.category || ''),
              items: parsedItems,
              lastListDate: String(data.lastListDate || ''),
              jsonBytes: getUtf8ByteLength(String(data.itemsJson || '[]')),
            });
          }
        }

        setMetaExists(foundMeta);
        if (!foundMeta) {
          setMeta({
            providers: [],
            categories: DEFAULT_PART_CATEGORIES,
          });
        }
        setLists(
          loadedLists.sort(
            (a, b) => a.provider.localeCompare(b.provider) || a.category.localeCompare(b.category)
          )
        );
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        const err = reportPartsFirestoreError(error, 'list', PARTS_CATALOG_COLLECTION);
        setBanner({ type: 'error', text: `Error al leer catálogo: ${err.message}` });
      }
    );

    return () => unsubscribe();
  }, []);

  const showToast = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    if (type === 'success') {
      setTimeout(() => {
        setBanner((prev) => (prev?.text === text ? null : prev));
      }, 4500);
    }
  };

  // Todos los ítems aplanados para el buscador
  const allItems = useMemo(() => lists.flatMap((l) => l.items), [lists]);

  // =========================================================================
  // TAB 1: BUSCAR
  // =========================================================================
  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState<string>('all');

  const searchResults = useMemo(() => {
    const tokens = normalizeText(searchQuery).split(' ').filter(Boolean);
    if (tokens.length === 0 && filterCategory === 'all') return [];

    const filtered = allItems.filter((item) => {
      if (filterCategory !== 'all' && item.category !== filterCategory) return false;
      if (tokens.length === 0) return true;
      const searchable = `${item.normalizedDescription} ${normalizeText(item.brand || '')}`.trim();
      return tokens.every((t) => searchable.includes(t));
    });

    return filtered.sort((a, b) => a.priceArs - b.priceArs);
  }, [allItems, searchQuery, filterCategory]);

  const showSearchBrandCol = useMemo(
    () => searchResults.some((item) => Boolean(item.brand && item.brand.trim().length > 0)),
    [searchResults]
  );

  const minPrice = searchResults.length > 0 ? searchResults[0].priceArs : 0;

  // =========================================================================
  // TAB 2: PROVEEDORES Y LISTAS CARGADAS
  // =========================================================================
  const [newProviderName, setNewProviderName] = useState('');
  const [confirmDeleteProvider, setConfirmDeleteProvider] = useState<string | null>(null);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState<string | null>(null);
  const [moveTargets, setMoveTargets] = useState<Record<string, string>>({});

  const saveMeta = async (nextMeta: PartsCatalogMeta) => {
    await setDoc(doc(db, PARTS_CATALOG_COLLECTION, PARTS_META_DOC_ID), {
      providers: nextMeta.providers,
      categories: nextMeta.categories,
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    });
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProviderName.trim();
    if (!trimmed) return;
    if (meta.providers.some((p) => normalizeText(p.name) === normalizeText(trimmed))) {
      showToast('error', 'Ya existe un proveedor con ese nombre.');
      return;
    }

    setSaving(true);
    try {
      const nextProviders: PartsProvider[] = [
        ...meta.providers,
        { name: trimmed, lastListDate: null },
      ].sort((a, b) => a.name.localeCompare(b.name));

      await saveMeta({ ...meta, providers: nextProviders });
      setNewProviderName('');
      showToast('success', `Proveedor "${trimmed}" agregado.`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'write', `${PARTS_CATALOG_COLLECTION}/meta`);
      showToast('error', `No se pudo agregar el proveedor: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProvider = async (providerName: string) => {
    setSaving(true);
    try {
      const batch = writeBatch(db);
      const nextProviders = meta.providers.filter((p) => p.name !== providerName);
      batch.set(doc(db, PARTS_CATALOG_COLLECTION, PARTS_META_DOC_ID), {
        providers: nextProviders,
        categories: meta.categories,
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      });

      // Eliminar todas las listas asociadas a este proveedor
      const providerLists = lists.filter((l) => l.provider === providerName);
      for (const l of providerLists) {
        batch.delete(doc(db, PARTS_CATALOG_COLLECTION, l.docId));
      }

      await batch.commit();
      setConfirmDeleteProvider(null);
      showToast('success', `Proveedor "${providerName}" y sus listas eliminados.`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'delete', PARTS_CATALOG_COLLECTION);
      showToast('error', `Error al eliminar proveedor: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleMoveListCategory = async (list: PartsListDoc) => {
    const targetCategory = moveTargets[list.docId];
    if (!targetCategory || targetCategory === list.category) return;

    setSaving(true);
    try {
      const targetDocId = getListDocId(list.provider, targetCategory);
      const existingTarget = lists.find((l) => l.docId === targetDocId);
      const mergedMap = new Map<string, PartItem>();

      if (existingTarget) {
        for (const it of existingTarget.items) {
          mergedMap.set(it.normalizedDescription, { ...it });
        }
      }

      for (const it of list.items) {
        const existing = mergedMap.get(it.normalizedDescription);
        if (existing) {
          // Conservar el más reciente
          if (it.listDate >= existing.listDate) {
            mergedMap.set(it.normalizedDescription, {
              ...it,
              id: existing.id,
              category: targetCategory,
            });
          }
        } else {
          mergedMap.set(it.normalizedDescription, {
            ...it,
            category: targetCategory,
          });
        }
      }

      const nextItems = Array.from(mergedMap.values());
      const json = JSON.stringify(nextItems);
      if (getUtf8ByteLength(json) > MAX_FIRESTORE_LIST_BYTES) {
        showToast('error', 'La lista combinada supera el límite de ~1 MiB en Firestore.');
        setSaving(false);
        return;
      }

      const batch = writeBatch(db);
      batch.set(doc(db, PARTS_CATALOG_COLLECTION, targetDocId), {
        docType: 'list',
        provider: list.provider,
        category: targetCategory,
        itemsJson: json,
        itemCount: nextItems.length,
        lastListDate: list.lastListDate || existingTarget?.lastListDate || getTodayDateStr(),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      });
      batch.delete(doc(db, PARTS_CATALOG_COLLECTION, list.docId));

      await batch.commit();
      setMoveTargets((prev) => {
        const copy = { ...prev };
        delete copy[list.docId];
        return copy;
      });
      showToast('success', `Lista movida a "${targetCategory}".`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'write', PARTS_CATALOG_COLLECTION);
      showToast('error', `Error al mover lista: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteList = async (list: PartsListDoc) => {
    setSaving(true);
    try {
      await deleteDoc(doc(db, PARTS_CATALOG_COLLECTION, list.docId));
      setConfirmDeleteListId(null);
      showToast('success', `Lista ${list.provider} - ${list.category} eliminada.`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'delete', `${PARTS_CATALOG_COLLECTION}/${list.docId}`);
      showToast('error', `Error al eliminar lista: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // =========================================================================
  // TAB 4: CATEGORÍAS
  // =========================================================================
  const [newCategoryName, setNewCategoryName] = useState('');

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    if (meta.categories.some((c) => normalizeText(c) === normalizeText(trimmed))) {
      showToast('error', 'Esa categoría ya existe.');
      return;
    }

    setSaving(true);
    try {
      await saveMeta({
        ...meta,
        categories: [...meta.categories, trimmed],
      });
      setNewCategoryName('');
      showToast('success', `Categoría "${trimmed}" agregada.`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'write', `${PARTS_CATALOG_COLLECTION}/meta`);
      showToast('error', `Error al agregar categoría: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCategory = async (categoryName: string) => {
    const usedByLists = lists.filter((l) => l.category === categoryName);
    if (usedByLists.length > 0) {
      showToast(
        'error',
        `No puedes eliminar "${categoryName}" porque tiene ${usedByLists.length} lista(s) cargada(s). Muévelas o elimínalas desde Proveedores.`
      );
      return;
    }

    setSaving(true);
    try {
      await saveMeta({
        ...meta,
        categories: meta.categories.filter((c) => c !== categoryName),
      });
      showToast('success', `Categoría "${categoryName}" eliminada.`);
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'write', `${PARTS_CATALOG_COLLECTION}/meta`);
      showToast('error', `Error al eliminar categoría: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // =========================================================================
  // TAB 3: CARGAR LISTA (EXCEL/CSV, SHEETS, PDF/FOTO IA)
  // =========================================================================
  const [importProvider, setImportProvider] = useState('');
  const [importCategory, setImportCategory] = useState('');
  const [importSource, setImportSource] = useState<ImportSource>('excel');

  // Datos tabulares crudos (para Excel/CSV y Google Sheets)
  const [workbookSheets, setWorkbookSheets] = useState<Record<string, string[][]>>({});
  const [selectedSheetName, setSelectedSheetName] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [rawRows, setRawRows] = useState<string[][]>([]);
  const [descCol, setDescCol] = useState(0);
  const [priceCol, setPriceCol] = useState(1);
  const [brandCol, setBrandCol] = useState(-1);
  const [hasHeader, setHasHeader] = useState(true);
  const [loadedFileName, setLoadedFileName] = useState('');

  // Datos extraídos por IA (PDF o Imagen)
  const [aiEntries, setAiEntries] = useState<Array<{ description: string; priceRaw: string; brand?: string }>>([]);
  const [aiLoading, setAiLoading] = useState(false);

  // Casillas "¿Es el mismo que…? Unir" (desmarcadas por defecto)
  const [mergeSelections, setMergeSelections] = useState<Record<number, boolean>>({});

  const todayDate = getTodayDateStr();

  const applyTabularRows = (rows: string[][]) => {
    setRawRows(rows);
    const detected = detectColumnsAndHeader(rows);
    setDescCol(detected.descCol);
    setPriceCol(detected.priceCol);
    setBrandCol(detected.brandCol);
    setHasHeader(detected.hasHeader);
    setMergeSelections({});
  };

  const handleExcelFile = async (file: File) => {
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const sheetsData: Record<string, string[][]> = {};
      for (const name of wb.SheetNames) {
        const ws = wb.Sheets[name];
        const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
          header: 1,
          raw: false,
          defval: '',
        });
        const cleanRows = rows
          .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
          .filter((r) => r.some((cell) => cell.length > 0));
        sheetsData[name] = cleanRows;
      }
      const firstSheet = wb.SheetNames[0] || '';
      setWorkbookSheets(sheetsData);
      setSelectedSheetName(firstSheet);
      setLoadedFileName(file.name);
      applyTabularRows(sheetsData[firstSheet] || []);
    } catch (error) {
      console.error(error);
      showToast('error', 'No se pudo leer el archivo Excel/CSV. Verifica el formato.');
    }
  };

  const handleSheetChange = (sheetName: string) => {
    setSelectedSheetName(sheetName);
    applyTabularRows(workbookSheets[sheetName] || []);
  };

  const handlePastedTextChange = (text: string) => {
    setPastedText(text);
    const rows = parsePastedRows(text);
    applyTabularRows(rows);
  };

  const handleAiMediaFile = async (file: File) => {
    setAiLoading(true);
    setLoadedFileName(file.name);
    setAiEntries([]);
    setMergeSelections({});

    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
        reader.readAsDataURL(file);
      });

      const response = await fetch('/api/parts-lookup/parse-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: base64,
          mimeType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
          fileName: file.name,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Error al analizar el archivo con IA.');
      }

      const extracted = Array.isArray(data.items) ? data.items : [];
      if (extracted.length === 0) {
        showToast('error', 'La IA no detectó ítems con precios en ese archivo.');
      } else {
        showToast('success', `IA extrajo ${extracted.length} filas. Revisa la vista previa antes de guardar.`);
      }
      setAiEntries(
        extracted.map((it: { description?: string; priceRaw?: string; brand?: string }) => ({
          description: String(it.description || ''),
          priceRaw: String(it.priceRaw || ''),
          brand: it.brand ? String(it.brand).trim() || undefined : undefined,
        }))
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Error al procesar archivo con IA.';
      showToast('error', msg);
    } finally {
      setAiLoading(false);
    }
  };

  const maxColCount = useMemo(
    () => Math.max(...rawRows.map((r) => r.length), 0),
    [rawRows]
  );

  const rawEntriesForPreview = useMemo(() => {
    if (importSource === 'ai') {
      return aiEntries;
    }
    if (rawRows.length === 0) return [];
    const dataRows = hasHeader ? rawRows.slice(1) : rawRows;
    return dataRows.map((row) => ({
      description: String(row[descCol] ?? ''),
      priceRaw: String(row[priceCol] ?? ''),
      brand: brandCol >= 0 ? String(row[brandCol] ?? '').trim() : undefined,
    }));
  }, [importSource, aiEntries, rawRows, hasHeader, descCol, priceCol, brandCol]);

  const targetExistingList = useMemo(() => {
    if (!importProvider || !importCategory) return undefined;
    const targetDocId = getListDocId(importProvider, importCategory);
    return lists.find((l) => l.docId === targetDocId);
  }, [lists, importProvider, importCategory]);

  const previewRows = useMemo(() => {
    if (!importProvider || !importCategory || rawEntriesForPreview.length === 0) return [];
    return buildImportPreview(rawEntriesForPreview, targetExistingList?.items || []);
  }, [importProvider, importCategory, rawEntriesForPreview, targetExistingList]);

  const showPreviewBrandCol = useMemo(
    () => brandCol >= 0 || previewRows.some((r) => Boolean(r.brand)),
    [brandCol, previewRows]
  );

  const previewSummary = useMemo(() => {
    let total = previewRows.length;
    let newCount = 0;
    let updateCount = 0;
    let unchangedCount = 0;
    let invalidCount = 0;
    let similarCount = 0;
    let mergedCount = 0;

    for (const r of previewRows) {
      if (r.status === 'new') {
        if (r.similarCandidate && mergeSelections[r.rowIndex]) {
          mergedCount++;
        } else {
          newCount++;
        }
        if (r.similarCandidate) similarCount++;
      } else if (r.status === 'update') {
        updateCount++;
      } else if (r.status === 'unchanged') {
        unchangedCount++;
      } else {
        invalidCount++;
      }
    }

    return {
      total,
      newCount,
      updateCount,
      unchangedCount,
      invalidCount,
      similarCount,
      mergedCount,
    };
  }, [previewRows, mergeSelections]);

  const projectedSave = useMemo(() => {
    if (!importProvider || !importCategory || previewRows.length === 0) {
      return null;
    }
    return applyPreviewToItems(
      targetExistingList?.items || [],
      previewRows,
      mergeSelections,
      importProvider,
      importCategory,
      todayDate
    );
  }, [targetExistingList, previewRows, mergeSelections, importProvider, importCategory, todayDate]);

  const resetImportState = () => {
    setWorkbookSheets({});
    setSelectedSheetName('');
    setPastedText('');
    setRawRows([]);
    setBrandCol(-1);
    setAiEntries([]);
    setLoadedFileName('');
    setMergeSelections({});
  };

  const handleConfirmImport = async () => {
    if (!importProvider || !importCategory || !projectedSave) return;
    if (projectedSave.exceedsLimit) {
      showToast('error', 'La lista supera el límite seguro de ~1 MiB en Firestore y no puede guardarse.');
      return;
    }

    const docId = getListDocId(importProvider, importCategory);
    const currentProvider = meta.providers.find((p) => p.name === importProvider);
    const providerDateChanged = !metaExists || currentProvider?.lastListDate !== todayDate;
    const listChanged = projectedSave.hasListChanges;

    if (!listChanged && !providerDateChanged) {
      showToast('success', 'No hubo cambios nuevos para escribir en Firestore.');
      return;
    }

    setSaving(true);
    try {
      const batch = writeBatch(db);

      // Escribir solo el documento de lista si realmente cambió
      if (listChanged) {
        batch.set(doc(db, PARTS_CATALOG_COLLECTION, docId), {
          docType: 'list',
          provider: importProvider,
          category: importCategory,
          itemsJson: projectedSave.serializedJson,
          itemCount: projectedSave.nextItems.length,
          lastListDate: todayDate,
          updatedAt: serverTimestamp(),
          updatedBy: user.uid,
        });
      }

      // Escribir solo el doc meta si cambió la fecha del proveedor o meta no existía
      if (providerDateChanged) {
        const nextProviders = meta.providers.map((p) =>
          p.name === importProvider ? { ...p, lastListDate: todayDate } : p
        );
        batch.set(doc(db, PARTS_CATALOG_COLLECTION, PARTS_META_DOC_ID), {
          providers: nextProviders,
          categories: meta.categories,
          updatedAt: serverTimestamp(),
          updatedBy: user.uid,
        });
      }

      await batch.commit();
      resetImportState();
      showToast(
        'success',
        `Lista "${importProvider} - ${importCategory}" guardada (${projectedSave.nextItems.length} ítems totales).`
      );
    } catch (error) {
      const err = reportPartsFirestoreError(error, 'write', PARTS_CATALOG_COLLECTION);
      showToast('error', `Error al guardar en Firestore: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // =========================================================================
  // RENDER
  // =========================================================================
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="bg-white w-full max-w-6xl h-[90vh] rounded-2xl border border-slate-300 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 bg-[#00aeef]/10 rounded-xl flex items-center justify-center border border-[#00aeef]/20">
              <PackageSearch className="w-6 h-6 text-[#00aeef]" />
            </div>
            <div>
              <h2 className="font-black text-lg sm:text-xl text-slate-950 tracking-tight">
                Consulta de Repuestos
              </h2>
              <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest">
                Base independiente de listas de precios (ARS) · {allItems.length} ítems en {lists.length} listas
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-200/70 rounded-full text-slate-600 transition-colors"
            title="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 bg-white px-4 overflow-x-auto">
          {[
            { id: 'buscar' as const, label: 'Buscar', icon: Search },
            { id: 'proveedores' as const, label: 'Proveedores', icon: Users },
            { id: 'cargar' as const, label: 'Cargar lista', icon: Upload },
            { id: 'categorias' as const, label: 'Categorías', icon: Tag },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'flex items-center gap-2 px-5 py-3.5 text-[11px] font-black uppercase tracking-widest border-b-2 transition-all whitespace-nowrap',
                  active
                    ? 'border-[#00aeef] text-[#00aeef] bg-[#00aeef]/5'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-50'
                )}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status Banner */}
        {banner && (
          <div
            className={cn(
              'mx-6 mt-4 px-4 py-3 rounded-xl border flex items-center justify-between text-xs font-bold',
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            )}
          >
            <div className="flex items-center gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button onClick={() => setBanner(null)} className="p-1 hover:opacity-70">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-50/50">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full gap-3">
              <RefreshCw className="w-8 h-8 text-[#00aeef] animate-spin" />
              <p className="text-xs font-black text-slate-400 uppercase tracking-widest">
                Cargando catálogo de repuestos...
              </p>
            </div>
          ) : (
            <>
              {/* =========================================================
                  PANTALLA 1: BUSCAR
                 ========================================================= */}
              {activeTab === 'buscar' && (
                <div className="space-y-5">
                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row gap-3">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Buscar por modelo, marca o repuesto (ej: modulo samsung a54)..."
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl pl-10 pr-4 py-2.5 text-sm font-medium text-slate-900 focus:outline-none focus:border-[#00aeef]"
                        autoFocus
                      />
                    </div>
                    <select
                      value={filterCategory}
                      onChange={(e) => setFilterCategory(e.target.value)}
                      className="bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-800 focus:outline-none focus:border-[#00aeef] min-w-[200px]"
                    >
                      <option value="all">Todas las categorías</option>
                      {meta.categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  {normalizeText(searchQuery).length === 0 && filterCategory === 'all' ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
                      <PackageSearch className="w-12 h-12 text-slate-300 mx-auto" />
                      <p className="text-sm font-bold text-slate-700">
                        Escribí el modelo, marca o tipo de repuesto, o seleccioná una categoría.
                      </p>
                      <p className="text-xs text-slate-400">
                        Coincide si aparecen todas las palabras escritas. Los precios se ordenan del más barato al más caro.
                      </p>
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
                      <Search className="w-10 h-10 text-slate-300 mx-auto" />
                      <p className="text-sm font-bold text-slate-600">No se encontraron repuestos coincidentes</p>
                      <p className="text-xs text-slate-400">Prueba con menos palabras o cambia el filtro de categoría.</p>
                    </div>
                  ) : (
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
                        <span className="text-[11px] font-black text-slate-600 uppercase tracking-widest">
                          {searchResults.length} resultado(s) ordenados por menor precio
                        </span>
                        <span className="text-[11px] font-bold text-emerald-700">
                          Mejor precio: {formatArs(minPrice)}
                        </span>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-50/40">
                              <th className="py-3 px-4">Descripción</th>
                              {showSearchBrandCol && <th className="py-3 px-4">Marca</th>}
                              <th className="py-3 px-4">Proveedor</th>
                              <th className="py-3 px-4">Categoría</th>
                              <th className="py-3 px-4 text-right">Precio (ARS)</th>
                              <th className="py-3 px-4">Antigüedad</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {searchResults.map((item) => {
                              const isCheapest = Math.abs(item.priceArs - minPrice) < 0.005;
                              const daysAgo = getDaysAgo(item.listDate);
                              const isStale = daysAgo > 30;
                              const ageLabel =
                                daysAgo === 0
                                  ? 'Hoy'
                                  : daysAgo === 1
                                    ? 'Hace 1 día'
                                    : `Hace ${daysAgo} días`;

                              return (
                                <tr
                                  key={item.id}
                                  className={cn(
                                    'transition-colors',
                                    isCheapest ? 'bg-emerald-50/70 hover:bg-emerald-50' : 'hover:bg-slate-50'
                                  )}
                                >
                                  <td className="py-3 px-4 font-bold text-slate-900">
                                    <div className="flex items-center gap-2">
                                      <span>{item.originalDescription}</span>
                                      {isCheapest && (
                                        <span className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[9px] font-black uppercase tracking-wider shrink-0">
                                          Más barato
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  {showSearchBrandCol && (
                                    <td className="py-3 px-4 font-semibold text-slate-700 whitespace-nowrap">
                                      {item.brand ? (
                                        <span className="px-2 py-0.5 bg-slate-100 text-slate-800 rounded-md text-[11px] font-bold">
                                          {item.brand}
                                        </span>
                                      ) : (
                                        <span className="text-slate-300">—</span>
                                      )}
                                    </td>
                                  )}
                                  <td className="py-3 px-4 font-semibold text-slate-700">{item.provider}</td>
                                  <td className="py-3 px-4">
                                    <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md text-[10px] font-bold">
                                      {item.category}
                                    </span>
                                  </td>
                                  <td
                                    className={cn(
                                      'py-3 px-4 text-right font-black text-sm whitespace-nowrap',
                                      isCheapest ? 'text-emerald-700' : 'text-slate-900'
                                    )}
                                  >
                                    {formatArs(item.priceArs)}
                                  </td>
                                  <td className="py-3 px-4 whitespace-nowrap">
                                    <span
                                      className={cn(
                                        'px-2 py-1 rounded-lg text-[10px] font-bold border',
                                        isStale
                                          ? 'bg-red-50 text-red-700 border-red-200'
                                          : 'bg-slate-50 text-slate-600 border-slate-200'
                                      )}
                                      title={`Fecha lista: ${item.listDate}`}
                                    >
                                      {ageLabel}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
                  PANTALLA 2: PROVEEDORES Y LISTAS CARGADAS
                 ========================================================= */}
              {activeTab === 'proveedores' && (
                <div className="space-y-6">
                  {/* Alta de Proveedor */}
                  <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-widest">
                      Alta y Baja de Proveedores
                    </h3>
                    <form onSubmit={handleAddProvider} className="flex flex-col sm:flex-row gap-3">
                      <input
                        type="text"
                        value={newProviderName}
                        onChange={(e) => setNewProviderName(e.target.value)}
                        placeholder="Nombre del proveedor..."
                        className="flex-1 bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-medium focus:outline-none focus:border-[#00aeef]"
                      />
                      <button
                        type="submit"
                        disabled={!newProviderName.trim() || saving}
                        className="px-5 py-2.5 bg-[#00aeef] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#0088cc] disabled:opacity-40 inline-flex items-center justify-center gap-2"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Agregar Proveedor</span>
                      </button>
                    </form>

                    {meta.providers.length === 0 ? (
                      <p className="text-xs text-slate-400 italic py-2">
                        Todavía no hay proveedores cargados.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
                        {meta.providers.map((p) => (
                          <div
                            key={p.name}
                            className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-black text-slate-900 truncate">{p.name}</p>
                              <p className="text-[10px] text-slate-500 font-semibold">
                                Última lista: {p.lastListDate || 'Sin listas'}
                              </p>
                            </div>
                            {confirmDeleteProvider === p.name ? (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  onClick={() => handleDeleteProvider(p.name)}
                                  disabled={saving}
                                  className="px-2 py-1 bg-red-600 text-white rounded-lg text-[10px] font-black"
                                >
                                  Borrar
                                </button>
                                <button
                                  onClick={() => setConfirmDeleteProvider(null)}
                                  className="px-2 py-1 bg-slate-200 text-slate-700 rounded-lg text-[10px] font-bold"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setConfirmDeleteProvider(p.name)}
                                className="p-1.5 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded-lg transition-colors shrink-0"
                                title="Eliminar proveedor y sus listas"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Tabla de Listas Cargadas */}
                  <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <FolderKanban className="w-4 h-4 text-[#00aeef]" />
                        <h3 className="text-xs font-black text-slate-800 uppercase tracking-widest">
                          Listas Cargadas ({lists.length})
                        </h3>
                      </div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase">
                        1 documento Firestore por Proveedor + Categoría
                      </span>
                    </div>

                    {lists.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-400">
                        No hay listas cargadas aún.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-50">
                              <th className="py-3 px-4">Proveedor</th>
                              <th className="py-3 px-4">Categoría Actual</th>
                              <th className="py-3 px-4">Ítems</th>
                              <th className="py-3 px-4">Última Lista</th>
                              <th className="py-3 px-4">Peso Doc</th>
                              <th className="py-3 px-4">Mover a otra categoría</th>
                              <th className="py-3 px-4 text-right">Eliminar</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {lists.map((list) => {
                              const selectedTarget = moveTargets[list.docId] || '';
                              return (
                                <tr key={list.docId} className="hover:bg-slate-50/70">
                                  <td className="py-3 px-4 font-black text-slate-900">{list.provider}</td>
                                  <td className="py-3 px-4">
                                    <span className="px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-100 rounded-lg text-[10px] font-black uppercase">
                                      {list.category}
                                    </span>
                                  </td>
                                  <td className="py-3 px-4 font-bold text-slate-700">{list.items.length}</td>
                                  <td className="py-3 px-4 text-slate-600 font-medium">{list.lastListDate}</td>
                                  <td className="py-3 px-4 text-slate-500 font-mono text-[11px]">
                                    {formatBytes(list.jsonBytes)}
                                  </td>
                                  <td className="py-3 px-4">
                                    <div className="flex items-center gap-2">
                                      <select
                                        value={selectedTarget}
                                        onChange={(e) =>
                                          setMoveTargets((prev) => ({
                                            ...prev,
                                            [list.docId]: e.target.value,
                                          }))
                                        }
                                        className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                                      >
                                        <option value="">Elegir destino...</option>
                                        {meta.categories
                                          .filter((c) => c !== list.category)
                                          .map((c) => (
                                            <option key={c} value={c}>
                                              {c}
                                            </option>
                                          ))}
                                      </select>
                                      <button
                                        onClick={() => handleMoveListCategory(list)}
                                        disabled={!selectedTarget || saving}
                                        className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-slate-800 disabled:opacity-30 inline-flex items-center gap-1"
                                      >
                                        <span>Mover</span>
                                        <ArrowRight className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </td>
                                  <td className="py-3 px-4 text-right">
                                    {confirmDeleteListId === list.docId ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          onClick={() => handleDeleteList(list)}
                                          disabled={saving}
                                          className="px-2.5 py-1 bg-red-600 text-white rounded-lg text-[10px] font-black"
                                        >
                                          Confirmar
                                        </button>
                                        <button
                                          onClick={() => setConfirmDeleteListId(null)}
                                          className="px-2 py-1 bg-slate-200 text-slate-700 rounded-lg text-[10px] font-bold"
                                        >
                                          No
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        onClick={() => setConfirmDeleteListId(list.docId)}
                                        className="p-1.5 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded-lg transition-colors"
                                        title="Eliminar lista"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* =========================================================
                  PANTALLA 3: CARGAR LISTA
                 ========================================================= */}
              {activeTab === 'cargar' && (
                <div className="space-y-5">
                  {/* Configuración obligatoria de Proveedor, Categoría y Fecha */}
                  <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5">
                        1. Proveedor (obligatorio)
                      </label>
                      <select
                        value={importProvider}
                        onChange={(e) => {
                          setImportProvider(e.target.value);
                          setMergeSelections({});
                        }}
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#00aeef]"
                      >
                        <option value="">Seleccionar proveedor...</option>
                        {meta.providers.map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      {meta.providers.length === 0 && (
                        <button
                          onClick={() => setActiveTab('proveedores')}
                          className="text-[10px] font-bold text-[#00aeef] hover:underline mt-1"
                        >
                          + Crear primer proveedor
                        </button>
                      )}
                    </div>

                    <div>
                      <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5">
                        2. Categoría manual (obligatoria)
                      </label>
                      <select
                        value={importCategory}
                        onChange={(e) => {
                          setImportCategory(e.target.value);
                          setMergeSelections({});
                        }}
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#00aeef]"
                      >
                        <option value="">Elegir categoría a mano...</option>
                        {meta.categories.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1.5">
                        3. Fecha automática de lista
                      </label>
                      <div className="bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-black text-slate-700">
                        {todayDate}
                      </div>
                    </div>
                  </div>

                  {/* Selector de Fuente */}
                  <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                    <div className="flex flex-wrap gap-2">
                      {[
                        { id: 'excel' as const, label: 'Archivo Excel / CSV', icon: FileSpreadsheet },
                        { id: 'sheets' as const, label: 'Pegar desde Google Sheets', icon: Layers },
                        { id: 'ai' as const, label: 'PDF o Foto con IA', icon: Sparkles },
                      ].map((src) => {
                        const Icon = src.icon;
                        const active = importSource === src.id;
                        return (
                          <button
                            key={src.id}
                            onClick={() => {
                              setImportSource(src.id);
                              resetImportState();
                            }}
                            className={cn(
                              'px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider border transition-all inline-flex items-center gap-2',
                              active
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                            )}
                          >
                            <Icon className="w-4 h-4" />
                            <span>{src.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Fuente 1: Excel / CSV */}
                    {importSource === 'excel' && (
                      <div className="space-y-4">
                        <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-2xl p-6 bg-slate-50 hover:border-[#00aeef] cursor-pointer transition-colors">
                          <FileSpreadsheet className="w-8 h-8 text-[#00aeef] mb-2" />
                          <span className="text-xs font-black text-slate-800">
                            {loadedFileName ? `Archivo cargado: ${loadedFileName}` : 'Seleccionar archivo .xlsx, .xls o .csv'}
                          </span>
                          <span className="text-[10px] text-slate-500 mt-1">
                            Las columnas de descripción y precio se detectan automáticamente
                          </span>
                          <input
                            type="file"
                            accept=".xlsx,.xls,.csv"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleExcelFile(file);
                              e.target.value = '';
                            }}
                          />
                        </label>

                        {Object.keys(workbookSheets).length > 1 && (
                          <div className="flex items-center gap-3">
                            <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                              Hoja del Excel:
                            </span>
                            <select
                              value={selectedSheetName}
                              onChange={(e) => handleSheetChange(e.target.value)}
                              className="bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold"
                            >
                              {Object.keys(workbookSheets).map((name) => (
                                <option key={name} value={name}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Fuente 2: Google Sheets */}
                    {importSource === 'sheets' && (
                      <div className="space-y-2">
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block">
                          Pegá las filas copiadas desde Google Sheets (Ctrl+V / Cmd+V)
                        </label>
                        <textarea
                          value={pastedText}
                          onChange={(e) => handlePastedTextChange(e.target.value)}
                          rows={6}
                          placeholder={'Ejemplo:\nMódulo Samsung A54 OLED Original\t$ 45.500\nMódulo Motorola G84\t38200,50'}
                          className="w-full bg-slate-50 border border-slate-300 rounded-xl p-3.5 text-xs font-mono focus:outline-none focus:border-[#00aeef]"
                        />
                      </div>
                    )}

                    {/* Fuente 3: PDF / Foto con IA */}
                    {importSource === 'ai' && (
                      <div className="space-y-3">
                        <label className="flex flex-col items-center justify-center border-2 border-dashed border-purple-300 rounded-2xl p-6 bg-purple-50/40 hover:border-purple-500 cursor-pointer transition-colors">
                          {aiLoading ? (
                            <>
                              <RefreshCw className="w-8 h-8 text-purple-600 animate-spin mb-2" />
                              <span className="text-xs font-black text-purple-900">
                                Analizando {loadedFileName} con IA...
                              </span>
                              <span className="text-[10px] text-purple-600 mt-1">
                                Extrayendo descripciones y precios hacia la vista previa
                              </span>
                            </>
                          ) : (
                            <>
                              <FileText className="w-8 h-8 text-purple-600 mb-2" />
                              <span className="text-xs font-black text-slate-800">
                                {loadedFileName
                                  ? `Procesado: ${loadedFileName} (${aiEntries.length} filas extraídas)`
                                  : 'Subir PDF o foto de lista de precios'}
                              </span>
                              <span className="text-[10px] text-slate-500 mt-1">
                                Formatos admitidos: PDF, JPG, PNG, WEBP. El resultado alimenta la misma vista previa.
                              </span>
                            </>
                          )}
                          <input
                            type="file"
                            accept=".pdf,image/*"
                            className="hidden"
                            disabled={aiLoading}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleAiMediaFile(file);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>
                    )}

                    {/* Mapeo de columnas para Excel / Sheets */}
                    {importSource !== 'ai' && rawRows.length > 0 && (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-4">
                        <div>
                          <label className="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">
                            Columna Descripción
                          </label>
                          <select
                            value={descCol}
                            onChange={(e) => setDescCol(Number(e.target.value))}
                            className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-bold"
                          >
                            {Array.from({ length: maxColCount }, (_, idx) => (
                              <option key={idx} value={idx}>
                                Columna {idx + 1} ({(rawRows[0]?.[idx] || '').slice(0, 22) || 'Vacía'})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">
                            Columna Marca (opcional)
                          </label>
                          <select
                            value={brandCol}
                            onChange={(e) => setBrandCol(Number(e.target.value))}
                            className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-bold"
                          >
                            <option value={-1}>Sin columna (no obligatorio)</option>
                            {Array.from({ length: maxColCount }, (_, idx) => (
                              <option key={idx} value={idx}>
                                Columna {idx + 1} ({(rawRows[0]?.[idx] || '').slice(0, 22) || 'Vacía'})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">
                            Columna Precio (ARS)
                          </label>
                          <select
                            value={priceCol}
                            onChange={(e) => setPriceCol(Number(e.target.value))}
                            className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-bold"
                          >
                            {Array.from({ length: maxColCount }, (_, idx) => (
                              <option key={idx} value={idx}>
                                Columna {idx + 1} ({(rawRows[0]?.[idx] || '').slice(0, 22) || 'Vacía'})
                              </option>
                            ))}
                          </select>
                        </div>

                        <label className="flex items-center gap-2 cursor-pointer pt-4">
                          <input
                            type="checkbox"
                            checked={hasHeader}
                            onChange={(e) => setHasHeader(e.target.checked)}
                            className="w-4 h-4 rounded border-slate-300 text-[#00aeef]"
                          />
                          <span className="text-xs font-bold text-slate-700">Primera fila son títulos</span>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Vista Previa Completa */}
                  {rawEntriesForPreview.length > 0 && (!importProvider || !importCategory) && (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs font-bold text-amber-800 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Elegí un Proveedor y una Categoría arriba para ver la vista previa comparada y guardar.</span>
                    </div>
                  )}

                  {previewRows.length > 0 && projectedSave && (
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                      {/* Resumen con Totales */}
                      <div className="p-5 border-b border-slate-200 bg-slate-50/70 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h3 className="text-xs font-black text-slate-900 uppercase tracking-widest">
                              Vista Previa Completa · {importProvider} / {importCategory}
                            </h3>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Los ítems existentes que no figuran en esta carga se conservan intactos.
                            </p>
                          </div>

                          <div className="text-right">
                            <span
                              className={cn(
                                'px-3 py-1 rounded-lg text-[10px] font-black border',
                                projectedSave.exceedsLimit
                                  ? 'bg-red-50 border-red-300 text-red-700'
                                  : 'bg-white border-slate-200 text-slate-600'
                              )}
                            >
                              Tamaño documento: {formatBytes(projectedSave.byteSize)} / ~1 MiB
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                          <div className="p-3 rounded-xl bg-white border border-slate-200">
                            <p className="text-[9px] font-black text-slate-400 uppercase">Total filas</p>
                            <p className="text-lg font-black text-slate-900">{previewSummary.total}</p>
                          </div>
                          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                            <p className="text-[9px] font-black text-blue-600 uppercase">Nuevos</p>
                            <p className="text-lg font-black text-blue-800">{previewSummary.newCount}</p>
                          </div>
                          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                            <p className="text-[9px] font-black text-amber-600 uppercase">Actualizan</p>
                            <p className="text-lg font-black text-amber-800">{previewSummary.updateCount}</p>
                          </div>
                          <div className="p-3 rounded-xl bg-purple-50 border border-purple-200">
                            <p className="text-[9px] font-black text-purple-600 uppercase">Unidos</p>
                            <p className="text-lg font-black text-purple-800">
                              {previewSummary.mergedCount} / {previewSummary.similarCount}
                            </p>
                          </div>
                          <div className="p-3 rounded-xl bg-slate-100 border border-slate-200">
                            <p className="text-[9px] font-black text-slate-500 uppercase">Sin cambios</p>
                            <p className="text-lg font-black text-slate-700">{previewSummary.unchangedCount}</p>
                          </div>
                          <div className="p-3 rounded-xl bg-red-50 border border-red-200">
                            <p className="text-[9px] font-black text-red-600 uppercase">No válidos</p>
                            <p className="text-lg font-black text-red-700">{previewSummary.invalidCount}</p>
                          </div>
                        </div>

                        {projectedSave.exceedsLimit && (
                          <div className="p-3.5 rounded-xl bg-red-50 border border-red-300 text-red-800 text-xs font-bold flex items-center gap-2">
                            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
                            <span>
                              Advertencia: esta lista ({formatBytes(projectedSave.byteSize)}) supera el límite de ~1 MiB por documento en Firestore. Dividí los ítems en otra categoría antes de guardar.
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Tabla completa con scroll */}
                      <div className="max-h-[400px] overflow-y-auto overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead className="sticky top-0 bg-slate-100 z-10 border-b border-slate-200">
                            <tr className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                              <th className="py-2.5 px-3 w-12">#</th>
                              <th className="py-2.5 px-3">Descripción</th>
                              {showPreviewBrandCol && <th className="py-2.5 px-3">Marca</th>}
                              <th className="py-2.5 px-3 text-right">Precio ARS</th>
                              <th className="py-2.5 px-3">Estado</th>
                              <th className="py-2.5 px-3">Detalle / Similitud</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {previewRows.map((row) => {
                              const isMerged =
                                row.status === 'new' &&
                                Boolean(row.similarCandidate) &&
                                Boolean(mergeSelections[row.rowIndex]);

                              return (
                                <tr
                                  key={row.rowIndex}
                                  className={cn(
                                    row.status === 'invalid' && 'bg-red-50/40 text-slate-400',
                                    isMerged && 'bg-purple-50/40'
                                  )}
                                >
                                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400">
                                    {row.rowIndex}
                                  </td>
                                  <td className="py-2.5 px-3 font-bold text-slate-800">
                                    {row.originalDescription || <span className="italic text-slate-400">(vacío)</span>}
                                  </td>
                                  {showPreviewBrandCol && (
                                    <td className="py-2.5 px-3 font-semibold text-slate-600 whitespace-nowrap">
                                      {row.brand || <span className="text-slate-300">—</span>}
                                    </td>
                                  )}
                                  <td className="py-2.5 px-3 text-right font-black whitespace-nowrap">
                                    {row.priceArs !== null ? (
                                      formatArs(row.priceArs)
                                    ) : (
                                      <span className="text-red-500 font-normal">{row.priceRaw || '—'}</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    {row.status === 'new' && !isMerged && (
                                      <span className="px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 text-[10px] font-black uppercase">
                                        Nuevo
                                      </span>
                                    )}
                                    {isMerged && (
                                      <span className="px-2 py-0.5 rounded-md bg-purple-100 text-purple-800 text-[10px] font-black uppercase">
                                        Une y Actualiza
                                      </span>
                                    )}
                                    {row.status === 'update' && (
                                      <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-black uppercase">
                                        Actualiza
                                      </span>
                                    )}
                                    {row.status === 'unchanged' && (
                                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-black uppercase">
                                        Sin cambios
                                      </span>
                                    )}
                                    {row.status === 'invalid' && (
                                      <span className="px-2 py-0.5 rounded-md bg-red-100 text-red-700 text-[10px] font-black uppercase">
                                        No válido
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    {row.status === 'update' && (
                                      <div className="space-y-0.5 text-[11px] font-semibold text-amber-800">
                                        {row.previousPrice !== undefined &&
                                          row.priceArs !== null &&
                                          Math.abs(row.previousPrice - row.priceArs) >= 0.005 && (
                                            <div>
                                              Anterior: <span className="line-through">{formatArs(row.previousPrice)}</span> →{' '}
                                              {formatArs(row.priceArs)}
                                            </div>
                                          )}
                                        {row.brand && row.brand !== (row.previousBrand || '') && (
                                          <div>
                                            Marca:{' '}
                                            {row.previousBrand ? (
                                              <span className="line-through">{row.previousBrand}</span>
                                            ) : (
                                              '(sin marca)'
                                            )}{' '}
                                            → {row.brand}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    {row.status === 'invalid' && (
                                      <span className="text-[11px] text-red-600">{row.invalidReason}</span>
                                    )}
                                    {row.status === 'new' && row.similarCandidate && (
                                      <label className="flex items-start gap-2 cursor-pointer p-1.5 rounded-lg bg-purple-50 border border-purple-200">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(mergeSelections[row.rowIndex])}
                                          onChange={(e) =>
                                            setMergeSelections((prev) => ({
                                              ...prev,
                                              [row.rowIndex]: e.target.checked,
                                            }))
                                          }
                                          className="mt-0.5 w-3.5 h-3.5 rounded border-purple-300 text-purple-600"
                                        />
                                        <span className="text-[11px] text-purple-900 font-semibold leading-snug">
                                          ¿Es el mismo que{' '}
                                          <strong className="font-black">
                                            "{row.similarCandidate.existingItem.originalDescription}"
                                          </strong>{' '}
                                          ({formatArs(row.similarCandidate.existingItem.priceArs)})?{' '}
                                          <strong className="underline">Unir</strong>{' '}
                                          <span className="text-purple-600">
                                            ({Math.round(row.similarCandidate.similarity * 100)}% similitud)
                                          </span>
                                        </span>
                                      </label>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Botón Confirmar */}
                      <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                        <button
                          onClick={resetImportState}
                          className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-100"
                        >
                          Limpiar carga
                        </button>
                        <button
                          onClick={handleConfirmImport}
                          disabled={saving || projectedSave.exceedsLimit}
                          className="px-6 py-3 bg-[#00aeef] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#0088cc] disabled:opacity-40 shadow-lg shadow-[#00aeef]/20 inline-flex items-center gap-2"
                        >
                          <Check className="w-4 h-4" />
                          <span>{saving ? 'Guardando en lotes...' : 'Confirmar y Guardar Lista'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
                  PANTALLA 4: CATEGORÍAS
                 ========================================================= */}
              {activeTab === 'categorias' && (
                <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-5">
                  <div>
                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-widest">
                      Categorías de Repuestos
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      La categoría se selecciona manualmente al cargar cada lista. No se detecta por palabras clave.
                    </p>
                  </div>

                  <form onSubmit={handleAddCategory} className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="text"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Nueva categoría..."
                      className="flex-1 bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-medium focus:outline-none focus:border-[#00aeef]"
                    />
                    <button
                      type="submit"
                      disabled={!newCategoryName.trim() || saving}
                      className="px-5 py-2.5 bg-[#00aeef] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#0088cc] disabled:opacity-40 inline-flex items-center justify-center gap-2"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Agregar Categoría</span>
                    </button>
                  </form>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {meta.categories.map((cat) => {
                      const listsCount = lists.filter((l) => l.category === cat).length;
                      return (
                        <div
                          key={cat}
                          className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2"
                        >
                          <div>
                            <p className="text-sm font-black text-slate-900">{cat}</p>
                            <p className="text-[10px] text-slate-500 font-semibold">
                              {listsCount} lista(s) asociada(s)
                            </p>
                          </div>
                          <button
                            onClick={() => handleDeleteCategory(cat)}
                            disabled={saving}
                            className="p-1.5 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded-lg transition-colors"
                            title="Eliminar categoría"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
