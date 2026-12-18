// src/utils/fileStorage.ts
// High-speed persistent storage using cached native IndexedDB connection + lightweight LocalStorage index
// Prevents main-thread freezes & QuotaExceededError by keeping binary payloads in IndexedDB and metadata in LocalStorage

const DB_NAME = 'gestao_frotas_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'fleet_data';
const MAX_LOCALSTORAGE_DATAURL_LEN = 15000;

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB not supported'));
  }
  if (cachedDbPromise) return cachedDbPromise;

  cachedDbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        cachedDbPromise = null;
        reject(new Error('IndexedDB open timeout'));
      }
    }, 2000);

    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        clearTimeout(timeoutId);
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        db.onclose = () => {
          cachedDbPromise = null;
        };
        if (!settled) {
          settled = true;
          resolve(db);
        } else {
          db.close();
        }
      };
      request.onerror = () => {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          cachedDbPromise = null;
          reject(request.error || new Error('IndexedDB open error'));
        }
      };
      request.onblocked = () => {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          cachedDbPromise = null;
          reject(new Error('IndexedDB open blocked'));
        }
      };
    } catch (err) {
      clearTimeout(timeoutId);
      if (!settled) {
        settled = true;
        cachedDbPromise = null;
        reject(err);
      }
    }
  });

  return cachedDbPromise;
}

const getDeletedIds = (key: string): Set<string> => {
  try {
    const saved = localStorage.getItem(key);
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

function stripDataUrlIfLarge(val?: string): string | undefined {
  if (!val) return val;
  if (val.length > MAX_LOCALSTORAGE_DATAURL_LEN && val.startsWith('data:')) {
    return '';
  }
  return val;
}

export async function saveVehiclesToIdb(vehicles: any[]): Promise<void> {
  try {
    const deletedVehIds = getDeletedIds('gestao_frotas_deleted_vehicle_ids');
    const deletedAttIds = getDeletedIds('gestao_frotas_deleted_attachment_ids');
    const deletedEqIds = getDeletedIds('gestao_frotas_deleted_equipment_ids');

    const cleanVehicles = vehicles
      .filter(v => !deletedVehIds.has(v.id))
      .map(v => ({
        ...v,
        attachments: (v.attachments || []).filter((a: any) => !deletedAttIds.has(a.id)),
        equipments: (v.equipments || []).filter((e: any) => !deletedEqIds.has(e.id)),
      }));

    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(cleanVehicles, 'vehicles');

      const attMap: Record<string, any[]> = {};
      cleanVehicles.forEach(v => {
        if (Array.isArray(v.attachments) && v.attachments.length > 0) {
          attMap[v.id] = v.attachments;
        }
      });
      store.put(attMap, 'attachments_map');

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.debug('IndexedDB saveVehicles notice:', err);
  }
}

export async function saveServiceOrdersToIdb(serviceOrders: any[]): Promise<void> {
  try {
    const deletedSoIds = getDeletedIds('gestao_frotas_deleted_os_ids');
    const cleanOrders = serviceOrders.filter(os => !deletedSoIds.has(os.id));
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(cleanOrders, 'service_orders');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.debug('IndexedDB saveServiceOrders notice:', err);
  }
}

function hydrateVehiclesFromIdbResult(
  rawVehicles: any[] | null,
  attsMap: Record<string, any[]>,
  deletedVehIds: Set<string>,
  deletedAttIds: Set<string>,
  deletedEqIds: Set<string>
): any[] | null {
  if (!rawVehicles) return null;

  const vehicles = rawVehicles.filter(v => !deletedVehIds.has(v.id));

  return vehicles.map(v => {
    const backedUpAtts = attsMap[v.id] || [];
    const currentAtts = (v.attachments || []).filter((a: any) => !deletedAttIds.has(a.id));

    const enrichedAtts = currentAtts.map((a: any) => {
      const b = backedUpAtts.find((ba: any) => ba.id === a.id);
      return {
        ...a,
        ...(b || {}),
        dataUrl: (a.dataUrl && a.dataUrl.length > 0) ? a.dataUrl : (b?.dataUrl || ''),
      };
    });

    const currentEqs = (v.equipments || []).filter((e: any) => !deletedEqIds.has(e.id));

    return {
      ...v,
      attachments: enrichedAtts,
      equipments: currentEqs,
    };
  });
}

export async function loadAllFromIdb(): Promise<{
  vehicles: any[] | null;
  serviceOrders: any[] | null;
}> {
  try {
    const deletedVehIds = getDeletedIds('gestao_frotas_deleted_vehicle_ids');
    const deletedAttIds = getDeletedIds('gestao_frotas_deleted_attachment_ids');
    const deletedEqIds = getDeletedIds('gestao_frotas_deleted_equipment_ids');
    const deletedSoIds = getDeletedIds('gestao_frotas_deleted_os_ids');

    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const reqVehicles = store.get('vehicles');
      const reqAtts = store.get('attachments_map');
      const reqOrders = store.get('service_orders');

      tx.oncomplete = () => {
        const rawVehicles = Array.isArray(reqVehicles.result) ? reqVehicles.result : null;
        const attsMap = reqAtts.result || {};
        const rawOrders = Array.isArray(reqOrders.result) ? reqOrders.result : null;

        resolve({
          vehicles: hydrateVehiclesFromIdbResult(rawVehicles, attsMap, deletedVehIds, deletedAttIds, deletedEqIds),
          serviceOrders: rawOrders ? rawOrders.filter((os: any) => !deletedSoIds.has(os.id)) : null,
        });
      };

      tx.onerror = () => resolve({ vehicles: null, serviceOrders: null });
    });
  } catch {
    return { vehicles: null, serviceOrders: null };
  }
}

export async function loadVehiclesFromIdb(): Promise<any[] | null> {
  const res = await loadAllFromIdb();
  return res.vehicles;
}

/**
 * Safely saves vehicles to localStorage without ever blocking the main thread serializing multi-MB base64 blobs
 * (full files always live in IndexedDB).
 */
export function safeSaveVehiclesToLocalStorage(vehicles: any[]): void {
  try {
    const lightweight = vehicles.map(v => ({
      ...v,
      attachments: (v.attachments || []).map((a: any) => ({
        ...a,
        dataUrl: stripDataUrlIfLarge(a.dataUrl) || '',
      })),
      equipments: (v.equipments || []).map((e: any) => ({
        ...e,
        fileUrl: stripDataUrlIfLarge(e.fileUrl),
        dataUrl: stripDataUrlIfLarge(e.dataUrl),
      })),
      documents: Object.fromEntries(
        Object.entries(v.documents || {}).map(([k, d]: [string, any]) => [
          k,
          d ? { ...d, fileUrl: stripDataUrlIfLarge(d.fileUrl) } : null,
        ])
      ),
    }));
    localStorage.setItem('gestao_frotas_vehicles', JSON.stringify(lightweight));
  } catch (err) {
    console.debug('Failed to save vehicles to localStorage:', err);
  }

  // Always save lightweight equipments map backup
  try {
    const equipmentMap: Record<string, any[]> = {};
    vehicles.forEach(v => {
      if (v.equipments && v.equipments.length > 0) {
        equipmentMap[v.id] = v.equipments.map((e: any) => ({
          ...e,
          fileUrl: stripDataUrlIfLarge(e.fileUrl),
          dataUrl: stripDataUrlIfLarge(e.dataUrl),
        }));
      }
    });
    localStorage.setItem('gestao_frotas_equipments_backup', JSON.stringify(equipmentMap));
  } catch {}
}

/**
 * Safely saves service orders to localStorage (stripping >15KB base64 images/attachments so quota is never exceeded;
 * full payloads live in IndexedDB).
 */
export function safeSaveServiceOrdersToLocalStorage(serviceOrders: any[]): void {
  try {
    const lightweight = serviceOrders.map(os => ({
      ...os,
      images: Array.isArray(os.images)
        ? os.images.map((img: string) => (img && img.length > MAX_LOCALSTORAGE_DATAURL_LEN && img.startsWith('data:')) ? '' : img).filter(Boolean)
        : [],
      attachments: (os.attachments || []).map((a: any) => ({
        ...a,
        dataUrl: stripDataUrlIfLarge(a.dataUrl) || '',
      })),
    }));
    localStorage.setItem('gestao_frotas_os', JSON.stringify(lightweight));
  } catch (err) {
    console.debug('Failed to save service orders to localStorage:', err);
  }
}
