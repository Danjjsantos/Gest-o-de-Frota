// src/utils/syncState.ts
// Persistent cross-browser/cross-device sync state tracking:
// - Pending upserts/deletes so offline changes are never lost and always pushed when online
// - Cloud-known IDs so items deleted on another browser/device are removed locally and never resurrected
// - Local deleted IDs (tombstones) mirrored with Supabase audit_logs

export interface PendingSyncState {
  vehicles: string[];
  serviceOrders: string[];
  users: string[];
  notifications: string[];
  settings: boolean;
  deletedVehicles: string[];
  deletedServiceOrders: string[];
  deletedUsers: string[];
  deletedEquipments: Array<{ vehicleId: string; equipmentId: string }>;
  deletedAttachments: Array<{ vehicleId: string; attachmentId: string }>;
  deletedDocuments: Array<{ vehicleId: string; docType: string }>;
  deletedNotifications: string[];
}

export interface CloudKnownIds {
  vehicles: string[];
  serviceOrders: string[];
  users: string[];
  notifications: string[];
  initialized: boolean;
}

const PENDING_KEY = 'gestao_frotas_pending_sync_v1';
const CLOUD_KNOWN_KEY = 'gestao_frotas_cloud_known_v1';

const DEFAULT_PENDING: PendingSyncState = {
  vehicles: [],
  serviceOrders: [],
  users: [],
  notifications: [],
  settings: false,
  deletedVehicles: [],
  deletedServiceOrders: [],
  deletedUsers: [],
  deletedEquipments: [],
  deletedAttachments: [],
  deletedDocuments: [],
  deletedNotifications: [],
};

const DEFAULT_CLOUD_KNOWN: CloudKnownIds = {
  vehicles: [],
  serviceOrders: [],
  users: [],
  notifications: [],
  initialized: false,
};

export function loadPendingSync(): PendingSyncState {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return { ...DEFAULT_PENDING };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PENDING,
      ...parsed,
      vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : [],
      serviceOrders: Array.isArray(parsed.serviceOrders) ? parsed.serviceOrders : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      settings: Boolean(parsed.settings),
      deletedVehicles: Array.isArray(parsed.deletedVehicles) ? parsed.deletedVehicles : [],
      deletedServiceOrders: Array.isArray(parsed.deletedServiceOrders) ? parsed.deletedServiceOrders : [],
      deletedUsers: Array.isArray(parsed.deletedUsers) ? parsed.deletedUsers : [],
      deletedEquipments: Array.isArray(parsed.deletedEquipments) ? parsed.deletedEquipments : [],
      deletedAttachments: Array.isArray(parsed.deletedAttachments) ? parsed.deletedAttachments : [],
      deletedDocuments: Array.isArray(parsed.deletedDocuments) ? parsed.deletedDocuments : [],
      deletedNotifications: Array.isArray(parsed.deletedNotifications) ? parsed.deletedNotifications : [],
    };
  } catch {
    return { ...DEFAULT_PENDING };
  }
}

export function savePendingSync(state: PendingSyncState): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(state));
  } catch {}
}

export function markPendingUpsert(
  type: 'vehicles' | 'serviceOrders' | 'users' | 'notifications',
  id: string
): void {
  if (!id) return;
  const state = loadPendingSync();
  if (!state[type].includes(id)) {
    state[type].push(id);
    savePendingSync(state);
  }
}

export function clearPendingUpsert(
  type: 'vehicles' | 'serviceOrders' | 'users' | 'notifications',
  id: string
): void {
  if (!id) return;
  const state = loadPendingSync();
  if (state[type].includes(id)) {
    state[type] = state[type].filter(item => item !== id);
    savePendingSync(state);
  }
}

export function markPendingSettings(pending: boolean): void {
  const state = loadPendingSync();
  if (state.settings !== pending) {
    state.settings = pending;
    savePendingSync(state);
  }
}

export function addPendingDelete(
  action:
    | { type: 'vehicle'; id: string }
    | { type: 'serviceOrder'; id: string }
    | { type: 'user'; id: string }
    | { type: 'notification'; id: string }
    | { type: 'equipment'; vehicleId: string; equipmentId: string }
    | { type: 'attachment'; vehicleId: string; attachmentId: string }
    | { type: 'document'; vehicleId: string; docType: string }
): void {
  const state = loadPendingSync();
  switch (action.type) {
    case 'vehicle':
      state.vehicles = state.vehicles.filter(id => id !== action.id);
      if (!state.deletedVehicles.includes(action.id)) state.deletedVehicles.push(action.id);
      break;
    case 'serviceOrder':
      state.serviceOrders = state.serviceOrders.filter(id => id !== action.id);
      if (!state.deletedServiceOrders.includes(action.id)) state.deletedServiceOrders.push(action.id);
      break;
    case 'user':
      state.users = state.users.filter(id => id !== action.id);
      if (!state.deletedUsers.includes(action.id)) state.deletedUsers.push(action.id);
      break;
    case 'notification':
      state.notifications = state.notifications.filter(id => id !== action.id);
      if (!state.deletedNotifications.includes(action.id)) state.deletedNotifications.push(action.id);
      break;
    case 'equipment':
      if (!state.deletedEquipments.some(e => e.equipmentId === action.equipmentId)) {
        state.deletedEquipments.push({ vehicleId: action.vehicleId, equipmentId: action.equipmentId });
      }
      break;
    case 'attachment':
      if (!state.deletedAttachments.some(a => a.attachmentId === action.attachmentId)) {
        state.deletedAttachments.push({ vehicleId: action.vehicleId, attachmentId: action.attachmentId });
      }
      break;
    case 'document':
      if (!state.deletedDocuments.some(d => d.vehicleId === action.vehicleId && d.docType === action.docType)) {
        state.deletedDocuments.push({ vehicleId: action.vehicleId, docType: action.docType });
      }
      break;
  }
  savePendingSync(state);
}

export function clearPendingDelete(
  action:
    | { type: 'vehicle'; id: string }
    | { type: 'serviceOrder'; id: string }
    | { type: 'user'; id: string }
    | { type: 'notification'; id: string }
    | { type: 'equipment'; equipmentId: string }
    | { type: 'attachment'; attachmentId: string }
    | { type: 'document'; vehicleId: string; docType: string }
): void {
  const state = loadPendingSync();
  switch (action.type) {
    case 'vehicle':
      state.deletedVehicles = state.deletedVehicles.filter(id => id !== action.id);
      break;
    case 'serviceOrder':
      state.deletedServiceOrders = state.deletedServiceOrders.filter(id => id !== action.id);
      break;
    case 'user':
      state.deletedUsers = state.deletedUsers.filter(id => id !== action.id);
      break;
    case 'notification':
      state.deletedNotifications = state.deletedNotifications.filter(id => id !== action.id);
      break;
    case 'equipment':
      state.deletedEquipments = state.deletedEquipments.filter(e => e.equipmentId !== action.equipmentId);
      break;
    case 'attachment':
      state.deletedAttachments = state.deletedAttachments.filter(a => a.attachmentId !== action.attachmentId);
      break;
    case 'document':
      state.deletedDocuments = state.deletedDocuments.filter(
        d => !(d.vehicleId === action.vehicleId && d.docType === action.docType)
      );
      break;
  }
  savePendingSync(state);
}

export function loadCloudKnownIds(): CloudKnownIds {
  try {
    const raw = localStorage.getItem(CLOUD_KNOWN_KEY);
    if (!raw) return { ...DEFAULT_CLOUD_KNOWN };
    const parsed = JSON.parse(raw);
    return {
      vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : [],
      serviceOrders: Array.isArray(parsed.serviceOrders) ? parsed.serviceOrders : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      initialized: Boolean(parsed.initialized),
    };
  } catch {
    return { ...DEFAULT_CLOUD_KNOWN };
  }
}

export function saveCloudKnownIds(ids: CloudKnownIds): void {
  try {
    localStorage.setItem(CLOUD_KNOWN_KEY, JSON.stringify(ids));
  } catch {}
}

export function addCloudKnownId(
  type: 'vehicles' | 'serviceOrders' | 'users' | 'notifications',
  id: string
): void {
  if (!id) return;
  const known = loadCloudKnownIds();
  if (!known[type].includes(id)) {
    known[type].push(id);
    saveCloudKnownIds(known);
  }
}

export function removeCloudKnownId(
  type: 'vehicles' | 'serviceOrders' | 'users' | 'notifications',
  id: string
): void {
  if (!id) return;
  const known = loadCloudKnownIds();
  if (known[type].includes(id)) {
    known[type] = known[type].filter(item => item !== id);
    saveCloudKnownIds(known);
  }
}

// Deleted IDs sets (shared with fileStorage.ts and FleetContext.tsx)
const readIdSet = (key: string): Set<string> => {
  try {
    const saved = localStorage.getItem(key);
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

const addToIdSet = (key: string, id: string) => {
  try {
    const s = readIdSet(key);
    if (!s.has(id)) {
      s.add(id);
      localStorage.setItem(key, JSON.stringify(Array.from(s)));
    }
  } catch {}
};

const removeFromIdSet = (key: string, id: string) => {
  try {
    const s = readIdSet(key);
    if (s.has(id)) {
      s.delete(id);
      localStorage.setItem(key, JSON.stringify(Array.from(s)));
    }
  } catch {}
};

export const getDeletedUserIds = (): Set<string> => readIdSet('gestao_frotas_deleted_user_ids');
export const addDeletedUserId = (id: string) => addToIdSet('gestao_frotas_deleted_user_ids', id);
export const removeDeletedUserId = (id: string) => removeFromIdSet('gestao_frotas_deleted_user_ids', id);

export const getDeletedNotificationIds = (): Set<string> => readIdSet('gestao_frotas_deleted_notification_ids');
export const addDeletedNotificationId = (id: string) => addToIdSet('gestao_frotas_deleted_notification_ids', id);
export const removeDeletedNotificationId = (id: string) => removeFromIdSet('gestao_frotas_deleted_notification_ids', id);
