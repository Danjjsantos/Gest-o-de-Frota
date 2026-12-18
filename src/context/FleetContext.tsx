import React, { createContext, useContext, useState, useEffect, useRef, useMemo } from 'react';
import { 
  Vehicle, 
  VehicleAttachment,
  VehicleEquipment,
  ServiceOrder, 
  User, 
  UserRole,
  UserAtribuicao,
  NotificationSettings, 
  SystemNotification,
  DocumentType,
  OSCategory,
  OSPriority,
  OSAttachment,
  DirectedUserTarget
} from '../types';
import { 
  INITIAL_SETTINGS 
} from '../data/initialData';
import { getAutoDirectedUsers, AutoDirectedResult } from '../utils/osAssignment';
import { 
  playCriticalAlertSound, 
  playTestChime, 
  sendBrowserPushNotification 
} from '../utils/notificationAlerts';
import { 
  saveVehiclesToIdb, 
  saveServiceOrdersToIdb,
  loadAllFromIdb, 
  safeSaveVehiclesToLocalStorage,
  safeSaveServiceOrdersToLocalStorage
} from '../utils/fileStorage';
import { 
  SupabaseService, 
  toFrontendVehicle, 
  toFrontendServiceOrder, 
  toFrontendUser,
  toFrontendNotification,
  toFrontendSettings,
  formatIsoToBrDate,
  LocalBinaryCacheHint,
  DeleteTombstone,
  FetchAllResult
} from '../services/supabaseService';
import { getSupabaseConfig } from '../services/supabaseClient';
import {
  loadPendingSync,
  markPendingUpsert,
  clearPendingUpsert,
  markPendingSettings,
  addPendingDelete,
  clearPendingDelete,
  loadCloudKnownIds,
  saveCloudKnownIds,
  addCloudKnownId,
  removeCloudKnownId,
  getDeletedUserIds,
  addDeletedUserId,
  getDeletedNotificationIds,
  addDeletedNotificationId,
} from '../utils/syncState';


interface ActiveAlertBanner {
  id: string;
  type: 'os_opened' | 'doc_warning' | 'info';
  title: string;
  message: string;
  code?: string;
  vehicleFleet?: string;
  category?: string;
}

interface FleetContextType {
  currentUser: User | null;
  isAuthenticated: boolean;
  login: (email: string, password?: string, skipPasswordCheck?: boolean) => { success: boolean; error?: string };
  registerFirstAdmin: (data: { name: string; email: string; phone?: string; password: string }) => { success: boolean; error?: string };
  logout: () => void;
  switchUser: (userId: string) => void;
  syncSupabaseNow: () => Promise<{ success: boolean; message: string }>;
  isInitialCloudSyncing: boolean;
  
  users: User[];
  setUsers: React.Dispatch<React.SetStateAction<User[]>>;
  addUser: (userData: Omit<User, 'id' | 'createdAt'>) => User;
  updateUser: (id: string, updates: Partial<User>) => void;
  deleteUser: (id: string) => void;

  vehicles: Vehicle[];
  setVehicles: React.Dispatch<React.SetStateAction<Vehicle[]>>;
  addVehicle: (vehicleData: Omit<Vehicle, 'id' | 'createdAt'>) => Vehicle;
  updateVehicle: (id: string, updates: Partial<Vehicle>) => void;
  deleteVehicle: (id: string) => void;
  deleteVehicleDocument: (vehicleId: string, docType: DocumentType) => void;
  restoreVehicleDocument: (vehicleId: string, docType: DocumentType) => void;
  updateVehicleDocument: (vehicleId: string, docType: DocumentType, expiryDate: string, number?: string) => void;
  updateVehicleDocumentWithFile: (
    vehicleId: string, 
    docType: DocumentType, 
    data: { 
      expiryDate: string; 
      number?: string; 
      fileUrl?: string; 
      fileName?: string; 
      fileType?: string; 
      fileSize?: number; 
      notes?: string; 
    }
  ) => void;
  addVehicleAttachment: (vehicleId: string, attachment: Omit<VehicleAttachment, 'id' | 'uploadedAt'>) => void;
  removeVehicleAttachment: (vehicleId: string, attachmentId: string) => void;
  addVehicleEquipment: (vehicleId: string, equipment: Omit<VehicleEquipment, 'id'>) => void;
  updateVehicleEquipment: (vehicleId: string, equipmentId: string, updates: Partial<VehicleEquipment>) => void;
  deleteVehicleEquipment: (vehicleId: string, equipmentId: string) => void;

  serviceOrders: ServiceOrder[];
  setServiceOrders: React.Dispatch<React.SetStateAction<ServiceOrder[]>>;
  openServiceOrder: (data: {
    vehicleId: string;
    title: string;
    description: string;
    category: OSCategory;
    priority: OSPriority;
    assignedToUserId?: string;
    images?: string[];
    attachments?: OSAttachment[];
  }) => ServiceOrder;
  updateServiceOrderStatus: (
    id: string, 
    status: ServiceOrder['status'], 
    notes?: string, 
    additionalImages?: string[],
    audit?: {
      executedByName?: string;
      executedByRole?: string;
      closedByName?: string;
      closedByRole?: string;
    }
  ) => void;
  deleteServiceOrder: (id: string) => void;

  notifications: SystemNotification[];
  markNotificationAsRead: (id: string) => void;
  markAllNotificationsAsRead: () => void;
  clearNotification: (id: string) => void;

  settings: NotificationSettings;
  updateSettings: (newSettings: Partial<NotificationSettings>) => void;

  activeBanner: ActiveAlertBanner | null;
  dismissBanner: () => void;

  // Computed stats
  stats: {
    totalVehicles: number;
    caminhaoCount: number;
    carretaCount: number;
    cavaloCount: number;
    openOsCount: number;
    totalOsCount: number;
    osByCategory: Record<OSCategory, number>;
    expiredDocsCount: number;
    expiringDocsCount: number;
    activeDocsCount: number;
    totalDocsCount: number;
    activeDocsByType: Record<DocumentType, number>;
    totalEquipmentsCount: number;
    validEquipmentsCount: number;
    expiringEquipmentsCount: number;
    expiredEquipmentsCount: number;
  };

  // Registered equipments across all vehicles with calculated status
  allEquipmentsList: Array<{
    id: string;
    vehicle: Vehicle;
    equipment: VehicleEquipment;
    effectiveDate: string;
    status: 'valid' | 'expiring' | 'expired';
    daysDiff: number;
  }>;
  
  // Document and Equipment Alert lists
  expiredDocumentsList: Array<{
    vehicle: Vehicle;
    docType: DocumentType | string;
    expiryDate: string;
    daysDiff: number;
    isEquipment?: boolean;
    equipmentId?: string;
    equipmentTag?: string;
    equipmentDescription?: string;
    certificateNumber?: string;
    company?: string;
  }>;
  expiringDocumentsList: Array<{
    vehicle: Vehicle;
    docType: DocumentType | string;
    expiryDate: string;
    daysRemaining: number;
    isEquipment?: boolean;
    equipmentId?: string;
    equipmentTag?: string;
    equipmentDescription?: string;
    certificateNumber?: string;
    company?: string;
  }>;

  verifyExpirationsNow: () => {
    totalAlerts: number;
    totalExpiring: number;
    totalExpired: number;
    docAlerts: number;
    equipmentAlerts: number;
    newAlertsCount: number;
  };

  // Auto-assignment helpers
  getRecommendedAssigneesForCategory: (category: OSCategory) => User[];
  getAutoDirectedUsersForCategory: (category: OSCategory) => AutoDirectedResult;

  // Alertas Críticos em Tempo Real (< 7 dias)
  criticalExpiringList: Array<{
    vehicle: Vehicle;
    docType: DocumentType | string;
    expiryDate: string;
    daysRemaining: number;
    isEquipment?: boolean;
    equipmentTag?: string;
    equipmentDescription?: string;
    isExpired?: boolean;
  }>;
  isCriticalPopupOpen: boolean;
  openCriticalPopup: () => void;
  closeCriticalPopup: () => void;
  testCriticalAlert: () => void;

  // Permissions
  canCloseOS: boolean;
  canUserCloseOS: (user?: User | null) => boolean;
}

const FleetContext = createContext<FleetContextType | undefined>(undefined);

export const getDaysDifference = (targetDateStr: string): number => {
  if (!targetDateStr) return 9999;
  const now = new Date();
  const refDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0));
  const target = new Date(targetDateStr.includes('T') ? targetDateStr : `${targetDateStr}T12:00:00Z`);
  const diffMs = target.getTime() - refDate.getTime();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
};

export const formatDisplayDate = (dateStr?: any): string => {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  if (!str) return '';
  if (str.includes('/')) return str;
  const parts = str.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return str;
};

// Helper to purge deprecated "supervisor de pátio" or supervisor from user atribuicoes
const sanitizeUserAtribuicoes = (user: User): User => ({
  ...user,
  atribuicoes: (user.atribuicoes || []).filter(
    a => !String(a).toLowerCase().includes('supervisor') &&
         !String(a).toLowerCase().includes('pátio') &&
         !String(a).toLowerCase().includes('patio')
  ),
});

// Persistent tracking of deleted items so deleted vehicles, equipments and attachments never return upon page refresh
export const getDeletedEquipmentIds = (): Set<string> => {
  try {
    const saved = localStorage.getItem('gestao_frotas_deleted_equipment_ids');
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

export const addDeletedEquipmentId = (id: string) => {
  try {
    const deleted = getDeletedEquipmentIds();
    deleted.add(id);
    localStorage.setItem('gestao_frotas_deleted_equipment_ids', JSON.stringify(Array.from(deleted)));
  } catch {}
};

export const getDeletedVehicleIds = (): Set<string> => {
  try {
    const saved = localStorage.getItem('gestao_frotas_deleted_vehicle_ids');
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

export const addDeletedVehicleId = (id: string) => {
  try {
    const deleted = getDeletedVehicleIds();
    deleted.add(id);
    localStorage.setItem('gestao_frotas_deleted_vehicle_ids', JSON.stringify(Array.from(deleted)));
  } catch {}
};

export const getDeletedAttachmentIds = (): Set<string> => {
  try {
    const saved = localStorage.getItem('gestao_frotas_deleted_attachment_ids');
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

export const addDeletedAttachmentId = (id: string) => {
  try {
    const deleted = getDeletedAttachmentIds();
    deleted.add(id);
    localStorage.setItem('gestao_frotas_deleted_attachment_ids', JSON.stringify(Array.from(deleted)));
  } catch {}
};

export const getDeletedServiceOrderIds = (): Set<string> => {
  try {
    const saved = localStorage.getItem('gestao_frotas_deleted_os_ids');
    return saved ? new Set(JSON.parse(saved)) : new Set();
  } catch {
    return new Set();
  }
};

export const addDeletedServiceOrderId = (id: string) => {
  try {
    const deleted = getDeletedServiceOrderIds();
    deleted.add(id);
    localStorage.setItem('gestao_frotas_deleted_os_ids', JSON.stringify(Array.from(deleted)));
  } catch {}
};

// Helper to ensure vehicle collections exist without injecting any unregistered/demo fields
const normalizeVehicle = (v: Vehicle): Vehicle => ({
  ...v,
  documents: v.documents || ({} as any),
  equipments: Array.isArray(v.equipments) ? v.equipments : [],
  attachments: Array.isArray(v.attachments) ? v.attachments : [],
});

export const FleetProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Initialize with localStorage persistence (respecting deleted users)
  const [users, setUsers] = useState<User[]>(() => {
    const deletedUserIds = getDeletedUserIds();
    try {
      const saved = localStorage.getItem('gestao_frotas_users');
      const rawList: User[] = saved ? JSON.parse(saved) : [];
      const sanitized = Array.isArray(rawList)
        ? rawList.filter(u => !deletedUserIds.has(u.id)).map(sanitizeUserAtribuicoes)
        : [];
      if (saved) {
        localStorage.setItem('gestao_frotas_users', JSON.stringify(sanitized));
      }
      return sanitized;
    } catch {
      return [];
    }
  });

  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    // Ao acessar o Link, exigir autenticação. Só restaura se houver sessão ativa na aba atual.
    const isSessionAuth = sessionStorage.getItem('gestao_frotas_session_auth') === 'true';
    if (!isSessionAuth) return null;
    const savedId = sessionStorage.getItem('gestao_frotas_current_user_id') || localStorage.getItem('gestao_frotas_current_user_id');
    if (!savedId) return null;
    try {
      const savedUsers = localStorage.getItem('gestao_frotas_users');
      const parsedUsers: User[] = savedUsers ? JSON.parse(savedUsers) : [];
      const found = parsedUsers.find(u => u.id === savedId);
      return found ? sanitizeUserAtribuicoes(found) : null;
    } catch {
      return null;
    }
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    // Ao acessar o Link, solicitar login e senha de usuários, não acessar direto.
    return sessionStorage.getItem('gestao_frotas_session_auth') === 'true';
  });

  const [vehicles, setVehicles] = useState<Vehicle[]>(() => {
    const deletedVehIds = getDeletedVehicleIds();
    const deletedEqIds = getDeletedEquipmentIds();
    const deletedAttIds = getDeletedAttachmentIds();

    let rawList: Vehicle[] = [];
    try {
      const saved = localStorage.getItem('gestao_frotas_vehicles');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) rawList = parsed;
      }
    } catch {}

    // Exclude any deleted vehicles so they never return upon refresh
    rawList = rawList.filter(v => !deletedVehIds.has(v.id));

    // Check dedicated equipment backup to ensure no equipments are lost, but exclude deleted ones
    try {
      const eqBackupStr = localStorage.getItem('gestao_frotas_equipments_backup');
      if (eqBackupStr) {
        const eqBackup = JSON.parse(eqBackupStr);
        rawList = rawList.map(v => {
          const backedUp = eqBackup[v.id];
          if (backedUp && Array.isArray(backedUp) && backedUp.length > 0) {
            const currentIds = new Set((v.equipments || []).map(e => e.id));
            const merged = [
              ...(v.equipments || []),
              ...backedUp.filter((be: any) => !currentIds.has(be.id) && !deletedEqIds.has(be.id))
            ];
            return { ...v, equipments: merged };
          }
          return v;
        });
      }
    } catch {}

    // Exclude any deleted equipments and attachments so they never return upon refresh
    rawList = rawList.map(v => ({
      ...v,
      equipments: (v.equipments || []).filter(e => !deletedEqIds.has(e.id)),
      attachments: (v.attachments || []).filter(a => !deletedAttIds.has(a.id)),
    }));

    return rawList.map(normalizeVehicle);
  });


  const [serviceOrders, setServiceOrders] = useState<ServiceOrder[]>(() => {
    const deletedSoIds = getDeletedServiceOrderIds();
    try {
      const saved = localStorage.getItem('gestao_frotas_os');
      const rawList: ServiceOrder[] = saved ? JSON.parse(saved) : [];
      const savedUsersStr = localStorage.getItem('gestao_frotas_users');
      const savedUsers: User[] = savedUsersStr ? JSON.parse(savedUsersStr) : [];
      return (Array.isArray(rawList) ? rawList : [])
        .filter(os => !deletedSoIds.has(os.id))
        .map(os => {
          if ((!os.directedUserIds || os.directedUserIds.length === 0) && savedUsers.length > 0) {
            const auto = getAutoDirectedUsers(os.category, savedUsers);
            return {
              ...os,
              directedUsers: auto.directedTargets,
              directedUserIds: auto.allDirectedUsers.map(u => u.id),
              directedRoles: Array.from(new Set(auto.allDirectedUsers.map(u => u.role))),
            };
          }
          return os;
        });
    } catch {
      return [];
    }
  });

  const [notifications, setNotifications] = useState<SystemNotification[]>(() => {
    const deletedNotifIds = getDeletedNotificationIds();
    try {
      const saved = localStorage.getItem('gestao_frotas_notifications');
      const list: SystemNotification[] = saved ? JSON.parse(saved) : [];
      return Array.isArray(list) ? list.filter(n => !deletedNotifIds.has(n.id)) : [];
    } catch {
      return [];
    }
  });

  const [settings, setSettings] = useState<NotificationSettings>(() => {
    // Clear any residual WhatsApp data from browser storage
    try {
      localStorage.removeItem('gestao_frotas_whatsapp_logs');
      sessionStorage.removeItem('open_whatsapp_tab');
    } catch {}

    const saved = localStorage.getItem('gestao_frotas_settings');
    if (!saved) return INITIAL_SETTINGS;
    try {
      const parsed = JSON.parse(saved);
      if (parsed.whatsapp) {
        delete parsed.whatsapp;
        localStorage.setItem('gestao_frotas_settings', JSON.stringify(parsed));
      }
      return {
        ...INITIAL_SETTINGS,
        ...parsed,
        daysThreshold: (parsed.daysThreshold && parsed.daysThreshold !== 10) ? parsed.daysThreshold : 30,
        criticalDaysThreshold: parsed.criticalDaysThreshold ?? 7,
        soundAlertEnabled: parsed.soundAlertEnabled ?? true,
        popupAlertEnabled: parsed.popupAlertEnabled ?? true,
        browserPushEnabled: parsed.browserPushEnabled ?? true,
      };
    } catch {
      return INITIAL_SETTINGS;
    }
  });

  const [activeBanner, setActiveBanner] = useState<ActiveAlertBanner | null>(null);
  const [isCriticalPopupOpen, setIsCriticalPopupOpen] = useState<boolean>(false);
  const [isInitialCloudSyncing, setIsInitialCloudSyncing] = useState<boolean>(() => {
    try {
      return getSupabaseConfig().isConfigured;
    } catch {
      return false;
    }
  });
  const hasTriggeredAlertForSessionRef = useRef<string | null>(null);
  const isIdbLoadedRef = useRef<boolean>(false);
  const idbReadyResolveRef = useRef<(() => void) | null>(null);
  const idbReadyPromiseRef = useRef<Promise<void>>(
    new Promise<void>(resolve => {
      idbReadyResolveRef.current = resolve;
    })
  );

  // Refs para acesso sempre atualizado durante sincronismo em background
  const vehiclesRef = useRef<Vehicle[]>(vehicles);
  const serviceOrdersRef = useRef<ServiceOrder[]>(serviceOrders);
  const usersRef = useRef<User[]>(users);
  const notificationsRef = useRef<SystemNotification[]>(notifications);
  const settingsRef = useRef<NotificationSettings>(settings);
  const syncInFlightRef = useRef<Promise<{ success: boolean; message: string }> | null>(null);
  const digestInFlightRef = useRef<Promise<void> | null>(null);
  const lastDigestCheckAtRef = useRef<number>(0);
  const lastPersistedVehiclesRef = useRef<Vehicle[] | null>(null);
  const lastPersistedOrdersRef = useRef<ServiceOrder[] | null>(null);

  const persistVehicles = (list: Vehicle[]) => {
    lastPersistedVehiclesRef.current = list;
    safeSaveVehiclesToLocalStorage(list);
    if (isIdbLoadedRef.current) {
      saveVehiclesToIdb(list);
    }
  };

  const persistServiceOrders = (list: ServiceOrder[]) => {
    lastPersistedOrdersRef.current = list;
    safeSaveServiceOrdersToLocalStorage(list);
    if (isIdbLoadedRef.current) {
      saveServiceOrdersToIdb(list);
    }
  };

  useEffect(() => { vehiclesRef.current = vehicles; }, [vehicles]);
  useEffect(() => { serviceOrdersRef.current = serviceOrders; }, [serviceOrders]);
  useEffect(() => { usersRef.current = users; }, [users]);
  useEffect(() => { notificationsRef.current = notifications; }, [notifications]);
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  // Asynchronously load full vehicles & service orders from IndexedDB to ensure equipments & files are never lost
  useEffect(() => {
    let isMounted = true;
    loadAllFromIdb()
      .then(({ vehicles: idbVehicles, serviceOrders: idbOrders }) => {
        isIdbLoadedRef.current = true;
        if (!isMounted) return;

        const deletedVehIds = getDeletedVehicleIds();
        const deletedEqIds = getDeletedEquipmentIds();
        const deletedAttIds = getDeletedAttachmentIds();
        const deletedSoIds = getDeletedServiceOrderIds();

        if (idbVehicles && idbVehicles.length > 0) {
          setVehicles(prev => {
            const updatedList = prev
              .filter(local => !deletedVehIds.has(local.id))
              .map(local => {
                const idbMatch = idbVehicles.find(iv => iv.id === local.id);
                if (!idbMatch) {
                  return {
                    ...local,
                    equipments: (local.equipments || []).filter(e => !deletedEqIds.has(e.id)),
                    attachments: (local.attachments || []).filter(a => !deletedAttIds.has(a.id)),
                  };
                }
                const enriched = normalizeVehicle(idbMatch);

                const mergedEqs = (local.equipments || [])
                  .filter(le => !deletedEqIds.has(le.id))
                  .map(le => {
                    const ie = (enriched.equipments || []).find(e => e.id === le.id);
                    return {
                      ...le,
                      fileUrl: le.fileUrl || ie?.fileUrl || undefined,
                      dataUrl: le.dataUrl || ie?.dataUrl || undefined,
                    };
                  });

                const idbAttMap = new Map((enriched.attachments || []).map(a => [a.id, a]));
                const localAtts = (local.attachments || []).filter(la => !deletedAttIds.has(la.id));
                const mergedAtts: VehicleAttachment[] = localAtts.map(la => {
                  const idbAtt = idbAttMap.get(la.id);
                  return {
                    ...la,
                    ...(idbAtt || {}),
                    dataUrl: (la.dataUrl && la.dataUrl.length > 0)
                      ? la.dataUrl
                      : (idbAtt?.dataUrl || ''),
                  };
                });

                const mergedDocs: any = { ...(enriched.documents || {}), ...(local.documents || {}) };
                Object.keys(mergedDocs).forEach(dk => {
                  const idbDoc = (enriched.documents as any)?.[dk];
                  const localDoc = (local.documents as any)?.[dk];
                  if (idbDoc?.fileUrl && (!localDoc?.fileUrl || localDoc.fileUrl.length === 0)) {
                    mergedDocs[dk] = {
                      ...mergedDocs[dk],
                      fileUrl: idbDoc.fileUrl,
                      fileName: mergedDocs[dk].fileName || idbDoc.fileName,
                      fileType: mergedDocs[dk].fileType || idbDoc.fileType,
                      fileSize: mergedDocs[dk].fileSize || idbDoc.fileSize,
                    };
                  }
                });

                return {
                  ...enriched,
                  ...local,
                  documents: mergedDocs,
                  attachments: mergedAtts,
                  equipments: mergedEqs,
                };
              });

            const prevIds = new Set(prev.map(p => p.id));
            const missingVehicles = idbVehicles
              .filter(iv => !prevIds.has(iv.id) && !deletedVehIds.has(iv.id))
              .map(normalizeVehicle)
              .map(v => ({
                ...v,
                equipments: (v.equipments || []).filter(e => !deletedEqIds.has(e.id)),
                attachments: (v.attachments || []).filter(a => !deletedAttIds.has(a.id)),
              }));

            const final = [...updatedList, ...missingVehicles];
            lastPersistedVehiclesRef.current = final;
            return final;
          });
        }

        if (idbOrders && idbOrders.length > 0) {
          setServiceOrders(prev => {
            const idbOrderMap = new Map<string, ServiceOrder>(
              idbOrders.filter(o => !deletedSoIds.has(o.id)).map((o: ServiceOrder) => [o.id, o])
            );
            const updatedOrders = prev
              .filter(local => !deletedSoIds.has(local.id))
              .map(local => {
                const idbMatch = idbOrderMap.get(local.id);
                if (!idbMatch) return local;
                const idbAttMap = new Map<string, OSAttachment>(
                  (idbMatch.attachments || []).map((a: OSAttachment) => [a.id, a])
                );
                const mergedAtts: OSAttachment[] = (local.attachments || []).map(la => {
                  const ia = idbAttMap.get(la.id);
                  return {
                    ...la,
                    ...(ia || {}),
                    dataUrl: (la.dataUrl && la.dataUrl.length > 0) ? la.dataUrl : (ia?.dataUrl || ''),
                  };
                });
                const mergedImages =
                  Array.isArray(idbMatch.images) && idbMatch.images.length > (local.images?.length || 0)
                    ? idbMatch.images
                    : local.images;
                return {
                  ...idbMatch,
                  ...local,
                  images: mergedImages,
                  attachments: mergedAtts.length > 0 ? mergedAtts : (idbMatch.attachments || []),
                };
              });

            const prevIds = new Set(prev.map(o => o.id));
            const missingOrders = idbOrders.filter(o => !prevIds.has(o.id) && !deletedSoIds.has(o.id));
            const final = [...updatedOrders, ...missingOrders];
            lastPersistedOrdersRef.current = final;
            return final;
          });
        }
      })
      .finally(() => {
        isIdbLoadedRef.current = true;
        idbReadyResolveRef.current?.();
      });
    return () => { isMounted = false; };
  }, []);

  // Sync to localStorage and IndexedDB with quota protection (deduplicated)
  useEffect(() => {
    try {
      localStorage.setItem('gestao_frotas_users', JSON.stringify(users));
    } catch (err) {
      console.debug('Failed to save users to localStorage:', err);
    }
  }, [users]);

  useEffect(() => {
    if (lastPersistedVehiclesRef.current === vehicles) return;
    lastPersistedVehiclesRef.current = vehicles;
    safeSaveVehiclesToLocalStorage(vehicles);
    if (isIdbLoadedRef.current) {
      saveVehiclesToIdb(vehicles);
    }
  }, [vehicles]);

  useEffect(() => {
    if (lastPersistedOrdersRef.current === serviceOrders) return;
    lastPersistedOrdersRef.current = serviceOrders;
    safeSaveServiceOrdersToLocalStorage(serviceOrders);
    if (isIdbLoadedRef.current) {
      saveServiceOrdersToIdb(serviceOrders);
    }
  }, [serviceOrders]);

  useEffect(() => {
    try {
      localStorage.setItem('gestao_frotas_notifications', JSON.stringify(notifications));
    } catch (err) {
      console.debug('Failed to save notifications to localStorage:', err);
    }
  }, [notifications]);

  useEffect(() => {
    try {
      localStorage.setItem('gestao_frotas_settings', JSON.stringify(settings));
    } catch (err) {
      console.debug('Failed to save settings to localStorage:', err);
    }
  }, [settings]);

  useEffect(() => {
    if (currentUser) {
      try {
        localStorage.setItem('gestao_frotas_current_user_id', currentUser.id);
      } catch {}
    }
  }, [currentUser]);

  useEffect(() => {
    if (isAuthenticated && !currentUser && users.length > 0) {
      const savedId = sessionStorage.getItem('gestao_frotas_current_user_id') || localStorage.getItem('gestao_frotas_current_user_id');
      if (savedId) {
        const found = users.find(u => u.id === savedId);
        if (found) setCurrentUser(sanitizeUserAtribuicoes(found));
      }
    }
  }, [isAuthenticated, currentUser, users]);

  // Automatic verification function for all documents (CRLV, CIV, CIPP, Tacógrafo)
  // and all equipments added to fleet with dates
  const checkAndGenerateExpirations = (
    currentVehicles: Vehicle[],
    thresholdDays: number
  ): { 
    autoNotifs: SystemNotification[]; 
    expiringCount: number; 
    expiredCount: number;
    docAlertsCount: number;
    equipmentAlertsCount: number;
  } => {
    const generated: SystemNotification[] = [];
    const nowStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const standardDocTypes: DocumentType[] = ['CRLV', 'CIV', 'CIPP', 'Tacógrafo'];
    let expiringCount = 0;
    let expiredCount = 0;
    let docAlertsCount = 0;
    let equipmentAlertsCount = 0;

    currentVehicles.forEach(vehicle => {
      // 1. Vehicle Documents (CRLV, CIV, CIPP, Tacógrafo)
      standardDocTypes.forEach(dtype => {
        if (vehicle.excludedDocuments?.includes(dtype)) return;
        const doc = vehicle.documents[dtype];
        if (doc && doc.expiryDate) {
          const diffDays = getDaysDifference(doc.expiryDate);
          const formattedExp = formatDisplayDate(doc.expiryDate);

          if (diffDays < 0) {
            expiredCount++;
            docAlertsCount++;
            generated.push({
              id: `notif-auto-doc-${vehicle.id}-${dtype}`,
              type: 'doc_expired',
              title: `🚨 Documento Vencido: ${dtype} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - O documento ${dtype} está vencido há ${Math.abs(diffDays)} dia(s) (vencido em ${formattedExp}). Regularização imediata obrigatória.`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: dtype,
              daysDiff: Math.abs(diffDays),
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          } else if (diffDays <= thresholdDays) {
            expiringCount++;
            docAlertsCount++;
            generated.push({
              id: `notif-auto-doc-${vehicle.id}-${dtype}`,
              type: 'doc_expiring',
              title: `⚠️ Documento Vencendo: ${dtype} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - O documento ${dtype} vence em ${diffDays} dia(s) (${formattedExp}). Providencie a renovação.`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: dtype,
              daysRemaining: diffDays,
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          }
        }
      });

      // 2. All Equipments added to fleet with dates (nextCalibrationDate or calibrationDate)
      (vehicle.equipments || []).forEach(eq => {
        const eqDate = eq.nextCalibrationDate || eq.calibrationDate;
        if (eqDate) {
          const diffDays = getDaysDifference(eqDate);
          const formattedExp = formatDisplayDate(eqDate);
          const eqName = eq.description || 'Equipamento';
          const tagInfo = eq.tag ? ` (${eq.tag})` : '';

          if (diffDays < 0) {
            expiredCount++;
            equipmentAlertsCount++;
            generated.push({
              id: `notif-auto-eq-${vehicle.id}-${eq.id}`,
              type: 'equipment_expired',
              title: `🚨 Calibração Vencida: ${eqName}${tagInfo} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - Equipamento ${eqName}${tagInfo} está com calibração vencida há ${Math.abs(diffDays)} dia(s) (venceu em ${formattedExp}). Certificado: ${eq.certificateNumber || 'N/A'}.`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: eq.tag || eqName,
              equipmentDescription: eqName,
              equipmentTag: eq.tag,
              daysDiff: Math.abs(diffDays),
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          } else if (diffDays <= thresholdDays) {
            expiringCount++;
            equipmentAlertsCount++;
            generated.push({
              id: `notif-auto-eq-${vehicle.id}-${eq.id}`,
              type: 'equipment_expiring',
              title: `⚠️ Calibração Vencendo: ${eqName}${tagInfo} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - Equipamento ${eqName}${tagInfo} vence em ${diffDays} dia(s) (${formattedExp}). Agende calibração antes do vencimento. Certificado: ${eq.certificateNumber || 'N/A'}.`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: eq.tag || eqName,
              equipmentDescription: eqName,
              equipmentTag: eq.tag,
              daysRemaining: diffDays,
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          }
        }
      });

      // 3. Any attachments with explicit expiration dates (e.g. Laudos)
      (vehicle.attachments || []).forEach(att => {
        if (att.expiryDate) {
          const diffDays = getDaysDifference(att.expiryDate);
          const formattedExp = formatDisplayDate(att.expiryDate);
          const attName = att.name || att.category || 'Anexo Técnico';

          if (diffDays < 0) {
            expiredCount++;
            docAlertsCount++;
            generated.push({
              id: `notif-auto-att-${vehicle.id}-${att.id}`,
              type: 'doc_expired',
              title: `🚨 Anexo/Laudo Vencido: ${attName} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - O anexo ${attName} está vencido há ${Math.abs(diffDays)} dia(s) (vencido em ${formattedExp}).`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: att.category || 'Laudo',
              daysDiff: Math.abs(diffDays),
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          } else if (diffDays <= thresholdDays) {
            expiringCount++;
            docAlertsCount++;
            generated.push({
              id: `notif-auto-att-${vehicle.id}-${att.id}`,
              type: 'doc_expiring',
              title: `⚠️ Anexo/Laudo Vencendo: ${attName} - Frota ${vehicle.fleetNumber}`,
              message: `Frota ${vehicle.fleetNumber} (${vehicle.plate}/${vehicle.uf}) - O anexo ${attName} vence em ${diffDays} dia(s) (${formattedExp}).`,
              vehicleId: vehicle.id,
              fleetNumber: vehicle.fleetNumber,
              plate: `${vehicle.plate}/${vehicle.uf}`,
              docType: att.category || 'Laudo',
              daysRemaining: diffDays,
              timestamp: `Hoje às ${nowStr}`,
              read: false,
            });
          }
        }
      });
    });

    return { 
      autoNotifs: generated, 
      expiringCount, 
      expiredCount,
      docAlertsCount,
      equipmentAlertsCount 
    };
  };

  // Sync automatic expiration notifications on vehicle updates or threshold change
  useEffect(() => {
    const { autoNotifs } = checkAndGenerateExpirations(vehicles, settings.daysThreshold);
    const deletedNotifs = getDeletedNotificationIds();

    setNotifications(prev => {
      // Keep non-auto notifications (like OS events)
      const nonAutoNotifs = prev.filter(n => !n.id.startsWith('notif-auto-') && !deletedNotifs.has(n.id));
      const prevAutoMap = new Map(prev.filter(n => n.id.startsWith('notif-auto-')).map(n => [n.id, n]));

      // Merge new auto notifications, preserving read state if previously marked read and excluding deleted ones
      const mergedAuto = autoNotifs
        .filter(an => !deletedNotifs.has(an.id))
        .map(an => {
          const existing = prevAutoMap.get(an.id);
          return existing ? { ...an, read: existing.read } : an;
        });

      return [...mergedAuto, ...nonAutoNotifs];
    });
  }, [vehicles, settings.daysThreshold]);

  // =========================================================================
  // SINCRONIZAÇÃO AUTOMÁTICA EM NUVEM ENTRE NAVEGADORES E DISPOSITIVOS (SUPABASE)
  // =========================================================================

  const parseTimestampMs = (val?: string): number => {
    if (!val) return 0;
    const t = new Date(val).getTime();
    return isNaN(t) ? 0 : t;
  };

  const buildLocalBinaryCacheHint = (currentVehicles: Vehicle[], currentSOs: ServiceOrder[]): LocalBinaryCacheHint => {
    const knownDocFileKeys = new Set<string>();
    const knownAttIds = new Set<string>();
    const knownEqIds = new Set<string>();
    const knownSoAttIds = new Set<string>();

    currentVehicles.forEach(v => {
      if (v.documents) {
        Object.entries(v.documents).forEach(([docType, doc]: [string, any]) => {
          if (doc?.fileUrl && doc.fileUrl.length > 0) {
            knownDocFileKeys.add(`${v.id}:${docType}`);
          }
        });
      }
      (v.attachments || []).forEach(att => {
        if (att.dataUrl && att.dataUrl.length > 0) {
          knownAttIds.add(att.id);
        }
      });
      (v.equipments || []).forEach(eq => {
        if ((eq.fileUrl && eq.fileUrl.length > 0) || (eq.dataUrl && eq.dataUrl.length > 0)) {
          knownEqIds.add(eq.id);
        }
      });
    });

    currentSOs.forEach(so => {
      (so.attachments || []).forEach(att => {
        if (att.dataUrl && att.dataUrl.length > 0) {
          knownSoAttIds.add(att.id);
        }
      });
    });

    return { knownDocFileKeys, knownAttIds, knownEqIds, knownSoAttIds };
  };

  const applyTombstoneLocally = (tomb: DeleteTombstone) => {
    if (!tomb?.entityType || !tomb?.entityId) return;
    switch (tomb.entityType) {
      case 'vehicle': {
        addDeletedVehicleId(tomb.entityId);
        removeCloudKnownId('vehicles', tomb.entityId);
        const next = vehiclesRef.current.filter(v => v.id !== tomb.entityId);
        if (next.length !== vehiclesRef.current.length) {
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
        break;
      }
      case 'service_order': {
        addDeletedServiceOrderId(tomb.entityId);
        removeCloudKnownId('serviceOrders', tomb.entityId);
        const next = serviceOrdersRef.current.filter(so => so.id !== tomb.entityId);
        if (next.length !== serviceOrdersRef.current.length) {
          serviceOrdersRef.current = next;
          persistServiceOrders(next);
          setServiceOrders(next);
        }
        break;
      }
      case 'user': {
        addDeletedUserId(tomb.entityId);
        removeCloudKnownId('users', tomb.entityId);
        const next = usersRef.current.filter(u => u.id !== tomb.entityId);
        if (next.length !== usersRef.current.length) {
          usersRef.current = next;
          setUsers(next);
        }
        break;
      }
      case 'vehicle_equipment': {
        addDeletedEquipmentId(tomb.entityId);
        const next = vehiclesRef.current.map(v => ({
          ...v,
          equipments: (v.equipments || []).filter(e => e.id !== tomb.entityId),
        }));
        vehiclesRef.current = next;
        persistVehicles(next);
        setVehicles(next);
        break;
      }
      case 'vehicle_attachment': {
        addDeletedAttachmentId(tomb.entityId);
        const next = vehiclesRef.current.map(v => ({
          ...v,
          attachments: (v.attachments || []).filter(a => a.id !== tomb.entityId),
        }));
        vehiclesRef.current = next;
        persistVehicles(next);
        setVehicles(next);
        break;
      }
      case 'notification': {
        addDeletedNotificationId(tomb.entityId);
        removeCloudKnownId('notifications', tomb.entityId);
        const next = notificationsRef.current.filter(n => n.id !== tomb.entityId);
        if (next.length !== notificationsRef.current.length) {
          notificationsRef.current = next;
          setNotifications(next);
        }
        break;
      }
      case 'vehicle_document':
        if (tomb.details?.vehicleId && tomb.details?.docType) {
          const vId = tomb.details.vehicleId;
          const dType = tomb.details.docType as DocumentType;
          const pending = loadPendingSync();
          const tombMs = parseTimestampMs(tomb.deletedAt);
          const next = vehiclesRef.current.map(v => {
            if (v.id !== vId) return v;
            const docUpdatedMs = parseTimestampMs(v.updatedAt);
            if (pending.vehicles.includes(vId) && docUpdatedMs > tombMs) return v;
            return {
              ...v,
              documents: { ...v.documents, [dType]: null },
              excludedDocuments: Array.from(new Set([...(v.excludedDocuments || []), dType])),
            };
          });
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
        break;
    }
  };

  const flushPendingChanges = async () => {
    if (SupabaseService.isRestricted()) return;
    const pending = loadPendingSync();
    const cloudKnown = loadCloudKnownIds();

    // 1. Flush deletes in parallel
    await Promise.allSettled([
      ...pending.deletedVehicles.map(id =>
        SupabaseService.deleteVehicle(id).then(ok => {
          if (ok) clearPendingDelete({ type: 'vehicle', id });
        })
      ),
      ...pending.deletedServiceOrders.map(id =>
        SupabaseService.deleteServiceOrder(id).then(ok => {
          if (ok) clearPendingDelete({ type: 'serviceOrder', id });
        })
      ),
      ...pending.deletedUsers.map(id =>
        SupabaseService.deleteUser(id).then(ok => {
          if (ok) clearPendingDelete({ type: 'user', id });
        })
      ),
      ...pending.deletedNotifications.map(id =>
        SupabaseService.deleteNotification(id).then(ok => {
          if (ok) clearPendingDelete({ type: 'notification', id });
        })
      ),
      ...pending.deletedEquipments.map(eq =>
        SupabaseService.deleteVehicleEquipment(eq.vehicleId, eq.equipmentId).then(ok => {
          if (ok) clearPendingDelete({ type: 'equipment', equipmentId: eq.equipmentId });
        })
      ),
      ...pending.deletedAttachments.map(att =>
        SupabaseService.deleteVehicleAttachment(att.vehicleId, att.attachmentId).then(ok => {
          if (ok) clearPendingDelete({ type: 'attachment', attachmentId: att.attachmentId });
        })
      ),
      ...pending.deletedDocuments.map(doc =>
        SupabaseService.deleteVehicleDocument(doc.vehicleId, doc.docType).then(ok => {
          if (ok) clearPendingDelete({ type: 'document', vehicleId: doc.vehicleId, docType: doc.docType });
        })
      ),
    ]);

    // 2. Flush pending upserts in parallel
    const upsertTasks: Promise<unknown>[] = [];

    pending.users.forEach(id => {
      const u = usersRef.current.find(x => x.id === id);
      if (u) {
        upsertTasks.push(
          SupabaseService.upsertUser(u).then(ok => {
            if (ok) {
              clearPendingUpsert('users', id);
              addCloudKnownId('users', id);
            }
          })
        );
      }
    });

    pending.vehicles.forEach(id => {
      const v = vehiclesRef.current.find(x => x.id === id);
      if (v) {
        upsertTasks.push(
          SupabaseService.upsertVehicle(v).then(ok => {
            if (ok) {
              clearPendingUpsert('vehicles', id);
              addCloudKnownId('vehicles', id);
            }
          })
        );
      }
    });

    pending.serviceOrders.forEach(id => {
      const so = serviceOrdersRef.current.find(x => x.id === id);
      if (so) {
        const veh = vehiclesRef.current.find(v => v.id === so.vehicleId);
        const vehicleAlreadySynced = cloudKnown.vehicles.includes(so.vehicleId) || pending.vehicles.includes(so.vehicleId);
        upsertTasks.push(
          SupabaseService.upsertServiceOrder(so, veh, { skipVehicleSync: vehicleAlreadySynced }).then(ok => {
            if (ok) {
              clearPendingUpsert('serviceOrders', id);
              addCloudKnownId('serviceOrders', id);
            }
          })
        );
      }
    });

    pending.notifications.forEach(id => {
      const n = notificationsRef.current.find(x => x.id === id);
      if (n) {
        upsertTasks.push(
          SupabaseService.upsertNotification(n).then(ok => {
            if (ok) {
              clearPendingUpsert('notifications', id);
              addCloudKnownId('notifications', id);
            }
          })
        );
      }
    });

    if (pending.settings) {
      upsertTasks.push(
        SupabaseService.upsertSettings(settingsRef.current).then(ok => {
          if (ok) markPendingSettings(false);
        })
      );
    }

    if (upsertTasks.length > 0) {
      await Promise.allSettled(upsertTasks);
    }
  };

  const hasPendingChanges = (): boolean => {
    const p = loadPendingSync();
    return (
      p.vehicles.length > 0 ||
      p.serviceOrders.length > 0 ||
      p.users.length > 0 ||
      p.notifications.length > 0 ||
      p.settings ||
      p.deletedVehicles.length > 0 ||
      p.deletedServiceOrders.length > 0 ||
      p.deletedUsers.length > 0 ||
      p.deletedNotifications.length > 0 ||
      p.deletedEquipments.length > 0 ||
      p.deletedAttachments.length > 0 ||
      p.deletedDocuments.length > 0
    );
  };

  const applyRemoteSnapshot = (remote: FetchAllResult) => {
    // 3. Processar tombstones remotos (exclusões feitas em outros navegadores/dispositivos)
    const remoteTombVeh = new Set<string>();
    const remoteTombSo = new Set<string>();
    const remoteTombUser = new Set<string>();
    const remoteTombEq = new Set<string>();
    const remoteTombAtt = new Set<string>();
    const remoteTombNotif = new Set<string>();
    const remoteTombDocs = new Map<string, { vehicleId: string; docType: string; deletedAt: string }>();
    let latestTombAt = '';

    (remote.tombstones || []).forEach(t => {
      if (t.deletedAt && (!latestTombAt || t.deletedAt > latestTombAt)) {
        latestTombAt = t.deletedAt;
      }
      if (t.entityType === 'vehicle') {
        remoteTombVeh.add(t.entityId);
        addDeletedVehicleId(t.entityId);
      } else if (t.entityType === 'service_order') {
        remoteTombSo.add(t.entityId);
        addDeletedServiceOrderId(t.entityId);
      } else if (t.entityType === 'user') {
        remoteTombUser.add(t.entityId);
        addDeletedUserId(t.entityId);
      } else if (t.entityType === 'vehicle_equipment') {
        remoteTombEq.add(t.entityId);
        addDeletedEquipmentId(t.entityId);
      } else if (t.entityType === 'vehicle_attachment') {
        remoteTombAtt.add(t.entityId);
        addDeletedAttachmentId(t.entityId);
      } else if (t.entityType === 'notification') {
        remoteTombNotif.add(t.entityId);
        addDeletedNotificationId(t.entityId);
      } else if (t.entityType === 'vehicle_document' && t.details?.vehicleId && t.details?.docType) {
        remoteTombDocs.set(`${t.details.vehicleId}:${t.details.docType}`, {
          vehicleId: t.details.vehicleId,
          docType: t.details.docType,
          deletedAt: t.deletedAt,
        });
      }
    });

    if (latestTombAt) {
      try { localStorage.setItem('gestao_frotas_last_tombstone_at', latestTombAt); } catch {}
    }
    try { localStorage.setItem('gestao_frotas_last_tombstone_count', String((remote.tombstones || []).length)); } catch {}

    const deletedVehIds = getDeletedVehicleIds();
    const deletedEqIds = getDeletedEquipmentIds();
    const deletedAttIds = getDeletedAttachmentIds();
    const deletedSoIds = getDeletedServiceOrderIds();
    const deletedUserIds = getDeletedUserIds();
    const deletedNotifIds = getDeletedNotificationIds();
    const pending = loadPendingSync();
    const cloudKnown = loadCloudKnownIds();

    // 4. Garantir remoção no Supabase se houver exclusão local pendente que apareceu no fetch
    (remote.vehicles || []).forEach(rv => {
      if (deletedVehIds.has(rv.id)) {
        SupabaseService.deleteVehicle(rv.id).catch(() => {});
      }
    });
    (remote.serviceOrders || []).forEach(rso => {
      if (deletedSoIds.has(rso.id)) {
        SupabaseService.deleteServiceOrder(rso.id).catch(() => {});
      }
    });
    (remote.users || []).forEach(ru => {
      if (deletedUserIds.has(ru.id)) {
        SupabaseService.deleteUser(ru.id).catch(() => {});
      }
    });

    // 5. Mesclagem autoritativa de Usuários (fora do updater do React para evitar duplicação em StrictMode)
    const remoteUsersClean = (remote.users || [])
      .filter(u => !deletedUserIds.has(u.id) && !remoteTombUser.has(u.id))
      .map(sanitizeUserAtribuicoes);
    const remoteUserMap = new Map(remoteUsersClean.map(u => [u.id, u]));

    const mergedUsers: User[] = [];
    const seenUserIds = new Set<string>();
    const usersToPush: User[] = [];

    usersRef.current.forEach(local => {
      if (deletedUserIds.has(local.id) || remoteTombUser.has(local.id)) return;
      const ru = remoteUserMap.get(local.id);
      if (!ru) {
        const isPendingLocal = pending.users.includes(local.id);
        const existedBeforeInCloud = cloudKnown.users.includes(local.id);
        if (isPendingLocal || (!cloudKnown.initialized && !existedBeforeInCloud)) {
          markPendingUpsert('users', local.id);
          usersToPush.push(local);
          mergedUsers.push(local);
          seenUserIds.add(local.id);
        }
        return;
      }

      const localMs = parseTimestampMs(local.updatedAt);
      const remoteMs = parseTimestampMs(ru.updatedAt);
      const localWins = pending.users.includes(local.id) && localMs >= remoteMs;
      if (localWins) {
        usersToPush.push(local);
        mergedUsers.push(local);
      } else {
        clearPendingUpsert('users', ru.id);
        mergedUsers.push(ru);
      }
      seenUserIds.add(local.id);
    });

    remoteUsersClean.forEach(ru => {
      if (!seenUserIds.has(ru.id)) {
        mergedUsers.push(ru);
        seenUserIds.add(ru.id);
      }
    });

    usersRef.current = mergedUsers;
    setUsers(mergedUsers);
    usersToPush.forEach(u => {
      SupabaseService.upsertUser(u).then(ok => {
        if (ok) {
          clearPendingUpsert('users', u.id);
          addCloudKnownId('users', u.id);
        }
      }).catch(() => {});
    });

    // 6. Mesclagem autoritativa de Veículos (preservação de binários + tombstones de documentos)
    const remoteVehiclesClean = (remote.vehicles || [])
      .filter(rv => !deletedVehIds.has(rv.id) && !remoteTombVeh.has(rv.id))
      .map(normalizeVehicle);
    const remoteVehMap = new Map(remoteVehiclesClean.map(rv => [rv.id, rv]));

    const updatedVehList: Vehicle[] = [];
    const seenVehIds = new Set<string>();
    const vehiclesToPush: Vehicle[] = [];

    const applyDocTombstonesToVehicle = (veh: Vehicle, allowPendingOverride: boolean): Vehicle => {
      if (remoteTombDocs.size === 0) return veh;
      let docsChanged = false;
      const nextDocs: any = { ...(veh.documents || {}) };
      const nextExcluded = new Set<string>(veh.excludedDocuments || []);
      remoteTombDocs.forEach(t => {
        if (t.vehicleId !== veh.id) return;
        const vehMs = parseTimestampMs(veh.updatedAt);
        const tombMs = parseTimestampMs(t.deletedAt);
        // Se o veículo foi atualizado depois do tombstone com o documento explicitamente ativo (re-cadastrado), não sobrescrever
        const docExplicitlyRestored = !nextExcluded.has(t.docType) && Boolean(nextDocs[t.docType]) && vehMs > tombMs + 2000;
        if ((allowPendingOverride && vehMs > tombMs) || docExplicitlyRestored) return;
        if (nextDocs[t.docType] !== null || !nextExcluded.has(t.docType)) {
          nextDocs[t.docType] = null;
          nextExcluded.add(t.docType);
          docsChanged = true;
        }
      });
      if (!docsChanged) return veh;
      return {
        ...veh,
        documents: nextDocs,
        excludedDocuments: Array.from(nextExcluded),
      };
    };

    vehiclesRef.current.forEach(local => {
      if (deletedVehIds.has(local.id) || remoteTombVeh.has(local.id)) return;
      const rm = remoteVehMap.get(local.id);

      if (!rm) {
        const isPendingLocal = pending.vehicles.includes(local.id);
        const existedBeforeInCloud = cloudKnown.vehicles.includes(local.id);
        if (isPendingLocal || (!cloudKnown.initialized && !existedBeforeInCloud)) {
          markPendingUpsert('vehicles', local.id);
          vehiclesToPush.push(local);
          updatedVehList.push(local);
          seenVehIds.add(local.id);
        }
        return;
      }

      const localMs = parseTimestampMs(local.updatedAt);
      const remoteMs = parseTimestampMs(rm.updatedAt);
      const isPendingVeh = pending.vehicles.includes(local.id);
      const localWins = isPendingVeh && localMs >= remoteMs;

      const localEqs = (local.equipments || []).filter(e => !deletedEqIds.has(e.id) && !remoteTombEq.has(e.id));
      const remoteEqs = (rm.equipments || []).filter(e => !deletedEqIds.has(e.id) && !remoteTombEq.has(e.id));
      const localEqMap = new Map(localEqs.map(e => [e.id, e]));
      const remoteEqMap = new Map(remoteEqs.map(e => [e.id, e]));

      let mergedEqs: VehicleEquipment[];
      if (localWins) {
        mergedEqs = localEqs.map(le => {
          const re = remoteEqMap.get(le.id);
          return {
            ...le,
            fileUrl: le.fileUrl || re?.fileUrl || undefined,
            dataUrl: le.dataUrl || re?.dataUrl || undefined,
          };
        });
      } else {
        mergedEqs = remoteEqs.map((re): VehicleEquipment => {
          const le = localEqMap.get(re.id);
          return {
            ...re,
            fileUrl: re.fileUrl || le?.fileUrl || undefined,
            dataUrl: re.dataUrl || re.fileUrl || le?.dataUrl || le?.fileUrl || undefined,
          };
        });
      }

      const localAtts = (local.attachments || []).filter(a => !deletedAttIds.has(a.id) && !remoteTombAtt.has(a.id));
      const remoteAtts = (rm.attachments || []).filter(a => !deletedAttIds.has(a.id) && !remoteTombAtt.has(a.id));
      const localAttMap = new Map(localAtts.map(a => [a.id, a]));
      const remoteAttMap = new Map(remoteAtts.map(a => [a.id, a]));

      let mergedAtts: VehicleAttachment[];
      if (localWins) {
        mergedAtts = localAtts.map(la => {
          const ra = remoteAttMap.get(la.id);
          return {
            ...la,
            dataUrl: (la.dataUrl && la.dataUrl.length > 0) ? la.dataUrl : (ra?.dataUrl || ''),
          };
        });
      } else {
        mergedAtts = remoteAtts.map((ra): VehicleAttachment => {
          const la = localAttMap.get(ra.id);
          return {
            ...ra,
            dataUrl: (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || ''),
          };
        });
      }

      const mergedDocs: any = localWins ? { ...(local.documents || {}) } : { ...(rm.documents || {}) };
      const allDocKeys = new Set([
        ...Object.keys(local.documents || {}),
        ...Object.keys(rm.documents || {}),
      ]);
      const effectiveExcluded = localWins ? (local.excludedDocuments || []) : (rm.excludedDocuments || []);
      allDocKeys.forEach(dk => {
        if (dk === '_vacuumReadings' || dk === '_excludedDocuments') return;
        if (effectiveExcluded.includes(dk)) {
          mergedDocs[dk] = null;
          return;
        }
        const localDoc = (local.documents as any)?.[dk];
        const remoteDoc = (rm.documents as any)?.[dk];
        const baseDoc = localWins ? localDoc : remoteDoc;
        const fallbackDoc = localWins ? remoteDoc : localDoc;
        if (!baseDoc) {
          mergedDocs[dk] = null;
          return;
        }
        if ((!baseDoc.fileUrl || baseDoc.fileUrl.length === 0) && fallbackDoc?.fileUrl) {
          mergedDocs[dk] = {
            ...baseDoc,
            fileUrl: fallbackDoc.fileUrl,
            fileName: baseDoc.fileName || fallbackDoc.fileName,
            fileType: baseDoc.fileType || fallbackDoc.fileType,
            fileSize: baseDoc.fileSize || fallbackDoc.fileSize,
          };
        }
      });

      if (localWins) {
        const mergedLocal = applyDocTombstonesToVehicle(
          {
            ...rm,
            ...local,
            documents: mergedDocs,
            attachments: mergedAtts,
            equipments: mergedEqs,
          },
          true
        );
        vehiclesToPush.push(mergedLocal);
        updatedVehList.push(mergedLocal);
      } else {
        clearPendingUpsert('vehicles', rm.id);
        const mergedRemote = applyDocTombstonesToVehicle(
          {
            ...local,
            ...rm,
            documents: mergedDocs,
            attachments: mergedAtts,
            equipments: mergedEqs,
          },
          false
        );
        updatedVehList.push(mergedRemote);
      }
      seenVehIds.add(local.id);
    });

    remoteVehiclesClean.forEach(rv => {
      if (!seenVehIds.has(rv.id)) {
        const cleanRemote = applyDocTombstonesToVehicle(
          {
            ...rv,
            equipments: (rv.equipments || []).filter(e => !deletedEqIds.has(e.id) && !remoteTombEq.has(e.id)),
            attachments: (rv.attachments || []).filter(a => !deletedAttIds.has(a.id) && !remoteTombAtt.has(a.id)),
          },
          false
        );
        updatedVehList.push(cleanRemote);
        seenVehIds.add(rv.id);
      }
    });

    const finalVehicles = updatedVehList.filter(v => !deletedVehIds.has(v.id) && !remoteTombVeh.has(v.id));
    vehiclesRef.current = finalVehicles;
    persistVehicles(finalVehicles);
    setVehicles(finalVehicles);
    vehiclesToPush.forEach(v => {
      SupabaseService.upsertVehicle(v).then(ok => {
        if (ok) {
          clearPendingUpsert('vehicles', v.id);
          addCloudKnownId('vehicles', v.id);
        }
      }).catch(() => {});
    });

    // 7. Mesclagem autoritativa de Ordens de Serviço
    const remoteSoClean = (remote.serviceOrders || [])
      .filter(so => !deletedSoIds.has(so.id) && !remoteTombSo.has(so.id));
    const remoteSoMap = new Map(remoteSoClean.map(so => [so.id, so]));

    const mergedSoList: ServiceOrder[] = [];
    const seenSoIds = new Set<string>();
    const ordersToPush: ServiceOrder[] = [];

    serviceOrdersRef.current.forEach(local => {
      if (deletedSoIds.has(local.id) || remoteTombSo.has(local.id)) return;
      const rso = remoteSoMap.get(local.id);

      if (!rso) {
        const isPendingLocal = pending.serviceOrders.includes(local.id);
        const existedBeforeInCloud = cloudKnown.serviceOrders.includes(local.id);
        if (isPendingLocal || (!cloudKnown.initialized && !existedBeforeInCloud)) {
          markPendingUpsert('serviceOrders', local.id);
          ordersToPush.push(local);
          mergedSoList.push(local);
          seenSoIds.add(local.id);
        }
        return;
      }

      const localMs = parseTimestampMs(local.updatedAt);
      const remoteMs = parseTimestampMs(rso.updatedAt);
      const localWins = pending.serviceOrders.includes(local.id) && localMs >= remoteMs;

      if (localWins) {
        ordersToPush.push(local);
        mergedSoList.push(local);
      } else {
        clearPendingUpsert('serviceOrders', rso.id);
        const localAttMap = new Map((local.attachments || []).map(a => [a.id, a]));
        const mergedAtts = (rso.attachments || []).map(ra => {
          const la = localAttMap.get(ra.id);
          return {
            ...ra,
            dataUrl: (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || ''),
          };
        });
        mergedSoList.push({
          ...local,
          ...rso,
          attachments: mergedAtts.length > 0 ? mergedAtts : (local.attachments || []),
          images: (rso.images && rso.images.length > 0) ? rso.images : (local.images || []),
        });
      }
      seenSoIds.add(local.id);
    });

    remoteSoClean.forEach(rso => {
      if (!seenSoIds.has(rso.id)) {
        mergedSoList.push(rso);
        seenSoIds.add(rso.id);
      }
    });

    serviceOrdersRef.current = mergedSoList;
    persistServiceOrders(mergedSoList);
    setServiceOrders(mergedSoList);
    ordersToPush.forEach(so => {
      const veh = vehiclesRef.current.find(v => v.id === so.vehicleId);
      SupabaseService.upsertServiceOrder(so, veh).then(ok => {
        if (ok) {
          clearPendingUpsert('serviceOrders', so.id);
          addCloudKnownId('serviceOrders', so.id);
        }
      }).catch(() => {});
    });

    // 8. Mesclagem de Notificações (OS + estado de leitura)
    const remoteNotifsClean = (remote.notifications || [])
      .filter(n => !deletedNotifIds.has(n.id) && !remoteTombNotif.has(n.id));
    const remoteNotifMap = new Map(remoteNotifsClean.map(n => [n.id, n]));

    const mergedNotifs: SystemNotification[] = [];
    const seenNotifIds = new Set<string>();

    notificationsRef.current.forEach(local => {
      if (deletedNotifIds.has(local.id) || remoteTombNotif.has(local.id)) return;
      const rn = remoteNotifMap.get(local.id);
      if (!rn) {
        if (local.id.startsWith('notif-auto-') || pending.notifications.includes(local.id)) {
          mergedNotifs.push(local);
          seenNotifIds.add(local.id);
        }
        return;
      }
      mergedNotifs.push({
        ...rn,
        read: Boolean(local.read || rn.read),
      });
      seenNotifIds.add(local.id);
    });

    remoteNotifsClean.forEach(rn => {
      if (!seenNotifIds.has(rn.id)) {
        mergedNotifs.push(rn);
        seenNotifIds.add(rn.id);
      }
    });

    notificationsRef.current = mergedNotifs;
    setNotifications(mergedNotifs);

    // 9. Mesclagem de Configurações de Alertas (notification_settings)
    if (remote.settings) {
      const localSettingsMs = parseTimestampMs(settingsRef.current.updatedAt);
      const remoteSettingsMs = parseTimestampMs(remote.settings.updatedAt);
      if (pending.settings && localSettingsMs >= remoteSettingsMs) {
        SupabaseService.upsertSettings(settingsRef.current).then(ok => {
          if (ok) markPendingSettings(false);
        }).catch(() => {});
      } else {
        markPendingSettings(false);
        const nextSettings = { ...settingsRef.current, ...remote.settings };
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
      }
    }

    return {
      remoteVehiclesClean,
      remoteSoClean,
      remoteUsersClean,
      remoteNotifsClean,
    };
  };

  /**
   * Hidrata apenas arquivos binários recém-baixados na Fase 2 sem sobrescrever edições mais recentes
   */
  const mergeHydratedBlobsOnly = (remote: FetchAllResult) => {
    const remoteVehMap = new Map((remote.vehicles || []).map(v => [v.id, normalizeVehicle(v)]));
    let vehiclesUpdated = false;
    const nextVehicles = vehiclesRef.current.map(local => {
      const rv = remoteVehMap.get(local.id);
      if (!rv) return local;

      let changed = false;

      const remoteDocObj: any = rv.documents || {};
      const nextDocs: any = { ...(local.documents || {}) };
      const excluded = new Set(local.excludedDocuments || []);
      Object.keys(nextDocs).forEach(dk => {
        if (dk === '_vacuumReadings' || dk === '_excludedDocuments' || excluded.has(dk)) return;
        const ld = nextDocs[dk];
        const rd = remoteDocObj[dk];
        if (ld && (!ld.fileUrl || ld.fileUrl.length === 0) && rd?.fileUrl) {
          nextDocs[dk] = {
            ...ld,
            fileUrl: rd.fileUrl,
            fileName: ld.fileName || rd.fileName,
            fileType: ld.fileType || rd.fileType,
            fileSize: ld.fileSize || rd.fileSize,
          };
          changed = true;
        }
      });

      const remoteAttMap = new Map((rv.attachments || []).map(a => [a.id, a]));
      const nextAtts = (local.attachments || []).map(la => {
        if (la.dataUrl && la.dataUrl.length > 0) return la;
        const ra = remoteAttMap.get(la.id);
        if (ra?.dataUrl) {
          changed = true;
          return { ...la, dataUrl: ra.dataUrl };
        }
        return la;
      });

      const remoteEqMap = new Map((rv.equipments || []).map(e => [e.id, e]));
      const nextEqs = (local.equipments || []).map(le => {
        if ((le.fileUrl && le.fileUrl.length > 0) || (le.dataUrl && le.dataUrl.length > 0)) return le;
        const re = remoteEqMap.get(le.id);
        const blob = re?.fileUrl || re?.dataUrl;
        if (blob) {
          changed = true;
          return { ...le, fileUrl: blob, dataUrl: blob };
        }
        return le;
      });

      if (!changed) return local;
      vehiclesUpdated = true;
      return { ...local, documents: nextDocs, attachments: nextAtts, equipments: nextEqs };
    });

    if (vehiclesUpdated) {
      vehiclesRef.current = nextVehicles;
      persistVehicles(nextVehicles);
      setVehicles(nextVehicles);
    }

    const remoteSoMap = new Map((remote.serviceOrders || []).map(so => [so.id, so]));
    let ordersUpdated = false;
    const nextOrders = serviceOrdersRef.current.map(local => {
      const rso = remoteSoMap.get(local.id);
      if (!rso) return local;
      let changed = false;
      const remoteAttMap = new Map((rso.attachments || []).map(a => [a.id, a]));
      const nextAtts = (local.attachments || []).map(la => {
        if (la.dataUrl && la.dataUrl.length > 0) return la;
        const ra = remoteAttMap.get(la.id);
        if (ra?.dataUrl) {
          changed = true;
          return { ...la, dataUrl: ra.dataUrl };
        }
        return la;
      });
      if (!changed) return local;
      ordersUpdated = true;
      return { ...local, attachments: nextAtts };
    });

    if (ordersUpdated) {
      serviceOrdersRef.current = nextOrders;
      persistServiceOrders(nextOrders);
      setServiceOrders(nextOrders);
    }
  };

  const executeAutoSync = async (isInitial = false): Promise<{ success: boolean; message: string; partialBlobs?: boolean }> => {
    if (syncInFlightRef.current) {
      return syncInFlightRef.current;
    }

    const run = async (): Promise<{ success: boolean; message: string; partialBlobs?: boolean }> => {
      const config = getSupabaseConfig();
      if (!config.isConfigured || SupabaseService.isRestricted()) {
        if (isInitial) setIsInitialCloudSyncing(false);
        return { success: false, message: 'Supabase offline ou restrito. Operando com armazenamento local seguro.' };
      }

      try {
        if (isInitial) {
          // Aguardar IndexedDB carregar com timeout de segurança para nunca travar o acesso em navegadores restritos
          await Promise.race([
            idbReadyPromiseRef.current,
            new Promise<void>(resolve => setTimeout(resolve, 1500)),
          ]);
        }

        // 1. Enviar pendências locais primeiro (offline-first)
        await flushPendingChanges();

        // 2. Buscar dados da nuvem em 2 fases:
        //    Fase 1 (~170KB) desbloqueia login e lista completa imediatamente via callback
        //    Fase 2 baixa binários ausentes em lotes pequenos sem travar o sistema
        const cacheHint = buildLocalBinaryCacheHint(vehiclesRef.current, serviceOrdersRef.current);
        let metadataApplied = false;

        const remote = await SupabaseService.fetchAll(cacheHint, (metaRemote) => {
          applyRemoteSnapshot(metaRemote);
          metadataApplied = true;
          if (isInitial) setIsInitialCloudSyncing(false);
        });

        let summaryCounts: {
          remoteVehiclesClean: Vehicle[];
          remoteSoClean: ServiceOrder[];
          remoteUsersClean: User[];
          remoteNotifsClean: SystemNotification[];
        };

        if (metadataApplied) {
          if (remote.hydratedBlobCount && remote.hydratedBlobCount > 0) {
            mergeHydratedBlobsOnly(remote);
          }
          const deletedVehIds = getDeletedVehicleIds();
          const deletedSoIds = getDeletedServiceOrderIds();
          const deletedUserIds = getDeletedUserIds();
          const deletedNotifIds = getDeletedNotificationIds();
          summaryCounts = {
            remoteVehiclesClean: (remote.vehicles || []).filter(v => !deletedVehIds.has(v.id)),
            remoteSoClean: (remote.serviceOrders || []).filter(s => !deletedSoIds.has(s.id)),
            remoteUsersClean: (remote.users || []).filter(u => !deletedUserIds.has(u.id)),
            remoteNotifsClean: (remote.notifications || []).filter(n => !deletedNotifIds.has(n.id)),
          };
        } else {
          summaryCounts = applyRemoteSnapshot(remote);
        }

        // 10. Atualizar catálogo de IDs conhecidos na nuvem
        saveCloudKnownIds({
          vehicles: summaryCounts.remoteVehiclesClean.map(v => v.id),
          serviceOrders: summaryCounts.remoteSoClean.map(so => so.id),
          users: summaryCounts.remoteUsersClean.map(u => u.id),
          notifications: summaryCounts.remoteNotifsClean.map(n => n.id),
          initialized: true,
        });

        return {
          success: true,
          partialBlobs: remote.partialBlobs,
          message: `Sincronizado na nuvem! (${summaryCounts.remoteVehiclesClean.length} veículos, ${summaryCounts.remoteSoClean.length} OSs, ${summaryCounts.remoteUsersClean.length} usuários)`
        };
      } catch (err: any) {
        console.debug('Aviso no sincronismo automático:', err?.message);
        return {
          success: false,
          message: err?.message || 'Erro ao sincronizar com o banco de dados'
        };
      } finally {
        if (isInitial) setIsInitialCloudSyncing(false);
        syncInFlightRef.current = null;
      }
    };

    const promise = run();
    syncInFlightRef.current = promise;
    return promise;
  };

  // Verificação leve por digest + Delta Sync incremental (baixa apenas os IDs alterados)
  const checkDigestAndSyncIfNeeded = async (): Promise<void> => {
    const config = getSupabaseConfig();
    if (!config.isConfigured || SupabaseService.isRestricted()) return;
    if (syncInFlightRef.current) return;
    if (digestInFlightRef.current) return digestInFlightRef.current;

    const now = Date.now();
    if (now - lastDigestCheckAtRef.current < 2000) return;
    lastDigestCheckAtRef.current = now;

    const run = async () => {
      try {
        if (hasPendingChanges()) {
          await executeAutoSync(false);
          return;
        }

        const cloudKnown = loadCloudKnownIds();
        if (!cloudKnown.initialized) {
          await executeAutoSync(false);
          return;
        }

        const digest = await SupabaseService.fetchSyncDigest();
        if (!digest) return;

        const deletedVehIds = getDeletedVehicleIds();
        const deletedSoIds = getDeletedServiceOrderIds();
        const deletedUserIds = getDeletedUserIds();
        const deletedNotifIds = getDeletedNotificationIds();
        const deletedEqIds = getDeletedEquipmentIds();
        const deletedAttIds = getDeletedAttachmentIds();

        const localVehMap = new Map(vehiclesRef.current.map(v => [v.id, v]));
        const localSoMap = new Map(serviceOrdersRef.current.map(s => [s.id, s]));
        const localUserMap = new Map(usersRef.current.map(u => [u.id, u]));
        const localNotifMap = new Map(notificationsRef.current.map(n => [n.id, n]));

        const remoteVehIdsSet = new Set(digest.vehicles.map(v => v.id));
        const remoteSoIdsSet = new Set(digest.serviceOrders.map(s => s.id));
        const remoteUserIdsSet = new Set(digest.users.map(u => u.id));

        const changedVehIds = digest.vehicles
          .filter(rv => {
            if (deletedVehIds.has(rv.id)) return false;
            const lv = localVehMap.get(rv.id);
            if (!lv) return true;
            if (!rv.updatedAt) return false;
            if (!lv.updatedAt) return true;
            return Math.abs(parseTimestampMs(rv.updatedAt) - parseTimestampMs(lv.updatedAt)) > 5;
          })
          .map(rv => rv.id);

        const changedSoIds = digest.serviceOrders
          .filter(rs => {
            if (deletedSoIds.has(rs.id)) return false;
            const ls = localSoMap.get(rs.id);
            if (!ls) return true;
            if (!rs.updatedAt) return false;
            if (!ls.updatedAt) return true;
            return Math.abs(parseTimestampMs(rs.updatedAt) - parseTimestampMs(ls.updatedAt)) > 5;
          })
          .map(rs => rs.id);

        const changedUserIds = digest.users
          .filter(ru => {
            if (deletedUserIds.has(ru.id)) return false;
            const lu = localUserMap.get(ru.id);
            if (!lu) return true;
            if (!ru.updatedAt) return false;
            if (!lu.updatedAt) return true;
            return Math.abs(parseTimestampMs(ru.updatedAt) - parseTimestampMs(lu.updatedAt)) > 5;
          })
          .map(ru => ru.id);

        const removedVehIds = cloudKnown.vehicles.filter(id => !remoteVehIdsSet.has(id));
        const removedSoIds = cloudKnown.serviceOrders.filter(id => !remoteSoIdsSet.has(id));
        const removedUserIds = cloudKnown.users.filter(id => !remoteUserIdsSet.has(id));

        const remoteNotifsNonAuto = digest.notifications.filter(rn => !rn.id.startsWith('notif-auto-'));
        const remoteNotifIdsSet = new Set(remoteNotifsNonAuto.map(rn => rn.id));
        const localNotifsNonAuto = notificationsRef.current.filter(
          n => !n.id.startsWith('notif-auto-') && !deletedNotifIds.has(n.id)
        );
        const needNotifs =
          remoteNotifsNonAuto.some(rn => {
            if (deletedNotifIds.has(rn.id)) return false;
            const ln = localNotifMap.get(rn.id);
            return !ln || ln.read !== rn.read;
          }) ||
          localNotifsNonAuto.some(ln => !remoteNotifIdsSet.has(ln.id)) ||
          cloudKnown.notifications.some(id => !id.startsWith('notif-auto-') && !remoteNotifIdsSet.has(id));

        const needSettings = Boolean(
          digest.settingsUpdatedAt &&
          (!settingsRef.current.updatedAt ||
            Math.abs(parseTimestampMs(digest.settingsUpdatedAt) - parseTimestampMs(settingsRef.current.updatedAt)) > 5)
        );

        const lastTombAt = localStorage.getItem('gestao_frotas_last_tombstone_at') || '';
        const lastTombCount = Number(localStorage.getItem('gestao_frotas_last_tombstone_count') || '0');
        const needTombstones =
          Boolean(digest.latestTombstoneAt && digest.latestTombstoneAt !== lastTombAt) ||
          digest.tombstonesCount !== lastTombCount;

        const hasDeltaFetch =
          changedVehIds.length > 0 ||
          changedSoIds.length > 0 ||
          changedUserIds.length > 0 ||
          needNotifs ||
          needSettings ||
          needTombstones;

        if (!hasDeltaFetch && removedVehIds.length === 0 && removedSoIds.length === 0 && removedUserIds.length === 0) {
          return;
        }

        if (digest.latestTombstoneAt) {
          try { localStorage.setItem('gestao_frotas_last_tombstone_at', digest.latestTombstoneAt); } catch {}
        }
        try { localStorage.setItem('gestao_frotas_last_tombstone_count', String(digest.tombstonesCount || 0)); } catch {}

        let activeDeletedVehIds = deletedVehIds;
        let activeDeletedSoIds = deletedSoIds;
        let activeDeletedUserIds = deletedUserIds;
        let activeDeletedNotifIds = deletedNotifIds;
        let activeDeletedEqIds = deletedEqIds;
        let activeDeletedAttIds = deletedAttIds;

        if (hasDeltaFetch) {
          const cacheHint = buildLocalBinaryCacheHint(vehiclesRef.current, serviceOrdersRef.current);
          const delta = await SupabaseService.fetchSelective(
            {
              vehicleIds: changedVehIds,
              serviceOrderIds: changedSoIds,
              userIds: changedUserIds,
              fetchNotifications: needNotifs,
              fetchSettings: needSettings,
              fetchTombstones: needTombstones,
            },
            cacheHint
          );

          if (delta.tombstones && delta.tombstones.length > 0) {
            delta.tombstones.forEach(t => applyTombstoneLocally(t));
            activeDeletedVehIds = getDeletedVehicleIds();
            activeDeletedSoIds = getDeletedServiceOrderIds();
            activeDeletedUserIds = getDeletedUserIds();
            activeDeletedNotifIds = getDeletedNotificationIds();
            activeDeletedEqIds = getDeletedEquipmentIds();
            activeDeletedAttIds = getDeletedAttachmentIds();
          }

          if (delta.users.length > 0 || removedUserIds.length > 0) {
            const removedUserSet = new Set(removedUserIds);
            const deltaUserMap = new Map(
              delta.users.filter(u => !activeDeletedUserIds.has(u.id)).map(u => [u.id, sanitizeUserAtribuicoes(u)])
            );
            const nextUsers: User[] = [];
            const seen = new Set<string>();
            usersRef.current.forEach(local => {
              if (activeDeletedUserIds.has(local.id) || removedUserSet.has(local.id)) return;
              const du = deltaUserMap.get(local.id);
              nextUsers.push(du || local);
              seen.add(local.id);
            });
            deltaUserMap.forEach((du, id) => {
              if (!seen.has(id)) {
                nextUsers.push(du);
                seen.add(id);
              }
            });
            usersRef.current = nextUsers;
            setUsers(nextUsers);
          }

          if (delta.vehicles.length > 0 || removedVehIds.length > 0) {
            const removedVehSet = new Set(removedVehIds);
            const deltaVehMap = new Map(
              delta.vehicles.filter(v => !activeDeletedVehIds.has(v.id)).map(v => [v.id, normalizeVehicle(v)])
            );
            const nextVehicles: Vehicle[] = [];
            const seen = new Set<string>();
            vehiclesRef.current.forEach(local => {
              if (activeDeletedVehIds.has(local.id) || removedVehSet.has(local.id)) return;
              const dv = deltaVehMap.get(local.id);
              if (!dv) {
                nextVehicles.push(local);
                seen.add(local.id);
                return;
              }
              const localEqMap = new Map((local.equipments || []).map(e => [e.id, e]));
              const mergedEqs: VehicleEquipment[] = (dv.equipments || [])
                .filter(e => !activeDeletedEqIds.has(e.id))
                .map(re => {
                  const le = localEqMap.get(re.id);
                  return {
                    ...re,
                    fileUrl: re.fileUrl || le?.fileUrl || undefined,
                    dataUrl: re.dataUrl || re.fileUrl || le?.dataUrl || le?.fileUrl || undefined,
                  };
                });
              const localAttMap = new Map((local.attachments || []).map(a => [a.id, a]));
              const mergedAtts: VehicleAttachment[] = (dv.attachments || [])
                .filter(a => !activeDeletedAttIds.has(a.id))
                .map(ra => {
                  const la = localAttMap.get(ra.id);
                  return {
                    ...ra,
                    dataUrl: (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || ''),
                  };
                });
              const mergedDocs: any = { ...(dv.documents || {}) };
              const excluded = dv.excludedDocuments || [];
              Object.keys(mergedDocs).forEach(dk => {
                if (dk === '_vacuumReadings' || dk === '_excludedDocuments') return;
                if (excluded.includes(dk)) {
                  mergedDocs[dk] = null;
                  return;
                }
                const rd = mergedDocs[dk];
                const ld = (local.documents as any)?.[dk];
                if (rd && !rd.fileUrl && ld?.fileUrl) {
                  mergedDocs[dk] = {
                    ...rd,
                    fileUrl: ld.fileUrl,
                    fileName: rd.fileName || ld.fileName,
                    fileType: rd.fileType || ld.fileType,
                    fileSize: rd.fileSize || ld.fileSize,
                  };
                }
              });
              nextVehicles.push({
                ...local,
                ...dv,
                documents: mergedDocs,
                attachments: mergedAtts,
                equipments: mergedEqs,
              });
              seen.add(local.id);
            });
            deltaVehMap.forEach((dv, id) => {
              if (!seen.has(id)) {
                nextVehicles.push({
                  ...dv,
                  equipments: (dv.equipments || []).filter(e => !activeDeletedEqIds.has(e.id)),
                  attachments: (dv.attachments || []).filter(a => !activeDeletedAttIds.has(a.id)),
                });
                seen.add(id);
              }
            });
            vehiclesRef.current = nextVehicles;
            persistVehicles(nextVehicles);
            setVehicles(nextVehicles);
          }

          if (delta.serviceOrders.length > 0 || removedSoIds.length > 0) {
            const removedSoSet = new Set(removedSoIds);
            const deltaSoMap = new Map(
              delta.serviceOrders.filter(s => !activeDeletedSoIds.has(s.id)).map(s => [s.id, s])
            );
            const nextOrders: ServiceOrder[] = [];
            const seen = new Set<string>();
            serviceOrdersRef.current.forEach(local => {
              if (activeDeletedSoIds.has(local.id) || removedSoSet.has(local.id)) return;
              const dso = deltaSoMap.get(local.id);
              if (!dso) {
                nextOrders.push(local);
                seen.add(local.id);
                return;
              }
              const localAttMap = new Map((local.attachments || []).map(a => [a.id, a]));
              const mergedAtts = (dso.attachments || []).map(ra => {
                const la = localAttMap.get(ra.id);
                return {
                  ...ra,
                  dataUrl: (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || ''),
                };
              });
              nextOrders.push({
                ...local,
                ...dso,
                attachments: mergedAtts.length > 0 ? mergedAtts : (local.attachments || []),
                images: (dso.images && dso.images.length > 0) ? dso.images : (local.images || []),
              });
              seen.add(local.id);
            });
            deltaSoMap.forEach((dso, id) => {
              if (!seen.has(id)) {
                nextOrders.push(dso);
                seen.add(id);
              }
            });
            serviceOrdersRef.current = nextOrders;
            persistServiceOrders(nextOrders);
            setServiceOrders(nextOrders);
          }

          if (delta.notifications) {
            const remoteNotifsClean = delta.notifications.filter(n => !activeDeletedNotifIds.has(n.id));
            const remoteNotifMap = new Map(remoteNotifsClean.map(n => [n.id, n]));
            const nextNotifs: SystemNotification[] = [];
            const seenIds = new Set<string>();
            notificationsRef.current.forEach(local => {
              if (activeDeletedNotifIds.has(local.id)) return;
              const rn = remoteNotifMap.get(local.id);
              if (!rn) {
                if (local.id.startsWith('notif-auto-')) {
                  nextNotifs.push(local);
                  seenIds.add(local.id);
                }
                return;
              }
              nextNotifs.push({ ...rn, read: Boolean(local.read || rn.read) });
              seenIds.add(local.id);
            });
            remoteNotifsClean.forEach(rn => {
              if (!seenIds.has(rn.id)) {
                nextNotifs.push(rn);
                seenIds.add(rn.id);
              }
            });
            notificationsRef.current = nextNotifs;
            setNotifications(nextNotifs);
          }

          if (delta.settings) {
            markPendingSettings(false);
            const nextSettings = { ...settingsRef.current, ...delta.settings };
            settingsRef.current = nextSettings;
            setSettings(nextSettings);
          }
        } else {
          // Only remote removals detected by digest
          if (removedUserIds.length > 0) {
            const removedUserSet = new Set(removedUserIds);
            const nextUsers = usersRef.current.filter(u => !removedUserSet.has(u.id));
            usersRef.current = nextUsers;
            setUsers(nextUsers);
          }
          if (removedVehIds.length > 0) {
            const removedVehSet = new Set(removedVehIds);
            const nextVehicles = vehiclesRef.current.filter(v => !removedVehSet.has(v.id));
            vehiclesRef.current = nextVehicles;
            persistVehicles(nextVehicles);
            setVehicles(nextVehicles);
          }
          if (removedSoIds.length > 0) {
            const removedSoSet = new Set(removedSoIds);
            const nextOrders = serviceOrdersRef.current.filter(s => !removedSoSet.has(s.id));
            serviceOrdersRef.current = nextOrders;
            persistServiceOrders(nextOrders);
            setServiceOrders(nextOrders);
          }
        }

        saveCloudKnownIds({
          vehicles: digest.vehicles.map(v => v.id).filter(id => !activeDeletedVehIds.has(id)),
          serviceOrders: digest.serviceOrders.map(s => s.id).filter(id => !activeDeletedSoIds.has(id)),
          users: digest.users.map(u => u.id).filter(id => !activeDeletedUserIds.has(id)),
          notifications: digest.notifications.map(n => n.id).filter(id => !activeDeletedNotifIds.has(id)),
          initialized: true,
        });
      } catch (err: any) {
        console.debug('Aviso na verificação incremental:', err?.message);
      } finally {
        digestInFlightRef.current = null;
      }
    };

    const p = run();
    digestInFlightRef.current = p;
    return p;
  };

  // Sincronização automática contínua em segundo plano + Supabase Realtime em todas as tabelas
  useEffect(() => {
    let isMounted = true;
    const config = getSupabaseConfig();
    if (!config.isConfigured) {
      setIsInitialCloudSyncing(false);
      return;
    }

    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // 1. Carga inicial automática imediata (aguarda IndexedDB com timeout) + retentativa rápida se falhar inicialmente
    const runInitialWithRetry = (attempt = 0) => {
      executeAutoSync(attempt === 0).then(res => {
        if (!isMounted || SupabaseService.isRestricted()) return;
        if ((!res.success || res.partialBlobs) && attempt < 2) {
          const delayMs = res.partialBlobs ? 4000 : 2000 * (attempt + 1);
          retryTimer = setTimeout(() => {
            if (isMounted) runInitialWithRetry(attempt + 1);
          }, delayMs);
        }
      });
    };
    runInitialWithRetry(0);

    // 2. Inscrição em tempo real (Supabase Realtime WebSockets) para todos os módulos
    const unsubscribe = SupabaseService.subscribeToChanges({
      onVehicleChange: (event, payload) => {
        if (!isMounted) return;
        const deletedVehIds = getDeletedVehicleIds();
        const deletedEqIds = getDeletedEquipmentIds();
        const deletedAttIds = getDeletedAttachmentIds();

        if ((event === 'INSERT' || event === 'UPDATE') && payload.new) {
          const veh = normalizeVehicle(toFrontendVehicle(payload.new));
          if (deletedVehIds.has(veh.id)) {
            SupabaseService.deleteVehicle(veh.id).catch(() => {});
            return;
          }
          addCloudKnownId('vehicles', veh.id);

          const pending = loadPendingSync();
          const existing = vehiclesRef.current.find(v => v.id === veh.id);
          let needsFullBlobFetch = false;

          if (existing) {
            const localMs = parseTimestampMs(existing.updatedAt);
            const remoteMs = parseTimestampMs(veh.updatedAt);
            if (pending.vehicles.includes(veh.id) && localMs > remoteMs) {
              return;
            }

            const localEqMap = new Map((existing.equipments || []).map(e => [e.id, e]));
            const mergedEquipments: VehicleEquipment[] = (veh.equipments || [])
              .filter(e => !deletedEqIds.has(e.id))
              .map(re => {
                const le = localEqMap.get(re.id);
                const fileUrl = re.fileUrl || le?.fileUrl;
                const dataUrl = re.dataUrl || le?.dataUrl || le?.fileUrl;
                if ((re as any).hasFile && !fileUrl && !dataUrl) needsFullBlobFetch = true;
                return { ...re, fileUrl, dataUrl };
              });

            const localAttMap = new Map((existing.attachments || []).map(a => [a.id, a]));
            const mergedAttachments: VehicleAttachment[] = (veh.attachments || [])
              .filter(a => !deletedAttIds.has(a.id))
              .map(ra => {
                const la = localAttMap.get(ra.id);
                const dataUrl = (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || '');
                if ((ra as any).hasFile && !dataUrl) needsFullBlobFetch = true;
                return { ...ra, dataUrl };
              });

            const mergedDocs: any = { ...(veh.documents || {}) };
            const excluded = veh.excludedDocuments || [];
            Object.keys(mergedDocs).forEach(dk => {
              if (excluded.includes(dk)) {
                mergedDocs[dk] = null;
                return;
              }
              const rd = mergedDocs[dk];
              const ld = (existing.documents as any)?.[dk];
              if (rd && !rd.fileUrl && ld?.fileUrl) {
                mergedDocs[dk] = { ...rd, fileUrl: ld.fileUrl };
              } else if (rd && rd.hasFile && !rd.fileUrl) {
                needsFullBlobFetch = true;
              }
            });

            const next = vehiclesRef.current.map(localV =>
              localV.id === veh.id
                ? {
                    ...localV,
                    ...veh,
                    documents: mergedDocs,
                    equipments: mergedEquipments,
                    attachments: mergedAttachments,
                  }
                : localV
            );
            vehiclesRef.current = next;
            persistVehicles(next);
            setVehicles(next);
          } else {
            needsFullBlobFetch = true;
            const next = [
              {
                ...veh,
                equipments: (veh.equipments || []).filter(e => !deletedEqIds.has(e.id)),
                attachments: (veh.attachments || []).filter(a => !deletedAttIds.has(a.id)),
              },
              ...vehiclesRef.current,
            ];
            vehiclesRef.current = next;
            persistVehicles(next);
            setVehicles(next);
          }

          if (needsFullBlobFetch) {
            SupabaseService.fetchVehicleById(veh.id).then(fullVeh => {
              if (!fullVeh || !isMounted) return;
              if (getDeletedVehicleIds().has(fullVeh.id)) return;
              const currentPending = loadPendingSync();
              const existingNow = vehiclesRef.current.find(v => v.id === fullVeh.id);
              if (existingNow && currentPending.vehicles.includes(fullVeh.id) &&
                  parseTimestampMs(existingNow.updatedAt) > parseTimestampMs(fullVeh.updatedAt)) {
                return;
              }
              const delEq = getDeletedEquipmentIds();
              const delAtt = getDeletedAttachmentIds();
              const normalized = normalizeVehicle(fullVeh);
              const cleaned: Vehicle = {
                ...normalized,
                equipments: (normalized.equipments || []).filter(e => !delEq.has(e.id)),
                attachments: (normalized.attachments || []).filter(a => !delAtt.has(a.id)),
              };
              const next = vehiclesRef.current.map(v => v.id === fullVeh.id ? cleaned : v);
              vehiclesRef.current = next;
              persistVehicles(next);
              setVehicles(next);
            }).catch(() => {});
          }
        } else if (event === 'DELETE' && payload.old?.id) {
          addDeletedVehicleId(payload.old.id);
          removeCloudKnownId('vehicles', payload.old.id);
          const next = vehiclesRef.current.filter(v => v.id !== payload.old.id);
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
      },
      onVehicleDocumentChange: (event, payload) => {
        if (!isMounted) return;
        const row = event === 'DELETE' ? payload.old : payload.new;
        if (!row?.vehicle_id || !row?.doc_type) return;

        if (event === 'DELETE') {
          const next = vehiclesRef.current.map(v => {
            if (v.id !== row.vehicle_id) return v;
            return {
              ...v,
              documents: { ...v.documents, [row.doc_type]: null },
            };
          });
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        } else {
          const next = vehiclesRef.current.map(v => {
            if (v.id !== row.vehicle_id) return v;
            return {
              ...v,
              documents: {
                ...v.documents,
                [row.doc_type]: {
                  type: row.doc_type,
                  number: row.number || undefined,
                  issueDate: row.issue_date || undefined,
                  expiryDate: row.expiry_date || '',
                  status: row.status || 'valid',
                  fileUrl: row.file_url || undefined,
                  fileName: row.file_name || undefined,
                  fileType: row.file_type || undefined,
                  fileSize: row.file_size || undefined,
                  notes: row.notes || undefined,
                  uploadedAt: row.uploaded_at ? formatIsoToBrDate(row.uploaded_at) : undefined,
                },
              },
              excludedDocuments: (v.excludedDocuments || []).filter(d => d !== row.doc_type),
            };
          });
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
      },
      onVehicleAttachmentChange: (event, payload) => {
        if (!isMounted) return;
        const row = event === 'DELETE' ? payload.old : payload.new;
        if (!row?.id || !row?.vehicle_id) return;

        if (event === 'DELETE') {
          addDeletedAttachmentId(row.id);
          const next = vehiclesRef.current.map(v => v.id === row.vehicle_id
            ? { ...v, attachments: (v.attachments || []).filter(a => a.id !== row.id) }
            : v);
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        } else if (!getDeletedAttachmentIds().has(row.id)) {
          const att: VehicleAttachment = {
            id: row.id,
            name: row.name,
            dataUrl: row.data_url || '',
            fileType: row.file_type || 'application/pdf',
            fileSize: row.file_size || 0,
            category: row.category || 'Outro',
            number: row.number || undefined,
            issueDate: row.issue_date || undefined,
            expiryDate: row.expiry_date || undefined,
            notes: row.notes || undefined,
            uploadedBy: row.uploaded_by || 'Sistema',
            uploadedAt: row.uploaded_at ? formatIsoToBrDate(row.uploaded_at) : '',
          };
          const next = vehiclesRef.current.map(v => {
            if (v.id !== row.vehicle_id) return v;
            const existing = v.attachments || [];
            const exists = existing.some(a => a.id === att.id);
            return {
              ...v,
              attachments: exists
                ? existing.map(a => a.id === att.id ? { ...a, ...att, dataUrl: att.dataUrl || a.dataUrl } : a)
                : [att, ...existing],
            };
          });
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
      },
      onVehicleEquipmentChange: (event, payload) => {
        if (!isMounted) return;
        const row = event === 'DELETE' ? payload.old : payload.new;
        if (!row?.id || !row?.vehicle_id) return;

        if (event === 'DELETE') {
          addDeletedEquipmentId(row.id);
          const next = vehiclesRef.current.map(v => v.id === row.vehicle_id
            ? { ...v, equipments: (v.equipments || []).filter(e => e.id !== row.id) }
            : v);
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        } else if (!getDeletedEquipmentIds().has(row.id)) {
          const eq: VehicleEquipment = {
            id: row.id,
            description: row.description,
            company: row.company || undefined,
            tag: row.tag || undefined,
            certificateNumber: row.certificate_number || undefined,
            calibrationDate: row.calibration_date || undefined,
            nextCalibrationDate: row.next_calibration_date,
            status: row.status || 'valid',
            notes: row.notes || undefined,
            fileUrl: row.file_url || undefined,
            dataUrl: row.file_url || undefined,
            fileName: row.file_name || undefined,
            fileType: row.file_type || undefined,
            fileSize: row.file_size || undefined,
            uploadedBy: row.uploaded_by || 'Sistema',
            uploadedAt: row.uploaded_at ? formatIsoToBrDate(row.uploaded_at) : undefined,
          };
          const next = vehiclesRef.current.map(v => {
            if (v.id !== row.vehicle_id) return v;
            const existing = v.equipments || [];
            const exists = existing.some(e => e.id === eq.id);
            return {
              ...v,
              equipments: exists
                ? existing.map(e => e.id === eq.id ? { ...e, ...eq, fileUrl: eq.fileUrl || e.fileUrl, dataUrl: eq.dataUrl || e.dataUrl } : e)
                : [eq, ...existing],
            };
          });
          vehiclesRef.current = next;
          persistVehicles(next);
          setVehicles(next);
        }
      },
      onServiceOrderChange: (event, payload) => {
        if (!isMounted) return;
        const deletedSoIds = getDeletedServiceOrderIds();
        if ((event === 'INSERT' || event === 'UPDATE') && payload.new) {
          const so = toFrontendServiceOrder(payload.new);
          if (deletedSoIds.has(so.id)) {
            SupabaseService.deleteServiceOrder(so.id).catch(() => {});
            return;
          }
          addCloudKnownId('serviceOrders', so.id);
          const pending = loadPendingSync();
          const existing = serviceOrdersRef.current.find(o => o.id === so.id);
          let needsBlobHydration = (so.attachments || []).some((a: any) => a?.hasFile && !a.dataUrl);

          if (existing) {
            if (pending.serviceOrders.includes(so.id) && parseTimestampMs(existing.updatedAt) > parseTimestampMs(so.updatedAt)) {
              return;
            }
            const localAttMap = new Map((existing.attachments || []).map(a => [a.id, a]));
            const mergedAtts = (so.attachments || []).map(ra => {
              const la = localAttMap.get(ra.id);
              const dataUrl = (ra.dataUrl && ra.dataUrl.length > 0) ? ra.dataUrl : (la?.dataUrl || '');
              if ((ra as any).hasFile && !dataUrl) needsBlobHydration = true;
              return { ...ra, dataUrl };
            });
            const next = serviceOrdersRef.current.map(o => o.id === so.id ? {
              ...o,
              ...so,
              attachments: mergedAtts.length > 0 ? mergedAtts : o.attachments,
              images: (so.images && so.images.length > 0) ? so.images : o.images,
            } : o);
            serviceOrdersRef.current = next;
            persistServiceOrders(next);
            setServiceOrders(next);
          } else {
            const next = [so, ...serviceOrdersRef.current];
            serviceOrdersRef.current = next;
            persistServiceOrders(next);
            setServiceOrders(next);
          }

          if (needsBlobHydration) {
            SupabaseService.fetchServiceOrderById(so.id).then(fullSo => {
              if (!fullSo || !isMounted) return;
              const next = serviceOrdersRef.current.map(o => o.id === fullSo.id ? fullSo : o);
              serviceOrdersRef.current = next;
              persistServiceOrders(next);
              setServiceOrders(next);
            }).catch(() => {});
          }
        } else if (event === 'DELETE' && payload.old?.id) {
          addDeletedServiceOrderId(payload.old.id);
          removeCloudKnownId('serviceOrders', payload.old.id);
          const next = serviceOrdersRef.current.filter(o => o.id !== payload.old.id);
          serviceOrdersRef.current = next;
          persistServiceOrders(next);
          setServiceOrders(next);
        }
      },
      onServiceOrderAttachmentChange: (event, payload) => {
        if (!isMounted) return;
        const row = event === 'DELETE' ? payload.old : payload.new;
        if (!row?.id || !row?.service_order_id) return;
        if (event === 'DELETE') {
          const next = serviceOrdersRef.current.map(o =>
            o.id === row.service_order_id
              ? { ...o, attachments: (o.attachments || []).filter(a => a.id !== row.id) }
              : o
          );
          serviceOrdersRef.current = next;
          persistServiceOrders(next);
          setServiceOrders(next);
        } else {
          const att: OSAttachment = {
            id: row.id,
            name: row.name,
            dataUrl: row.data_url || '',
            type: row.type || row.file_type || 'image/jpeg',
            size: row.size ?? row.file_size ?? 0,
          };
          const next = serviceOrdersRef.current.map(o => {
            if (o.id !== row.service_order_id) return o;
            const existing = o.attachments || [];
            const exists = existing.some(a => a.id === att.id);
            return {
              ...o,
              attachments: exists
                ? existing.map(a => a.id === att.id ? { ...a, ...att, dataUrl: att.dataUrl || a.dataUrl } : a)
                : [...existing, att],
            };
          });
          serviceOrdersRef.current = next;
          persistServiceOrders(next);
          setServiceOrders(next);
        }
      },
      onUserChange: (event, payload) => {
        if (!isMounted) return;
        const deletedUserIds = getDeletedUserIds();
        if ((event === 'INSERT' || event === 'UPDATE') && payload.new) {
          const u = sanitizeUserAtribuicoes(toFrontendUser(payload.new));
          if (deletedUserIds.has(u.id)) return;
          addCloudKnownId('users', u.id);
          const pending = loadPendingSync();
          const existing = usersRef.current.find(user => user.id === u.id);
          if (existing) {
            if (pending.users.includes(u.id) && parseTimestampMs(existing.updatedAt) > parseTimestampMs(u.updatedAt)) {
              return;
            }
            const next = usersRef.current.map(user => user.id === u.id ? u : user);
            usersRef.current = next;
            setUsers(next);
          } else {
            const next = [u, ...usersRef.current];
            usersRef.current = next;
            setUsers(next);
          }
        } else if (event === 'DELETE' && payload.old?.id) {
          addDeletedUserId(payload.old.id);
          removeCloudKnownId('users', payload.old.id);
          const next = usersRef.current.filter(user => user.id !== payload.old.id);
          usersRef.current = next;
          setUsers(next);
        }
      },
      onNotificationChange: (event, payload) => {
        if (!isMounted) return;
        if ((event === 'INSERT' || event === 'UPDATE') && payload.new) {
          const n = toFrontendNotification(payload.new);
          if (getDeletedNotificationIds().has(n.id)) return;
          addCloudKnownId('notifications', n.id);
          const existing = notificationsRef.current.find(x => x.id === n.id);
          const next = existing
            ? notificationsRef.current.map(x => x.id === n.id ? { ...n, read: Boolean(x.read || n.read) } : x)
            : [n, ...notificationsRef.current];
          notificationsRef.current = next;
          setNotifications(next);
        } else if (event === 'DELETE' && payload.old?.id) {
          addDeletedNotificationId(payload.old.id);
          removeCloudKnownId('notifications', payload.old.id);
          const next = notificationsRef.current.filter(n => n.id !== payload.old.id);
          notificationsRef.current = next;
          setNotifications(next);
        }
      },
      onSettingsChange: (event, payload) => {
        if (!isMounted) return;
        if ((event === 'INSERT' || event === 'UPDATE') && payload.new) {
          const remoteSettings = toFrontendSettings(payload.new);
          const pending = loadPendingSync();
          if (pending.settings && parseTimestampMs(settingsRef.current.updatedAt) > parseTimestampMs(remoteSettings.updatedAt)) {
            return;
          }
          const next = { ...settingsRef.current, ...remoteSettings };
          settingsRef.current = next;
          setSettings(next);
        }
      },
      onAuditDelete: (tombstone) => {
        if (!isMounted) return;
        applyTombstoneLocally(tombstone);
      },
    });

    // 3. Verificação inteligente periódica a cada 10 segundos (digest ~1KB -> delta sync apenas do que mudou)
    const interval = setInterval(() => {
      if (isMounted) checkDigestAndSyncIfNeeded();
    }, 10000);

    // 4. Verificação imediata ao retornar à aba/janela ou reconectar internet (deduplicada por cooldown)
    const handleFocus = () => {
      if (isMounted) checkDigestAndSyncIfNeeded();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && isMounted) {
        checkDigestAndSyncIfNeeded();
      }
    };
    const handleOnline = () => {
      if (isMounted) checkDigestAndSyncIfNeeded();
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isMounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(interval);
      unsubscribe();
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const syncSupabaseNow = async (): Promise<{ success: boolean; message: string }> => {
    return executeAutoSync(false);
  };

  const login = (identifier: string, password?: string, skipPasswordCheck = false): { success: boolean; error?: string } => {
    const cleanId = (identifier || '').trim().toLowerCase();
    if (!cleanId) {
      return { success: false, error: 'Por favor, informe seu e-mail ou nome de usuário.' };
    }

    const cleanPass = (password || '').trim();
    if (!skipPasswordCheck && !cleanPass) {
      return { success: false, error: 'Por favor, digite sua senha de acesso.' };
    }

    const availableUsers = usersRef.current.length > 0 ? usersRef.current : users;
    const user = availableUsers.find(u => 
      u.email.toLowerCase().trim() === cleanId || 
      u.name.toLowerCase().trim() === cleanId
    );

    if (!user) {
      return { success: false, error: 'Usuário não encontrado. Verifique o e-mail ou nome digitado.' };
    }

    let resolvedUser = user;
    if (!skipPasswordCheck) {
      // Se o usuário possui senha gravada
      if (user.password && user.password.trim() !== '') {
        if (user.password.trim() !== cleanPass) {
          return { success: false, error: 'Senha incorreta. Tente novamente ou use "Esqueceu a senha?".' };
        }
      } else {
        // Se ainda não tiver senha cadastrada no banco, aceita a senha digitada (mínimo 4 caracteres)
        if (cleanPass.length < 4) {
          return { success: false, error: 'A senha de acesso deve ter pelo menos 4 caracteres.' };
        }
        updateUser(user.id, { password: cleanPass });
        resolvedUser = { ...user, password: cleanPass };
      }
    }

    setCurrentUser(resolvedUser);
    setIsAuthenticated(true);
    try {
      sessionStorage.setItem('gestao_frotas_session_auth', 'true');
      sessionStorage.setItem('gestao_frotas_current_user_id', resolvedUser.id);
      localStorage.setItem('gestao_frotas_current_user_id', resolvedUser.id);
    } catch {}
    return { success: true };
  };

  const registerFirstAdmin = (data: { name: string; email: string; phone?: string; password: string }): { success: boolean; error?: string } => {
    const name = data.name.trim();
    const email = data.email.trim().toLowerCase();
    const password = data.password.trim();
    const phone = (data.phone || '').trim();

    if (!name || !email) {
      return { success: false, error: 'Informe nome completo e e-mail do administrador.' };
    }
    if (password.length < 4) {
      return { success: false, error: 'A senha deve ter pelo menos 4 caracteres.' };
    }

    const nowIso = new Date().toISOString();
    const newAdmin: User = sanitizeUserAtribuicoes({
      id: `user-${Date.now()}`,
      name,
      email,
      phone,
      password,
      role: 'Administrador',
      atribuicoes: ['Gestão Geral'],
      createdAt: new Date().toLocaleDateString('pt-BR'),
      updatedAt: nowIso,
      avatarColor: '#f97316',
    });

    const nextUsers = [newAdmin, ...usersRef.current];
    usersRef.current = nextUsers;
    setUsers(nextUsers);
    setCurrentUser(newAdmin);
    setIsAuthenticated(true);
    sessionStorage.setItem('gestao_frotas_session_auth', 'true');
    sessionStorage.setItem('gestao_frotas_current_user_id', newAdmin.id);
    localStorage.setItem('gestao_frotas_current_user_id', newAdmin.id);

    markPendingUpsert('users', newAdmin.id);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.upsertUser(newAdmin)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('users', newAdmin.id);
            addCloudKnownId('users', newAdmin.id);
          }
        })
        .catch(err => {
          console.debug('Aviso ao salvar administrador inicial no Supabase:', err?.message);
        });
    }

    return { success: true };
  };

  const logout = () => {
    setIsAuthenticated(false);
    setCurrentUser(null);
    sessionStorage.removeItem('gestao_frotas_session_auth');
    sessionStorage.removeItem('gestao_frotas_current_user_id');
    localStorage.removeItem('gestao_frotas_auth');
    localStorage.removeItem('gestao_frotas_current_user_id');
    hasTriggeredAlertForSessionRef.current = null;
    setIsCriticalPopupOpen(false);
  };

  const switchUser = (userId: string) => {
    const found = usersRef.current.find(u => u.id === userId);
    if (found) {
      setCurrentUser(found);
    }
  };

  const addUser = (userData: Omit<User, 'id' | 'createdAt'>): User => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode cadastrar novos usuários.');
      return {} as User;
    }
    const nowIso = new Date().toISOString();
    const sanitized = sanitizeUserAtribuicoes({
      ...userData,
      id: `user-${Date.now()}`,
      createdAt: new Date().toLocaleDateString('pt-BR'),
      updatedAt: nowIso,
      avatarColor: userData.role === 'Administrador' ? '#f97316' : 
                   userData.role === 'Gerente' ? '#10b981' :
                   userData.role === 'Encarregado' ? '#3b82f6' :
                   userData.role === 'Borracheiro' ? '#f59e0b' :
                   userData.role === 'Téc. Eletrica' ? '#eab308' :
                   userData.role === 'Téc. Driox' ? '#8b5cf6' :
                   userData.role === 'Mecânico' ? '#6366f1' :
                   userData.role === 'Monitor' ? '#06b6d4' : '#64748b'
    });
    const nextUsers = [sanitized, ...usersRef.current];
    usersRef.current = nextUsers;
    setUsers(nextUsers);
    markPendingUpsert('users', sanitized.id);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.upsertUser(sanitized)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('users', sanitized.id);
            addCloudKnownId('users', sanitized.id);
          }
        })
        .catch(err => {
          console.debug('Supabase add user notice:', err?.message);
        });
    }
    return sanitized;
  };

  const updateUser = (id: string, updates: Partial<User>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      if (currentUser.id !== id) {
        console.warn('Operação negada: Apenas o Administrador pode alterar dados de outros usuários.');
        return;
      }
      updates = {
        phone: updates.phone,
        password: updates.password,
      };
    }

    const nowIso = new Date().toISOString();
    const updatedUsers = usersRef.current.map(u =>
      u.id === id ? sanitizeUserAtribuicoes({ ...u, ...updates, updatedAt: nowIso }) : u
    );
    const target = updatedUsers.find(u => u.id === id);
    usersRef.current = updatedUsers;
    setUsers(updatedUsers);

    if (currentUser && currentUser.id === id) {
      setCurrentUser(prev => prev ? sanitizeUserAtribuicoes({ ...prev, ...updates, updatedAt: nowIso }) : null);
    }

    markPendingUpsert('users', id);
    if (target && !SupabaseService.isRestricted()) {
      SupabaseService.upsertUser(target)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('users', id);
            addCloudKnownId('users', id);
          }
        })
        .catch(err => {
          console.debug('Supabase update user notice:', err?.message);
        });
    }
  };

  const deleteUser = (id: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode excluir usuários.');
      return;
    }
    addDeletedUserId(id);
    removeCloudKnownId('users', id);
    addPendingDelete({ type: 'user', id });

    const nextUsers = usersRef.current.filter(u => u.id !== id);
    usersRef.current = nextUsers;
    setUsers(nextUsers);

    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteUser(id)
        .then(ok => {
          if (ok) clearPendingDelete({ type: 'user', id });
        })
        .catch(err => {
          console.debug('Supabase delete user notice:', err?.message);
        });
    }
  };

  const addVehicle = (vehicleData: Omit<Vehicle, 'id' | 'createdAt'>): Vehicle => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode cadastrar veículos.');
      return {} as Vehicle;
    }
    const nowIso = new Date().toISOString();
    const newVehicle: Vehicle = {
      ...vehicleData,
      id: `veh-${Date.now()}`,
      createdAt: nowIso.split('T')[0],
      updatedAt: nowIso,
      equipments: vehicleData.equipments || [],
      attachments: vehicleData.attachments || [],
      documents: vehicleData.documents || ({} as any),
    };
    const nextVehicles = [newVehicle, ...vehiclesRef.current];
    vehiclesRef.current = nextVehicles;
    persistVehicles(nextVehicles);
    setVehicles(nextVehicles);

    markPendingUpsert('vehicles', newVehicle.id);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.upsertVehicle(newVehicle)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', newVehicle.id);
            addCloudKnownId('vehicles', newVehicle.id);
          }
        })
        .catch(err => {
          console.debug('Supabase add vehicle background notice:', err?.message);
        });
    }
    return newVehicle;
  };

  const updateVehicle = (id: string, updates: Partial<Vehicle>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode alterar veículos.');
      return;
    }
    const nowIso = new Date().toISOString();
    const hasSubtableUpdate = Boolean(updates.documents || updates.attachments || updates.equipments);
    const updatedVehicles = vehiclesRef.current.map(v =>
      v.id === id ? { ...v, ...updates, updatedAt: nowIso } : v
    );
    const target = updatedVehicles.find(v => v.id === id);
    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', id);
    if (target && !SupabaseService.isRestricted()) {
      SupabaseService.upsertVehicle(target, { syncSubtables: hasSubtableUpdate })
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', id);
            addCloudKnownId('vehicles', id);
          }
        })
        .catch(err => {
          console.debug('Supabase update vehicle background notice:', err?.message);
        });
    }
  };

  const deleteVehicle = (id: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode excluir veículos.');
      return;
    }
    addDeletedVehicleId(id);
    removeCloudKnownId('vehicles', id);
    addPendingDelete({ type: 'vehicle', id });

    const updatedVehicles = vehiclesRef.current.filter(v => v.id !== id);
    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteVehicle(id)
        .then(ok => {
          if (ok) clearPendingDelete({ type: 'vehicle', id });
        })
        .catch(err => {
          console.debug('Supabase delete vehicle background notice:', err?.message);
        });
    }
  };

  const updateVehicleDocument = (vehicleId: string, docType: DocumentType, expiryDate: string, number?: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode atualizar datas de documentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    let savedDoc: any = null;
    let targetVehicle: Vehicle | undefined;

    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const diffDays = getDaysDifference(expiryDate);
      let status: 'valid' | 'expiring' | 'expired' = 'valid';
      if (diffDays < 0) {
        status = 'expired';
      } else if (diffDays <= settingsRef.current.daysThreshold) {
        status = 'expiring';
      }

      const existingDoc = v.documents[docType];
      const nextDoc = {
        ...(existingDoc || {}),
        type: docType,
        expiryDate,
        number: number !== undefined ? number : existingDoc?.number,
        status,
      };
      savedDoc = nextDoc;

      const updatedDocs = {
        ...v.documents,
        [docType]: nextDoc,
      };
      const updatedExcluded = (v.excludedDocuments || []).filter(d => d !== docType);
      const nextVeh = { ...v, documents: updatedDocs, excludedDocuments: updatedExcluded, updatedAt: nowIso };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (savedDoc && targetVehicle && !SupabaseService.isRestricted()) {
      SupabaseService.saveVehicleDocument(vehicleId, docType, savedDoc, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao sincronizar documento com Supabase:', err?.message);
        });
    }
  };

  const updateVehicleDocumentWithFile = (
    vehicleId: string, 
    docType: DocumentType, 
    data: { 
      expiryDate: string; 
      number?: string; 
      fileUrl?: string; 
      fileName?: string; 
      fileType?: string; 
      fileSize?: number; 
      notes?: string; 
    }
  ) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode cadastrar arquivos de documentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    let createdAttachment: VehicleAttachment | null = null;
    let savedDoc: any = null;
    let targetVehicle: Vehicle | undefined;

    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const existingDoc = v.documents[docType];
      const effectiveExpiry = data.expiryDate || existingDoc?.expiryDate || '';
      const diffDays = getDaysDifference(effectiveExpiry);

      let status: 'valid' | 'expiring' | 'expired' = 'valid';
      if (diffDays < 0) {
        status = 'expired';
      } else if (diffDays <= settingsRef.current.daysThreshold) {
        status = 'expiring';
      }

      const newDoc = {
        type: docType,
        expiryDate: effectiveExpiry,
        number: data.number || existingDoc?.number,
        notes: data.notes || existingDoc?.notes,
        fileUrl: data.fileUrl || existingDoc?.fileUrl,
        fileName: data.fileName || existingDoc?.fileName,
        fileType: data.fileType || existingDoc?.fileType,
        fileSize: data.fileSize || existingDoc?.fileSize,
        uploadedAt: data.fileUrl ? new Date().toLocaleDateString('pt-BR') : existingDoc?.uploadedAt,
        status,
      };
      savedDoc = newDoc;

      const updatedDocs = {
        ...v.documents,
        [docType]: newDoc,
      };

      let updatedAttachments = v.attachments ? [...v.attachments] : [];
      if (data.fileUrl && data.fileName) {
        createdAttachment = {
          id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: data.fileName,
          dataUrl: data.fileUrl,
          fileType: data.fileType || 'application/pdf',
          fileSize: data.fileSize || 0,
          category: docType,
          number: data.number,
          expiryDate: data.expiryDate,
          notes: data.notes,
          uploadedAt: new Date().toLocaleDateString('pt-BR'),
          uploadedBy: currentUser ? `${currentUser.name} (${currentUser.role})` : 'Administrador',
        };
        updatedAttachments = [createdAttachment, ...updatedAttachments];
      }

      const updatedExcluded = (v.excludedDocuments || []).filter(d => d !== docType);
      const nextVeh = {
        ...v,
        documents: updatedDocs,
        attachments: updatedAttachments,
        excludedDocuments: updatedExcluded,
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (targetVehicle && !SupabaseService.isRestricted()) {
      Promise.all([
        createdAttachment
          ? SupabaseService.saveVehicleAttachment(vehicleId, createdAttachment, targetVehicle)
          : Promise.resolve(true),
        savedDoc
          ? SupabaseService.saveVehicleDocument(vehicleId, docType, savedDoc, targetVehicle)
          : Promise.resolve(true),
      ])
        .then(([attOk, docOk]) => {
          if (attOk && docOk) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao sincronizar documento/anexo com Supabase:', err?.message);
        });
    }
  };

  const addVehicleAttachment = (vehicleId: string, attachment: Omit<VehicleAttachment, 'id' | 'uploadedAt'>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode anexar arquivos.');
      return;
    }
    const nowIso = new Date().toISOString();
    const newAtt: VehicleAttachment = {
      ...attachment,
      id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      uploadedAt: new Date().toLocaleDateString('pt-BR'),
      uploadedBy: attachment.uploadedBy || (currentUser ? `${currentUser.name} (${currentUser.role})` : 'Administrador'),
    };

    let targetVehicle: Vehicle | undefined;
    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const existing = v.attachments || [];
      const nextVeh = {
        ...v,
        attachments: [newAtt, ...existing],
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (targetVehicle && !SupabaseService.isRestricted()) {
      SupabaseService.saveVehicleAttachment(vehicleId, newAtt, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao salvar anexo no Supabase:', err?.message);
        });
    }
  };

  const removeVehicleAttachment = (vehicleId: string, attachmentId: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode remover anexos.');
      return;
    }

    const nowIso = new Date().toISOString();
    addDeletedAttachmentId(attachmentId);
    addPendingDelete({ type: 'attachment', vehicleId, attachmentId });

    let targetVehicle: Vehicle | undefined;
    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const nextVeh = {
        ...v,
        attachments: (v.attachments || []).filter(a => a.id !== attachmentId),
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteVehicleAttachment(vehicleId, attachmentId, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingDelete({ type: 'attachment', attachmentId });
            clearPendingUpsert('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao remover anexo do Supabase:', err?.message);
        });
    }
  };

  const deleteVehicleDocument = (vehicleId: string, docType: DocumentType) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode excluir documentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    const removedAttIds: string[] = [];

    addPendingDelete({ type: 'document', vehicleId, docType });

    const targetVehicleBefore = vehiclesRef.current.find(v => v.id === vehicleId);
    if (targetVehicleBefore?.attachments) {
      targetVehicleBefore.attachments
        .filter(a => a.category === docType)
        .forEach(a => {
          addDeletedAttachmentId(a.id);
          addPendingDelete({ type: 'attachment', vehicleId, attachmentId: a.id });
          removedAttIds.push(a.id);
        });
    }

    let targetVehicleAfter: Vehicle | undefined;
    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const updatedDocs = {
        ...v.documents,
        [docType]: null,
      };
      const updatedAttachments = (v.attachments || []).filter(a => a.category !== docType);
      const existingExcluded = v.excludedDocuments || [];
      const updatedExcluded = Array.from(new Set([...existingExcluded, docType]));

      const nextVeh = {
        ...v,
        documents: updatedDocs,
        attachments: updatedAttachments,
        excludedDocuments: updatedExcluded,
        updatedAt: nowIso,
      };
      targetVehicleAfter = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteVehicleDocument(vehicleId, docType, targetVehicleAfter, removedAttIds)
        .then(ok => {
          if (ok) {
            clearPendingDelete({ type: 'document', vehicleId, docType });
            removedAttIds.forEach(attId => clearPendingDelete({ type: 'attachment', attachmentId: attId }));
            clearPendingUpsert('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao remover documento do Supabase:', err?.message);
        });
    }
  };

  const restoreVehicleDocument = (vehicleId: string, docType: DocumentType) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode reativar documentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    clearPendingDelete({ type: 'document', vehicleId, docType });

    let targetVehicle: Vehicle | undefined;
    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const updatedExcluded = (v.excludedDocuments || []).filter(d => d !== docType);
      const nextVeh = {
        ...v,
        excludedDocuments: updatedExcluded,
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (!SupabaseService.isRestricted()) {
      Promise.all([
        SupabaseService.clearDeleteTombstone('vehicle_document', `${vehicleId}:${docType}`),
        targetVehicle
          ? SupabaseService.upsertVehicle(targetVehicle, { syncSubtables: false })
          : Promise.resolve(false),
      ])
        .then(([, ok]) => {
          if (ok) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(() => {});
    }
  };

  const calculateEquipmentStatus = (nextCalibrationDate?: string): 'valid' | 'expiring' | 'expired' => {
    if (!nextCalibrationDate) return 'valid';
    const diffDays = getDaysDifference(nextCalibrationDate);
    if (diffDays < 0) return 'expired';
    if (diffDays <= settingsRef.current.daysThreshold) return 'expiring';
    return 'valid';
  };

  const addVehicleEquipment = (vehicleId: string, equipment: Omit<VehicleEquipment, 'id'>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode cadastrar equipamentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    let createdEquipment: VehicleEquipment | null = null;
    let targetVehicle: Vehicle | undefined;
    let bannerAlert: ActiveAlertBanner | null = null;

    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const effectiveDate = equipment.nextCalibrationDate || equipment.calibrationDate;
      const status = calculateEquipmentStatus(effectiveDate);
      const file = equipment.dataUrl || equipment.fileUrl;
      const newEq: VehicleEquipment = {
        ...equipment,
        id: `eq-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        status: equipment.status || status,
        fileUrl: file,
        dataUrl: file,
        uploadedAt: file ? (equipment.uploadedAt || new Date().toLocaleDateString('pt-BR')) : undefined,
        uploadedBy: equipment.uploadedBy || (currentUser ? `${currentUser.name} (${currentUser.role})` : 'Administrador'),
      };
      createdEquipment = newEq;

      if (status === 'expired' || status === 'expiring') {
        const diffDays = Math.abs(getDaysDifference(effectiveDate));
        bannerAlert = {
          id: `alert-eq-${Date.now()}`,
          type: 'doc_warning',
          title: status === 'expired' ? `🚨 Calibração Vencida!` : `⚠️ Calibração Vencendo em ${diffDays}d!`,
          message: `Equipamento "${equipment.description}" (${equipment.tag || 'S/TAG'}) na Frota ${v.fleetNumber} está ${status === 'expired' ? 'com calibração vencida' : `vencendo em ${diffDays} dia(s)`}. Alerta registrado no sistema.`,
          code: equipment.tag || 'EQUIPAMENTO',
          vehicleFleet: v.fleetNumber,
        };
      }

      const existing = v.equipments || [];
      const nextVeh = {
        ...v,
        equipments: [newEq, ...existing],
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);
    if (bannerAlert) {
      setActiveBanner(bannerAlert);
    }

    markPendingUpsert('vehicles', vehicleId);
    if (createdEquipment && targetVehicle && !SupabaseService.isRestricted()) {
      SupabaseService.saveVehicleEquipment(vehicleId, createdEquipment, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao salvar equipamento no Supabase:', err?.message);
        });
    }
  };

  const updateVehicleEquipment = (vehicleId: string, equipmentId: string, updates: Partial<VehicleEquipment>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode alterar equipamentos.');
      return;
    }
    const nowIso = new Date().toISOString();
    let updatedEquipment: VehicleEquipment | null = null;
    let targetVehicle: Vehicle | undefined;

    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const existing = v.equipments || [];
      const updatedEquipments = existing.map(eq => {
        if (eq.id !== equipmentId) return eq;
        const merged = { ...eq, ...updates };
        const file = updates.dataUrl || updates.fileUrl || eq.dataUrl || eq.fileUrl;
        if (file) {
          merged.fileUrl = file;
          merged.dataUrl = file;
        }
        const effectiveDate = updates.nextCalibrationDate || merged.nextCalibrationDate || updates.calibrationDate || merged.calibrationDate;
        if (effectiveDate) {
          merged.status = calculateEquipmentStatus(effectiveDate);
        }
        updatedEquipment = merged;
        return merged;
      });
      const nextVeh = {
        ...v,
        equipments: updatedEquipments,
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (updatedEquipment && targetVehicle && !SupabaseService.isRestricted()) {
      SupabaseService.saveVehicleEquipment(vehicleId, updatedEquipment, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('vehicles', vehicleId);
            addCloudKnownId('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao atualizar equipamento no Supabase:', err?.message);
        });
    }
  };

  const deleteVehicleEquipment = (vehicleId: string, equipmentId: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode excluir equipamentos.');
      return;
    }

    const nowIso = new Date().toISOString();
    addDeletedEquipmentId(equipmentId);
    addPendingDelete({ type: 'equipment', vehicleId, equipmentId });

    try {
      const eqBackupStr = localStorage.getItem('gestao_frotas_equipments_backup');
      if (eqBackupStr) {
        const eqBackup = JSON.parse(eqBackupStr);
        if (eqBackup[vehicleId]) {
          eqBackup[vehicleId] = (eqBackup[vehicleId] || []).filter((e: any) => e.id !== equipmentId);
          localStorage.setItem('gestao_frotas_equipments_backup', JSON.stringify(eqBackup));
        }
      }
    } catch {}

    let targetVehicle: Vehicle | undefined;
    const updatedVehicles = vehiclesRef.current.map(v => {
      if (v.id !== vehicleId) return v;
      const nextVeh = {
        ...v,
        equipments: (v.equipments || []).filter(e => e.id !== equipmentId),
        updatedAt: nowIso,
      };
      targetVehicle = nextVeh;
      return nextVeh;
    });

    vehiclesRef.current = updatedVehicles;
    persistVehicles(updatedVehicles);
    setVehicles(updatedVehicles);

    markPendingUpsert('vehicles', vehicleId);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteVehicleEquipment(vehicleId, equipmentId, targetVehicle)
        .then(ok => {
          if (ok) {
            clearPendingDelete({ type: 'equipment', equipmentId });
            clearPendingUpsert('vehicles', vehicleId);
          }
        })
        .catch(err => {
          console.debug('Aviso ao remover equipamento do Supabase:', err?.message);
        });
    }
  };

  const CAN_CLOSE_OS_ROLES: UserRole[] = [
    'Administrador'
  ];

  const canUserCloseOS = (user?: User | null): boolean => {
    if (!user) return false;
    return user.role === 'Administrador';
  };

  const canCloseOS = canUserCloseOS(currentUser);

  // Auto assignment helper: finds users registered for this specific category (via atribuições)
  const getRecommendedAssigneesForCategory = (category: OSCategory): User[] => {
    // 1. Direct match: users registered specifically with this category in their atribuições
    const registered = users.filter(u => {
      if (!u.atribuicoes) return false;
      if (u.atribuicoes.includes(category as UserAtribuicao)) return true;
      if ((category === 'Seva/Sacar' || (category as string) === 'Seva/Sascar') &&
          (u.atribuicoes.includes('Seva/Sacar') || (u.atribuicoes as string[]).includes('Seva/Sascar'))) {
        return true;
      }
      return false;
    });
    if (registered.length > 0) {
      return registered;
    }
    // 2. Fallback: if no user has been registered yet with this category, suggest technical staff
    return users.filter(u => 
      u.role === 'Mecânico' || 
      u.role === 'Borracheiro' || 
      u.role === 'Téc. Eletrica' || 
      u.role === 'Téc. Driox' || 
      u.role === 'Monitor' || 
      u.role === 'Encarregado' || 
      u.role === 'Administrador'
    );
  };

  // Auto-direction helper: automatically routes OS to the registered responsible technical function and to leadership
  const getAutoDirectedUsersForCategory = (category: OSCategory): AutoDirectedResult => {
    return getAutoDirectedUsers(category, users);
  };

  // Open a new service order with automatic alert dispatch
  const openServiceOrder = (data: {
    vehicleId: string;
    title: string;
    description: string;
    category: OSCategory;
    priority: OSPriority;
    assignedToUserId?: string;
    images?: string[];
    attachments?: OSAttachment[];
  }): ServiceOrder => {
    if (currentUser && currentUser.role !== 'Administrador') {
      throw new Error('Apenas o Administrador tem permissão para abrir novas Ordens de Serviço.');
    }
    const vehicle = vehiclesRef.current.find(v => v.id === data.vehicleId);
    if (!vehicle) throw new Error('Veículo não encontrado');

    const existingNumbers = serviceOrdersRef.current
      .map(os => {
        const match = os.code.match(/\d+/);
        return match ? parseInt(match[0], 10) : 0;
      })
      .filter(n => !isNaN(n));
    const maxNum = existingNumbers.length > 0 ? Math.max(...existingNumbers) : 0;
    const nextNumber = Math.max(maxNum + 1, 1);
    const formattedCode = `OS-${String(nextNumber).padStart(5, '0')}`;

    // Compute automatic routing based on category
    const autoRouting = getAutoDirectedUsers(data.category, usersRef.current);

    let assignedUser: User | undefined;
    if (data.assignedToUserId) {
      assignedUser = usersRef.current.find(u => u.id === data.assignedToUserId);
    }

    if (!assignedUser) {
      assignedUser = autoRouting.primaryAssignee;
    }

    const directedUserIds = Array.from(new Set(autoRouting.allDirectedUsers.map(u => u.id)));
    const directedRoles = Array.from(new Set(autoRouting.allDirectedUsers.map(u => u.role)));

    const nowIso = new Date().toISOString();
    const newOS: ServiceOrder = {
      id: `os-${Date.now()}`,
      code: formattedCode,
      title: data.title,
      description: data.description,
      vehicleId: vehicle.id,
      fleetNumber: vehicle.fleetNumber,
      plate: vehicle.plate,
      uf: vehicle.uf,
      category: data.category,
      priority: data.priority,
      status: 'Aberta',
      openedByUserId: currentUser?.id || 'admin',
      openedByName: currentUser?.name || 'Administrador',
      openedByRole: currentUser?.role || 'Administrador',
      assignedToUserId: assignedUser?.id,
      assignedToName: assignedUser?.name,
      assignedRole: assignedUser ? `${assignedUser.role} ${assignedUser.atribuicoes?.[0] || ''}`.trim() : undefined,
      directedUsers: autoRouting.directedTargets,
      directedUserIds,
      directedRoles,
      createdAt: new Date().toLocaleDateString('pt-BR'),
      updatedAt: nowIso,
      images: data.images || [],
      attachments: data.attachments || [],
    };

    markPendingUpsert('serviceOrders', newOS.id);
    const nextOrders = [newOS, ...serviceOrdersRef.current];
    serviceOrdersRef.current = nextOrders;
    persistServiceOrders(nextOrders);
    setServiceOrders(nextOrders);

    const respNames = autoRouting.responsibleUsers.length > 0 
      ? autoRouting.responsibleUsers.map(u => `${u.name} (${u.role})`).join(', ')
      : `${autoRouting.responsibleRoleLabel}`;

    const leadRoles = Array.from(new Set(autoRouting.leadershipUsers.map(u => u.role))).join(', ');
    const directedSummary = `Direcionada automaticamente para a função responsável (${respNames}) e para as lideranças (${leadRoles || 'Gerente, Encarregado, Monitor, Administrador'}).`;

    const hasPhotos = (data.images && data.images.length > 0);
    const newNotif: SystemNotification = {
      id: `notif-${Date.now()}`,
      type: 'os_opened',
      title: `Nova OS Aberta: ${newOS.code} - ${newOS.title}`,
      message: `Frota ${newOS.fleetNumber} (${newOS.plate}/${newOS.uf}) · Categoria: ${newOS.category} · Prioridade: ${newOS.priority}.${hasPhotos ? ` (${data.images?.length} foto(s) anexada(s))` : ''} ${directedSummary}`,
      fleetNumber: newOS.fleetNumber,
      plate: `${newOS.plate}/${newOS.uf}`,
      osCode: newOS.code,
      timestamp: 'Agora mesmo',
      createdAt: nowIso,
      read: false,
    };

    markPendingUpsert('notifications', newNotif.id);
    const nextNotifs = [newNotif, ...notificationsRef.current];
    notificationsRef.current = nextNotifs;
    setNotifications(nextNotifs);

    setActiveBanner({
      id: `alert-${Date.now()}`,
      type: 'os_opened',
      title: `🚨 ALERTA: ${newOS.code} Aberta!`,
      message: `Veículo ${newOS.fleetNumber} (${newOS.plate}/${newOS.uf}) · Categoria: ${newOS.category}.${hasPhotos ? ` Com fotos anexadas.` : ''} ${directedSummary}`,
      code: newOS.code,
      vehicleFleet: newOS.fleetNumber,
      category: newOS.category,
    });

    if (!SupabaseService.isRestricted()) {
      SupabaseService.upsertServiceOrder(newOS, vehicle, {
        skipVehicleSync: loadCloudKnownIds().vehicles.includes(vehicle.id),
      })
        .then(ok => {
          if (ok) {
            clearPendingUpsert('serviceOrders', newOS.id);
            addCloudKnownId('serviceOrders', newOS.id);
          }
        })
        .catch(err => {
          console.debug('Supabase open OS notice:', err?.message);
        });
      SupabaseService.upsertNotification(newNotif)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('notifications', newNotif.id);
            addCloudKnownId('notifications', newNotif.id);
          }
        })
        .catch(err => {
          console.debug('Supabase open OS notif notice:', err?.message);
        });
    }

    return newOS;
  };

  const updateServiceOrderStatus = (
    id: string, 
    status: ServiceOrder['status'], 
    notes?: string,
    additionalImages?: string[],
    audit?: {
      executedByName?: string;
      executedByRole?: string;
      closedByName?: string;
      closedByRole?: string;
    }
  ) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      throw new Error('Apenas o Administrador tem permissão para editar ordens de serviço.');
    }

    const targetOS = serviceOrdersRef.current.find(os => os.id === id);
    if (targetOS && targetOS.status === 'Encerrada') {
      throw new Error('Esta ordem de serviço já foi encerrada e está bloqueada para qualquer atualização de informações (apenas visualização permitida).');
    }

    const nowIso = new Date().toISOString();
    const todayStr = new Date().toLocaleDateString('pt-BR');
    const isResolved = status === 'Resolvida' || status === 'Encerrada';

    const updatedList = serviceOrdersRef.current.map(os => {
      if (os.id !== id) return os;

      let executedByUserId = os.executedByUserId;
      let executedByName = audit?.executedByName || os.executedByName;
      let executedByRole = audit?.executedByRole || os.executedByRole;
      let executedAt = os.executedAt;

      if (status === 'Resolvida') {
        executedByUserId = currentUser?.id || os.assignedToUserId;
        executedByName = audit?.executedByName || currentUser?.name || os.assignedToName;
        executedByRole = audit?.executedByRole || currentUser?.role || os.assignedRole;
        executedAt = todayStr;
      } else if (status === 'Encerrada' && !executedByName) {
        executedByUserId = os.assignedToUserId || currentUser?.id;
        executedByName = audit?.executedByName || os.assignedToName || currentUser?.name;
        executedByRole = audit?.executedByRole || os.assignedRole || currentUser?.role;
        executedAt = os.executedAt || todayStr;
      }

      let closedByUserId = os.closedByUserId;
      let closedByName = audit?.closedByName || os.closedByName;
      let closedByRole = audit?.closedByRole || os.closedByRole;
      let closedAt = os.closedAt;

      if (status === 'Encerrada') {
        closedByUserId = currentUser?.id;
        closedByName = audit?.closedByName || currentUser?.name;
        closedByRole = audit?.closedByRole || currentUser?.role;
        closedAt = todayStr;
      }

      const mergedImages = additionalImages && additionalImages.length > 0
        ? [...(os.images || []), ...additionalImages]
        : os.images;

      return {
        ...os,
        status,
        resolutionNotes: notes !== undefined ? notes : os.resolutionNotes,
        resolvedAt: isResolved ? (os.resolvedAt || todayStr) : undefined,
        executedByUserId,
        executedByName,
        executedByRole,
        executedAt,
        closedByUserId,
        closedByName,
        closedByRole,
        closedAt,
        images: mergedImages,
        updatedAt: nowIso,
      };
    });

    const target = updatedList.find(o => o.id === id);
    serviceOrdersRef.current = updatedList;
    persistServiceOrders(updatedList);
    setServiceOrders(updatedList);

    markPendingUpsert('serviceOrders', id);
    if (target && !SupabaseService.isRestricted()) {
      SupabaseService.upsertServiceOrder(target)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('serviceOrders', id);
            addCloudKnownId('serviceOrders', id);
          }
        })
        .catch(err => {
          console.debug('Supabase update status notice:', err?.message);
        });
    }
  };

  const deleteServiceOrder = (id: string) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      throw new Error('Apenas o Administrador tem permissão para excluir ordens de serviço.');
    }
    addDeletedServiceOrderId(id);
    removeCloudKnownId('serviceOrders', id);
    addPendingDelete({ type: 'serviceOrder', id });

    const nextOrders = serviceOrdersRef.current.filter(os => os.id !== id);
    serviceOrdersRef.current = nextOrders;
    persistServiceOrders(nextOrders);
    setServiceOrders(nextOrders);

    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteServiceOrder(id)
        .then(ok => {
          if (ok) clearPendingDelete({ type: 'serviceOrder', id });
        })
        .catch(err => {
          console.debug('Supabase delete OS notice:', err?.message);
        });
    }
  };

  const markNotificationAsRead = (id: string) => {
    const existing = notificationsRef.current.find(n => n.id === id);
    const targetNotif: SystemNotification | null = existing ? { ...existing, read: true } : null;
    const nextNotifs = notificationsRef.current.map(n => n.id === id ? { ...n, read: true } : n);
    notificationsRef.current = nextNotifs;
    setNotifications(nextNotifs);

    if (targetNotif && !targetNotif.id.startsWith('notif-auto-') && !SupabaseService.isRestricted()) {
      markPendingUpsert('notifications', targetNotif.id);
      SupabaseService.upsertNotification(targetNotif)
        .then(ok => {
          if (ok) {
            clearPendingUpsert('notifications', targetNotif.id);
            addCloudKnownId('notifications', targetNotif.id);
          }
        })
        .catch(() => {});
    }
  };

  const markAllNotificationsAsRead = () => {
    const nextNotifs = notificationsRef.current.map(n => ({ ...n, read: true }));
    notificationsRef.current = nextNotifs;
    setNotifications(nextNotifs);

    const cloudEligible = nextNotifs.filter(n => !n.id.startsWith('notif-auto-'));
    if (cloudEligible.length > 0 && !SupabaseService.isRestricted()) {
      cloudEligible.forEach(n => markPendingUpsert('notifications', n.id));
      SupabaseService.upsertNotifications(cloudEligible)
        .then(ok => {
          if (ok) {
            cloudEligible.forEach(n => {
              clearPendingUpsert('notifications', n.id);
              addCloudKnownId('notifications', n.id);
            });
          }
        })
        .catch(() => {});
    }
  };

  const clearNotification = (id: string) => {
    addDeletedNotificationId(id);
    removeCloudKnownId('notifications', id);
    addPendingDelete({ type: 'notification', id });

    const nextNotifs = notificationsRef.current.filter(n => n.id !== id);
    notificationsRef.current = nextNotifs;
    setNotifications(nextNotifs);

    if (!SupabaseService.isRestricted()) {
      SupabaseService.deleteNotification(id)
        .then(ok => {
          if (ok) clearPendingDelete({ type: 'notification', id });
        })
        .catch(() => {});
    }
  };

  const updateSettings = (newSettings: Partial<NotificationSettings>) => {
    if (currentUser && currentUser.role !== 'Administrador') {
      console.warn('Operação negada: Apenas Administrador pode alterar configurações de notificações.');
      return;
    }
    const nowIso = new Date().toISOString();
    const updated = { ...settingsRef.current, ...newSettings, updatedAt: nowIso };
    settingsRef.current = updated;
    setSettings(updated);

    markPendingSettings(true);
    if (!SupabaseService.isRestricted()) {
      SupabaseService.upsertSettings(updated)
        .then(ok => {
          if (ok) markPendingSettings(false);
        })
        .catch(() => {});
    }
  };

  const dismissBanner = () => {
    setActiveBanner(null);
  };

  const verifyExpirationsNow = () => {
    const { 
      autoNotifs, 
      expiringCount, 
      expiredCount,
      docAlertsCount,
      equipmentAlertsCount 
    } = checkAndGenerateExpirations(vehicles, settings.daysThreshold);
    const deletedNotifs = getDeletedNotificationIds();
    let newCount = 0;

    setNotifications(prev => {
      const nonAutoNotifs = prev.filter(n => !n.id.startsWith('notif-auto-') && !deletedNotifs.has(n.id));
      const prevAutoMap = new Map(prev.filter(n => n.id.startsWith('notif-auto-')).map(n => [n.id, n]));

      const filteredAuto = autoNotifs.filter(an => !deletedNotifs.has(an.id));
      filteredAuto.forEach(an => {
        if (!prevAutoMap.has(an.id)) {
          newCount++;
        }
      });

      const mergedAuto = filteredAuto.map(an => {
        const existing = prevAutoMap.get(an.id);
        return existing ? { ...an, read: existing.read } : an;
      });

      return [...mergedAuto, ...nonAutoNotifs];
    });

    return {
      totalAlerts: expiringCount + expiredCount,
      totalExpiring: expiringCount,
      totalExpired: expiredCount,
      docAlerts: docAlertsCount,
      equipmentAlerts: equipmentAlertsCount,
      newAlertsCount: newCount,
    };
  };

  // Compute stats and alert lists dynamically
  const docTypes: DocumentType[] = ['CRLV', 'CIV', 'CIPP', 'Tacógrafo'];

  const expiredDocumentsList: Array<{
    vehicle: Vehicle;
    docType: DocumentType | string;
    expiryDate: string;
    daysDiff: number;
    isEquipment?: boolean;
    equipmentId?: string;
    equipmentTag?: string;
    equipmentDescription?: string;
    certificateNumber?: string;
    company?: string;
  }> = [];

  const expiringDocumentsList: Array<{
    vehicle: Vehicle;
    docType: DocumentType | string;
    expiryDate: string;
    daysRemaining: number;
    isEquipment?: boolean;
    equipmentId?: string;
    equipmentTag?: string;
    equipmentDescription?: string;
    certificateNumber?: string;
    company?: string;
  }> = [];

  let totalRegisteredDocs = 0;
  let totalActiveDocs = 0;
  const activeDocsByType: Record<DocumentType, number> = {
    CRLV: 0,
    CIV: 0,
    CIPP: 0,
    Tacógrafo: 0,
  };

  vehicles.forEach(vehicle => {
    // 1. Check vehicle official documents (CRLV, CIV, CIPP, Tacógrafo)
    docTypes.forEach(dtype => {
      if (vehicle.excludedDocuments?.includes(dtype)) return;
      const doc = vehicle.documents[dtype];
      if (doc && doc.expiryDate) {
        totalRegisteredDocs++;
        const diffDays = getDaysDifference(doc.expiryDate);
        if (diffDays < 0) {
          expiredDocumentsList.push({
            vehicle,
            docType: dtype,
            expiryDate: doc.expiryDate,
            daysDiff: Math.abs(diffDays),
            isEquipment: false,
          });
        } else {
          totalActiveDocs++;
          activeDocsByType[dtype]++;
          if (diffDays <= settings.daysThreshold) {
            expiringDocumentsList.push({
              vehicle,
              docType: dtype,
              expiryDate: doc.expiryDate,
              daysRemaining: diffDays,
              isEquipment: false,
            });
          }
        }
      }
    });

    // 2. Check all equipments added to fleet with dates
    (vehicle.equipments || []).forEach(eq => {
      const eqDate = eq.nextCalibrationDate || eq.calibrationDate;
      if (eqDate) {
        totalRegisteredDocs++;
        const diffDays = getDaysDifference(eqDate);
        if (diffDays < 0) {
          expiredDocumentsList.push({
            vehicle,
            docType: eq.tag || eq.description,
            expiryDate: eqDate,
            daysDiff: Math.abs(diffDays),
            isEquipment: true,
            equipmentId: eq.id,
            equipmentTag: eq.tag,
            equipmentDescription: eq.description,
            certificateNumber: eq.certificateNumber,
            company: eq.company,
          });
        } else {
          totalActiveDocs++;
          if (diffDays <= settings.daysThreshold) {
            expiringDocumentsList.push({
              vehicle,
              docType: eq.tag || eq.description,
              expiryDate: eqDate,
              daysRemaining: diffDays,
              isEquipment: true,
              equipmentId: eq.id,
              equipmentTag: eq.tag,
              equipmentDescription: eq.description,
              certificateNumber: eq.certificateNumber,
              company: eq.company,
            });
          }
        }
      }
    });

    // 3. Check attachments with explicit expiryDate (e.g. Laudos)
    (vehicle.attachments || []).forEach(att => {
      if (att.expiryDate) {
        // If attachment is a file upload of standard doc (CRLV, CIV, CIPP, Tacógrafo) with same expiry date, skip duplicate
        const stdDoc = att.category && (['CRLV', 'CIV', 'CIPP', 'Tacógrafo'] as DocumentType[]).includes(att.category as DocumentType)
          ? vehicle.documents[att.category as DocumentType]
          : null;
        if (stdDoc && stdDoc.expiryDate === att.expiryDate) {
          return;
        }

        totalRegisteredDocs++;
        const diffDays = getDaysDifference(att.expiryDate);
        if (diffDays < 0) {
          expiredDocumentsList.push({
            vehicle,
            docType: att.category || att.name || 'Laudo',
            expiryDate: att.expiryDate,
            daysDiff: Math.abs(diffDays),
            isEquipment: false,
          });
        } else {
          totalActiveDocs++;
          if (diffDays <= settings.daysThreshold) {
            expiringDocumentsList.push({
              vehicle,
              docType: att.category || att.name || 'Laudo',
              expiryDate: att.expiryDate,
              daysRemaining: diffDays,
              isEquipment: false,
            });
          }
        }
      }
    });
  });

  const caminhaoCount = vehicles.filter(v => v.type === 'Caminhão').length;
  const carretaCount = vehicles.filter(v => v.type === 'Carreta').length;
  const cavaloCount = vehicles.filter(v => v.type === 'Cavalo Mecânico').length;

  // Real dynamic counts reflecting registered vehicles in state/database
  const totalVehiclesCount = vehicles.length;
  const computedCaminhoes = caminhaoCount;
  const computedCarretas = carretaCount;
  const computedCavalos = cavaloCount;

  const openOsCount = serviceOrders.filter(os => os.status === 'Aberta' || os.status === 'Em andamento').length;
  const totalOsCount = serviceOrders.length;

  const osByCategory: Record<OSCategory, number> = {
    Mecânica: serviceOrders.filter(os => os.category === 'Mecânica').length,
    Elétrica: serviceOrders.filter(os => os.category === 'Elétrica').length,
    Borracharia: serviceOrders.filter(os => os.category === 'Borracharia').length,
    'Seva/Sacar': serviceOrders.filter(os => os.category === 'Seva/Sacar' || (os.category as string) === 'Seva/Sascar').length,
    'Seva/Sascar': serviceOrders.filter(os => os.category === 'Seva/Sacar' || (os.category as string) === 'Seva/Sascar').length,
    Motora: serviceOrders.filter(os => os.category === 'Motora').length,
    Driox: serviceOrders.filter(os => os.category === 'Driox').length,
  };

  const criticalThreshold = settings.criticalDaysThreshold || 7;

  // Documents & Equipments expiring in <= criticalThreshold days (or already expired)
  const criticalExpiringList = useMemo(() => {
    const list: Array<{
      vehicle: Vehicle;
      docType: DocumentType | string;
      expiryDate: string;
      daysRemaining: number;
      isEquipment?: boolean;
      equipmentTag?: string;
      equipmentDescription?: string;
      isExpired?: boolean;
    }> = [];

    expiredDocumentsList.forEach(item => {
      list.push({
        vehicle: item.vehicle,
        docType: item.docType,
        expiryDate: item.expiryDate,
        daysRemaining: -item.daysDiff,
        isEquipment: item.isEquipment,
        equipmentTag: item.equipmentTag,
        equipmentDescription: item.equipmentDescription,
        isExpired: true,
      });
    });

    expiringDocumentsList.forEach(item => {
      if (item.daysRemaining <= criticalThreshold) {
        list.push({
          vehicle: item.vehicle,
          docType: item.docType,
          expiryDate: item.expiryDate,
          daysRemaining: item.daysRemaining,
          isEquipment: item.isEquipment,
          equipmentTag: item.equipmentTag,
          equipmentDescription: item.equipmentDescription,
          isExpired: false,
        });
      }
    });

    return list;
  }, [expiredDocumentsList, expiringDocumentsList, criticalThreshold]);

  // When manager/user is logged in, trigger audible alert and popup if critical items exist
  useEffect(() => {
    if (!isAuthenticated || !currentUser) return;
    if (criticalExpiringList.length === 0) return;

    const sessionKey = `${currentUser.id}-${criticalExpiringList.length}-${criticalThreshold}`;
    if (hasTriggeredAlertForSessionRef.current === sessionKey) return;
    hasTriggeredAlertForSessionRef.current = sessionKey;

    // 1. Play audio chime if enabled
    let audioTimeout: ReturnType<typeof setTimeout> | undefined;
    if (settings.soundAlertEnabled) {
      audioTimeout = setTimeout(() => {
        playCriticalAlertSound();
      }, 1000);
    }

    // 2. Open popup if enabled
    let popupTimeout: ReturnType<typeof setTimeout> | undefined;
    if (settings.popupAlertEnabled) {
      popupTimeout = setTimeout(() => {
        setIsCriticalPopupOpen(true);
      }, 800);
    }

    // 3. Browser Push Notification
    if (settings.browserPushEnabled) {
      sendBrowserPushNotification(
        `🚨 Alerta Crítico: Validades a menos de ${criticalThreshold}d`,
        `Atenção ${currentUser.name}: ${criticalExpiringList.length} item(ns) estão vencidos ou vencendo nos próximos ${criticalThreshold} dias na frota.`
      );
    }

    return () => {
      if (audioTimeout) clearTimeout(audioTimeout);
      if (popupTimeout) clearTimeout(popupTimeout);
    };
  }, [isAuthenticated, currentUser, criticalExpiringList.length, criticalThreshold, settings.soundAlertEnabled, settings.popupAlertEnabled, settings.browserPushEnabled]);

  const openCriticalPopup = () => setIsCriticalPopupOpen(true);
  const closeCriticalPopup = () => setIsCriticalPopupOpen(false);

  const testCriticalAlert = () => {
    if (settings.soundAlertEnabled) {
      playCriticalAlertSound();
    } else {
      playTestChime();
    }
    setIsCriticalPopupOpen(true);
    if (settings.browserPushEnabled) {
      sendBrowserPushNotification(
        `🚨 Teste de Alerta do Gestor (< ${criticalThreshold}d)`,
        `Teste de notificação crítica no sistema de gestão de frotas.`
      );
    }
  };

  // All registered equipments across all vehicles with calculated statuses
  const allEquipmentsList = useMemo(() => {
    const list: Array<{
      id: string;
      vehicle: Vehicle;
      equipment: VehicleEquipment;
      effectiveDate: string;
      status: 'valid' | 'expiring' | 'expired';
      daysDiff: number;
    }> = [];

    vehicles.forEach(vehicle => {
      (vehicle.equipments || []).forEach(eq => {
        const effectiveDate = eq.nextCalibrationDate || eq.calibrationDate || '';
        const diffDays = effectiveDate ? getDaysDifference(effectiveDate) : 9999;
        let status: 'valid' | 'expiring' | 'expired' = 'valid';
        if (diffDays < 0) {
          status = 'expired';
        } else if (diffDays <= settings.daysThreshold) {
          status = 'expiring';
        } else {
          status = 'valid';
        }

        list.push({
          id: eq.id,
          vehicle,
          equipment: eq,
          effectiveDate,
          status,
          daysDiff: diffDays,
        });
      });
    });

    return list;
  }, [vehicles, settings.daysThreshold]);

  const totalEquipmentsCount = allEquipmentsList.length;
  const validEquipmentsCount = allEquipmentsList.filter(e => e.status === 'valid').length;
  const expiringEquipmentsCount = allEquipmentsList.filter(e => e.status === 'expiring').length;
  const expiredEquipmentsCount = allEquipmentsList.filter(e => e.status === 'expired').length;

  const stats = {
    totalVehicles: totalVehiclesCount,
    caminhaoCount: computedCaminhoes,
    carretaCount: computedCarretas,
    cavaloCount: computedCavalos,
    openOsCount,
    totalOsCount,
    osByCategory,
    expiredDocsCount: expiredDocumentsList.length,
    expiringDocsCount: expiringDocumentsList.length,
    activeDocsCount: totalActiveDocs,
    totalDocsCount: totalRegisteredDocs,
    activeDocsByType,
    totalEquipmentsCount,
    validEquipmentsCount,
    expiringEquipmentsCount,
    expiredEquipmentsCount,
  };

  return (
    <FleetContext.Provider value={{
      currentUser,
      isAuthenticated,
      login,
      registerFirstAdmin,
      logout,
      switchUser,
      users,
      setUsers,
      addUser,
      updateUser,
      deleteUser,
      vehicles,
      setVehicles,
      addVehicle,
      updateVehicle,
      deleteVehicle,
      deleteVehicleDocument,
      restoreVehicleDocument,
      updateVehicleDocument,
      updateVehicleDocumentWithFile,
      addVehicleAttachment,
      removeVehicleAttachment,
      addVehicleEquipment,
      updateVehicleEquipment,
      deleteVehicleEquipment,
      serviceOrders,
      setServiceOrders,
      openServiceOrder,
      updateServiceOrderStatus,
      deleteServiceOrder,
      notifications,
      markNotificationAsRead,
      markAllNotificationsAsRead,
      clearNotification,
      settings,
      updateSettings,
      activeBanner,
      dismissBanner,
      stats,
      allEquipmentsList,
      expiredDocumentsList,
      expiringDocumentsList,
      criticalExpiringList,
      isCriticalPopupOpen,
      openCriticalPopup,
      closeCriticalPopup,
      testCriticalAlert,
      verifyExpirationsNow,
      getRecommendedAssigneesForCategory,
      getAutoDirectedUsersForCategory,
      canCloseOS,
      canUserCloseOS,
      syncSupabaseNow,
      isInitialCloudSyncing,
    }}>
      {children}
    </FleetContext.Provider>
  );
};

export const useFleet = () => {
  const context = useContext(FleetContext);
  if (!context) throw new Error('useFleet must be used within a FleetProvider');
  return context;
};
