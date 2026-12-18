import { getSupabaseClient, getSupabaseConfig } from './supabaseClient';
import {
  Vehicle,
  ServiceOrder,
  User,
  SystemNotification,
  NotificationSettings,
  VehicleEquipment,
} from '../types';

export interface TableStatusInfo {
  name: string;
  label: string;
  description: string;
  exists: boolean;
  count: number;
  error?: string;
}

export interface SupabaseHealthResult {
  connected: boolean;
  url: string;
  message: string;
  pingMs?: number;
  tables: TableStatusInfo[];
}

export interface LocalBinaryCacheHint {
  knownDocFileKeys?: Set<string>;
  knownAttIds?: Set<string>;
  knownEqIds?: Set<string>;
  knownSoAttIds?: Set<string>;
}

export interface DeleteTombstone {
  entityType: string;
  entityId: string;
  deletedAt: string;
  details?: Record<string, any>;
}

export interface SyncDigest {
  vehicles: Array<{ id: string; updatedAt: string }>;
  serviceOrders: Array<{ id: string; updatedAt: string }>;
  users: Array<{ id: string; updatedAt: string }>;
  notifications: Array<{ id: string; read: boolean }>;
  settingsUpdatedAt: string | null;
  tombstonesCount: number;
  latestTombstoneAt: string | null;
}

export interface SelectiveFetchOptions {
  vehicleIds?: string[];
  serviceOrderIds?: string[];
  userIds?: string[];
  fetchNotifications?: boolean;
  fetchSettings?: boolean;
  fetchTombstones?: boolean;
}

export interface FetchAllResult {
  vehicles: Vehicle[];
  serviceOrders: ServiceOrder[];
  users: User[];
  notifications: SystemNotification[];
  settings: NotificationSettings | null;
  tombstones: DeleteTombstone[];
  partialBlobs?: boolean;
  hydratedBlobCount?: number;
}

export const REQUIRED_TABLES: Array<{ name: string; label: string; description: string }> = [
  { name: 'vehicles', label: 'Veículos da Frota', description: 'Armazena caminhões, carretas, vácuo e dados principais' },
  { name: 'service_orders', label: 'Ordens de Serviço (OS)', description: 'Ordens abertas, em andamento, atribuídas e finalizadas' },
  { name: 'users', label: 'Usuários & Colaboradores', description: 'Gestores, encarregados, mecânicos, motoristas e técnicos' },
  { name: 'notifications', label: 'Notificações & Alertas', description: 'Alertas de vencimento de documentos e ordens de serviço' },
  { name: 'vehicle_documents', label: 'Documentos da Frota', description: 'CRLV, CIV, CIPP e Tacógrafo com datas de vencimento' },
  { name: 'vehicle_attachments', label: 'Anexos de Veículos', description: 'Laudos, fotos, manuais e notas fiscais de cada veículo' },
  { name: 'vehicle_equipments', label: 'Equipamentos Calibráveis', description: 'Manômetros, válvulas e certificados de calibração' },
  { name: 'service_order_attachments', label: 'Anexos de OS', description: 'Fotos e comprovantes de execução das ordens de serviço' },
  { name: 'notification_settings', label: 'Configurações de Alertas', description: 'Parâmetros de envio de e-mail e antecedência de alertas' },
  { name: 'audit_logs', label: 'Logs de Auditoria', description: 'Rastreabilidade de alterações e ações dos operadores' },
];

// =========================================================================
// SUPABASE QUOTA & RESTRICTION CIRCUIT BREAKER
// =========================================================================

export function isQuotaOrRestrictionError(err: any): boolean {
  if (!err) return false;
  const msg = typeof err === 'string' ? err : (err.message || err.error_description || JSON.stringify(err));
  return (
    msg.includes('exceed_egress_quota') ||
    msg.includes('spend caps') ||
    msg.includes('upgrade their plan') ||
    msg.includes('restricted due to the following violations') ||
    msg.includes('Quota exceeded') ||
    msg.includes('quota') ||
    msg.includes('bandwidth limit')
  );
}

const RESTRICTION_STORAGE_KEY = 'supabase_project_restricted';
let projectRestrictedReason: string | null = null;
let lastRestrictionCheck = 0;

export function setProjectRestricted(reason: string) {
  projectRestrictedReason = reason;
  lastRestrictionCheck = Date.now();
  try {
    sessionStorage.setItem(
      RESTRICTION_STORAGE_KEY,
      JSON.stringify({ reason, at: lastRestrictionCheck })
    );
  } catch {}
}

export function isProjectRestricted(): boolean {
  if (!projectRestrictedReason) {
    try {
      const saved = sessionStorage.getItem(RESTRICTION_STORAGE_KEY);
      if (saved) {
        if (saved.startsWith('{')) {
          const parsed = JSON.parse(saved);
          if (parsed?.reason && typeof parsed?.at === 'number') {
            projectRestrictedReason = parsed.reason;
            lastRestrictionCheck = parsed.at;
          }
        } else {
          // Legacy plain-string format without timestamp: re-evaluate immediately
          sessionStorage.removeItem(RESTRICTION_STORAGE_KEY);
          return false;
        }
      }
    } catch {}
  }

  if (projectRestrictedReason) {
    // Reavalia após 5 minutos caso o proprietário tenha feito upgrade ou renovado a cota
    if (Date.now() - lastRestrictionCheck > 5 * 60 * 1000) {
      projectRestrictedReason = null;
      lastRestrictionCheck = 0;
      try { sessionStorage.removeItem(RESTRICTION_STORAGE_KEY); } catch {}
      return false;
    }
    return true;
  }
  return false;
}

export function clearProjectRestricted() {
  projectRestrictedReason = null;
  lastRestrictionCheck = 0;
  try {
    sessionStorage.removeItem('supabase_project_restricted');
  } catch {}
}

export function getProjectRestrictedMessage(): string | null {
  return projectRestrictedReason;
}

// =========================================================================
// HELPER CONVERTERS & SANITIZERS (PostgreSQL type safety + Egress safety)
// =========================================================================

export function parseDateToIso(val: any): string | null {
  if (!val) return null;
  const str = String(val).trim();
  if (!str) return null;

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
    const [d, m, y] = str.split('/');
    return `${y}-${m}-${d}`;
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.split('T')[0];
  }

  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
}

export function parseTimestampToIso(val: any): string | null {
  if (!val) return null;
  const str = String(val).trim();
  if (!str || str.includes('Hoje') || str.includes('Agora')) return null;

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
    const [d, m, y] = str.split('/');
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 12, 0, 0)).toISOString();
  }

  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatIsoToBrDate(val: any, fallback = ''): string {
  if (!val) return fallback;
  const str = String(val).trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return str;

  try {
    const d = new Date(str);
    if (isNaN(d.getTime())) return fallback;
    return d.toLocaleDateString('pt-BR');
  } catch {
    return fallback;
  }
}

export function parseNumber(val: any, defaultVal: number | null = null): number | null {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (typeof val === 'number') return isNaN(val) ? defaultVal : val;
  const num = parseFloat(String(val).replace(',', '.'));
  return isNaN(num) ? defaultVal : num;
}

function stripLargeDataUrl(val?: string): string | undefined {
  if (!val) return undefined;
  if (val.length > 500 && val.startsWith('data:')) return undefined;
  return val;
}

function sanitizeDocForJson(d: any): any {
  if (!d) return null;
  if (d.fileUrl && d.fileUrl.length > 500 && d.fileUrl.startsWith('data:')) {
    const { fileUrl, ...rest } = d;
    return { ...rest, hasFile: true };
  }
  return d;
}

function sanitizeAttachmentForJson(att: any): any {
  if (att.dataUrl && att.dataUrl.length > 500 && att.dataUrl.startsWith('data:')) {
    const { dataUrl, ...rest } = att;
    return { ...rest, hasFile: true };
  }
  return att;
}

function sanitizeEquipmentForJson(eq: any): any {
  const cleanEq = { ...eq };
  if (cleanEq.dataUrl && cleanEq.dataUrl.length > 500 && cleanEq.dataUrl.startsWith('data:')) {
    cleanEq.dataUrl = undefined;
    cleanEq.hasFile = true;
  }
  if (cleanEq.fileUrl && cleanEq.fileUrl.length > 500 && cleanEq.fileUrl.startsWith('data:')) {
    cleanEq.fileUrl = undefined;
    cleanEq.hasFile = true;
  }
  return cleanEq;
}

// Convert Frontend Vehicle to Database Row (with payload egress optimization)
export function toDatabaseVehicle(v: Vehicle): Record<string, any> {
  const vacNum = parseNumber(v.vacuumValue);
  const vacDate = parseDateToIso(v.vacuumDate);

  const docs: Record<string, any> = {};
  if (v.documents) {
    Object.entries(v.documents).forEach(([k, d]: [string, any]) => {
      if (k === '_vacuumReadings' || k === '_excludedDocuments') return;
      if (!d) return;
      docs[k] = sanitizeDocForJson(d);
    });
  }
  if (v.vacuumReadings && v.vacuumReadings.length > 0) {
    docs._vacuumReadings = v.vacuumReadings;
  }
  if (Array.isArray(v.excludedDocuments)) {
    docs._excludedDocuments = v.excludedDocuments;
  }

  const sanitizedAttachments = (Array.isArray(v.attachments) ? v.attachments : []).map(sanitizeAttachmentForJson);
  const sanitizedEquipments = (Array.isArray(v.equipments) ? v.equipments : []).map(sanitizeEquipmentForJson);

  return {
    id: v.id,
    fleet_number: v.fleetNumber || '0000',
    type: v.type || 'Carreta',
    plate: v.plate || 'SEM-PLACA',
    uf: v.uf || 'SP',
    brand: v.brand || 'SR/RANDON',
    model: v.model || 'Padrão',
    year: Number(v.year) || new Date().getFullYear(),
    renavam: v.renavam || null,
    chassis: v.chassis || null,
    color: v.color || 'Branco',
    image_url: v.imageUrl || null,
    status: v.status || 'Ativo',
    cargo_products: Array.isArray(v.cargoProducts) ? v.cargoProducts : [],
    cargo_product: v.cargoProduct || (v.cargoProducts?.[0] ?? null),
    vacuum_value: vacNum,
    vacuum_date: vacDate,
    vacuum_unit: v.vacuumUnit || 'mtorr',
    characteristics: v.characteristics || null,
    additional_info: v.additionalInfo || null,
    notes: v.notes || null,
    documents: docs,
    attachments: sanitizedAttachments,
    equipments: sanitizedEquipments,
    created_at: parseTimestampToIso(v.createdAt) || new Date().toISOString(),
    updated_at: v.updatedAt || new Date().toISOString(),
  };
}

// Convert Database Row to Frontend Vehicle
export function toFrontendVehicle(row: any): Vehicle {
  const rawDocs = row.documents || {};
  const { _vacuumReadings, _excludedDocuments, ...cleanDocs } = rawDocs;

  const readings = Array.isArray(_vacuumReadings)
    ? _vacuumReadings
    : (Array.isArray(row.vacuum_readings) ? row.vacuum_readings : []);

  const excluded = Array.isArray(_excludedDocuments)
    ? _excludedDocuments
    : (Array.isArray(row.excluded_documents) ? row.excluded_documents : undefined);

  return {
    id: row.id,
    fleetNumber: row.fleet_number,
    type: row.type,
    plate: row.plate,
    uf: row.uf,
    brand: row.brand,
    model: row.model,
    year: Number(row.year) || 2024,
    renavam: row.renavam || undefined,
    chassis: row.chassis || undefined,
    color: row.color || 'Branco',
    imageUrl: row.image_url || undefined,
    status: row.status || 'Ativo',
    cargoProducts: Array.isArray(row.cargo_products) ? row.cargo_products : undefined,
    cargoProduct: row.cargo_product || undefined,
    vacuumValue: row.vacuum_value !== null && row.vacuum_value !== undefined ? Number(row.vacuum_value) : undefined,
    vacuumDate: row.vacuum_date || undefined,
    vacuumUnit: row.vacuum_unit || 'mtorr',
    vacuumReadings: readings,
    characteristics: row.characteristics || undefined,
    additionalInfo: row.additional_info || undefined,
    notes: row.notes || undefined,
    documents: cleanDocs,
    excludedDocuments: excluded,
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    equipments: Array.isArray(row.equipments) ? row.equipments : [],
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || row.created_at || undefined,
  };
}

// Convert Frontend Service Order to Database Row
export function toDatabaseServiceOrder(so: ServiceOrder): Record<string, any> {
  return {
    id: so.id,
    code: so.code,
    vehicle_id: so.vehicleId,
    fleet_number: so.fleetNumber || '',
    plate: so.plate || '',
    uf: so.uf || '',
    category: so.category || 'Mecânica',
    priority: so.priority || 'Média',
    status: so.status || 'Aberta',
    title: so.title || 'Manutenção',
    description: so.description || '',
    opened_by_user_id: so.openedByUserId || 'admin',
    opened_by_name: so.openedByName || 'Administrador',
    opened_by_role: so.openedByRole || 'Administrador',
    assigned_to_user_id: so.assignedToUserId || null,
    assigned_to_name: so.assignedToName || null,
    assigned_role: so.assignedRole || null,
    directed_users: Array.isArray(so.directedUsers) ? so.directedUsers : [],
    directed_user_ids: Array.isArray(so.directedUserIds) ? so.directedUserIds : [],
    directed_roles: Array.isArray(so.directedRoles) ? so.directedRoles : [],
    resolution_notes: so.resolutionNotes || null,
    executed_by_user_id: so.executedByUserId || null,
    executed_by_name: so.executedByName || null,
    executed_by_role: so.executedByRole || null,
    executed_at: parseTimestampToIso(so.executedAt || so.resolvedAt),
    closed_by_user_id: so.closedByUserId || null,
    closed_by_name: so.closedByName || null,
    closed_by_role: so.closedByRole || null,
    closed_at: parseTimestampToIso(so.closedAt),
    cost: parseNumber(so.cost, 0),
    images: Array.isArray(so.images) ? so.images : [],
    attachments: (Array.isArray(so.attachments) ? so.attachments : []).map(sanitizeAttachmentForJson),
    created_at: parseTimestampToIso(so.createdAt) || new Date().toISOString(),
    updated_at: so.updatedAt || new Date().toISOString(),
  };
}

// Convert Database Row to Frontend Service Order
export function toFrontendServiceOrder(row: any): ServiceOrder {
  const isResolved = row.status === 'Resolvida' || row.status === 'Encerrada';
  const execBr = row.executed_at ? formatIsoToBrDate(row.executed_at) : undefined;
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    vehicleId: row.vehicle_id,
    fleetNumber: row.fleet_number,
    plate: row.plate,
    uf: row.uf,
    category: row.category,
    priority: row.priority,
    status: row.status,
    openedByUserId: row.opened_by_user_id,
    openedByName: row.opened_by_name,
    openedByRole: row.opened_by_role,
    assignedToUserId: row.assigned_to_user_id || undefined,
    assignedToName: row.assigned_to_name || undefined,
    assignedRole: row.assigned_role || undefined,
    directedUsers: Array.isArray(row.directed_users) ? row.directed_users : [],
    directedUserIds: Array.isArray(row.directed_user_ids) ? row.directed_user_ids : [],
    directedRoles: Array.isArray(row.directed_roles) ? row.directed_roles : [],
    resolutionNotes: row.resolution_notes || undefined,
    executedByUserId: row.executed_by_user_id || undefined,
    executedByName: row.executed_by_name || undefined,
    executedByRole: row.executed_by_role || undefined,
    executedAt: execBr,
    resolvedAt: isResolved ? execBr : undefined,
    closedByUserId: row.closed_by_user_id || undefined,
    closedByName: row.closed_by_name || undefined,
    closedByRole: row.closed_by_role || undefined,
    closedAt: row.closed_at ? formatIsoToBrDate(row.closed_at) : undefined,
    cost: parseNumber(row.cost, 0) || 0,
    images: Array.isArray(row.images) ? row.images : [],
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    createdAt: row.created_at ? formatIsoToBrDate(row.created_at) : new Date().toLocaleDateString('pt-BR'),
    updatedAt: row.updated_at || row.created_at || undefined,
  };
}

// Convert Frontend User to Database Row
export function toDatabaseUser(u: User): Record<string, any> {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    password: u.password || null,
    role: u.role,
    atribuicoes: Array.isArray(u.atribuicoes) ? u.atribuicoes : [],
    phone: u.phone || null,
    cnh_number: u.cnhNumber || null,
    cnh_category: u.cnhCategory || null,
    avatar_color: u.avatarColor || '#3b82f6',
    active: true,
    created_at: parseTimestampToIso(u.createdAt) || new Date().toISOString(),
    updated_at: u.updatedAt || new Date().toISOString(),
  };
}

// Convert Database Row to Frontend User
export function toFrontendUser(row: any): User {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password || undefined,
    role: row.role,
    atribuicoes: Array.isArray(row.atribuicoes) ? row.atribuicoes : [],
    phone: row.phone || undefined,
    cnhNumber: row.cnh_number || undefined,
    cnhCategory: row.cnh_category || undefined,
    avatarColor: row.avatar_color || '#3b82f6',
    createdAt: formatIsoToBrDate(row.created_at, ''),
    updatedAt: row.updated_at || row.created_at || undefined,
  };
}

// Convert Frontend Notification to Database Row
export function toDatabaseNotification(n: SystemNotification): Record<string, any> {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    message: n.message,
    vehicle_id: n.vehicleId || null,
    fleet_number: n.fleetNumber || null,
    plate: n.plate || null,
    os_code: n.osCode || null,
    doc_type: n.docType || null,
    equipment_description: n.equipmentDescription || null,
    equipment_tag: n.equipmentTag || null,
    days_remaining: parseNumber(n.daysRemaining),
    days_diff: parseNumber(n.daysDiff),
    read: Boolean(n.read),
    created_at: parseTimestampToIso(n.createdAt) || parseTimestampToIso(n.timestamp) || new Date().toISOString(),
  };
}

// Convert Database Row to Frontend Notification
export function toFrontendNotification(row: any): SystemNotification {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    vehicleId: row.vehicle_id || undefined,
    fleetNumber: row.fleet_number || undefined,
    plate: row.plate || undefined,
    osCode: row.os_code || undefined,
    docType: row.doc_type || undefined,
    equipmentDescription: row.equipment_description || undefined,
    equipmentTag: row.equipment_tag || undefined,
    daysRemaining: row.days_remaining !== null && row.days_remaining !== undefined ? Number(row.days_remaining) : undefined,
    daysDiff: row.days_diff !== null && row.days_diff !== undefined ? Number(row.days_diff) : undefined,
    read: Boolean(row.read),
    createdAt: row.created_at || undefined,
    timestamp: row.created_at ? formatIsoToBrDate(row.created_at) : 'Agora mesmo',
  };
}

// Convert Settings
export function toDatabaseSettings(s: NotificationSettings): Record<string, any> {
  return {
    id: 'default',
    sender_email: s.senderEmail || 'notificacoes@gestaofrotas.com.br',
    days_threshold: Number(s.daysThreshold) || 30,
    auto_email_on_new_os: Boolean(s.autoEmailOnNewOS),
    auto_email_on_expiring_doc: Boolean(s.autoEmailOnExpiringDoc),
    recipients_list: Array.isArray(s.recipientsList) ? s.recipientsList : [],
    critical_days_threshold: Number(s.criticalDaysThreshold) || 7,
    sound_alert_enabled: Boolean(s.soundAlertEnabled),
    popup_alert_enabled: Boolean(s.popupAlertEnabled),
    browser_push_enabled: Boolean(s.browserPushEnabled),
    updated_at: s.updatedAt || new Date().toISOString(),
  };
}

export function toFrontendSettings(row: any): NotificationSettings {
  return {
    senderEmail: row.sender_email || 'Gestão Frotas <notificacoes@gestaofrotas.com.br>',
    daysThreshold: Number(row.days_threshold) || 30,
    autoEmailOnNewOS: row.auto_email_on_new_os ?? true,
    autoEmailOnExpiringDoc: row.auto_email_on_expiring_doc ?? true,
    recipientsList: Array.isArray(row.recipients_list) ? row.recipients_list : [],
    criticalDaysThreshold: Number(row.critical_days_threshold) || 7,
    soundAlertEnabled: row.sound_alert_enabled ?? true,
    popupAlertEnabled: row.popup_alert_enabled ?? true,
    browserPushEnabled: row.browser_push_enabled ?? true,
    updatedAt: row.updated_at || undefined,
  };
}

// Convert Document to vehicle_documents row
export function toDatabaseVehicleDocument(vehicleId: string, docType: string, doc: any): Record<string, any> | null {
  if (!doc || (!doc.expiryDate && !doc.fileUrl)) return null;
  return {
    id: `doc-${vehicleId}-${docType}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    vehicle_id: vehicleId,
    doc_type: docType,
    number: doc.number || null,
    issue_date: parseDateToIso(doc.issueDate),
    expiry_date: parseDateToIso(doc.expiryDate) || doc.expiryDate || new Date().toISOString().split('T')[0],
    status: doc.status || 'valid',
    file_url: doc.fileUrl || null,
    file_name: doc.fileName || null,
    file_type: doc.fileType || null,
    file_size: parseNumber(doc.fileSize),
    notes: doc.notes || null,
    uploaded_at: parseTimestampToIso(doc.uploadedAt) || new Date().toISOString(),
  };
}

// Convert Attachment to vehicle_attachments row
export function toDatabaseVehicleAttachment(vehicleId: string, att: any): Record<string, any> {
  return {
    id: att.id || `att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    vehicle_id: vehicleId,
    name: att.name || 'Anexo',
    data_url: att.dataUrl || att.fileUrl || '',
    file_type: att.fileType || 'application/pdf',
    file_size: parseNumber(att.fileSize, 0) || 0,
    category: att.category || 'Outro',
    number: att.number || null,
    issue_date: parseDateToIso(att.issueDate),
    expiry_date: parseDateToIso(att.expiryDate),
    notes: att.notes || null,
    uploaded_by: att.uploadedBy || null,
    uploaded_at: parseTimestampToIso(att.uploadedAt) || new Date().toISOString(),
  };
}

// Convert Equipment to vehicle_equipments row
export function toDatabaseVehicleEquipment(vehicleId: string, eq: any): Record<string, any> {
  const calibDate = parseDateToIso(eq.calibrationDate);
  const nextCalib = parseDateToIso(eq.nextCalibrationDate || eq.calibrationDate) || new Date().toISOString().split('T')[0];
  return {
    id: eq.id || `eq-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    vehicle_id: vehicleId,
    description: eq.description || 'Equipamento',
    company: eq.company || null,
    tag: eq.tag || null,
    certificate_number: eq.certificateNumber || null,
    calibration_date: calibDate,
    next_calibration_date: nextCalib,
    status: eq.status || 'valid',
    notes: eq.notes || null,
    file_url: eq.fileUrl || eq.dataUrl || null,
    file_name: eq.fileName || null,
    file_type: eq.fileType || null,
    file_size: parseNumber(eq.fileSize),
    uploaded_by: eq.uploadedBy || null,
    uploaded_at: parseTimestampToIso(eq.uploadedAt) || new Date().toISOString(),
  };
}

// Convert OS Attachment to service_order_attachments row (matches schema.sql: size, type)
export function toDatabaseServiceOrderAttachment(serviceOrderId: string, att: any): Record<string, any> {
  return {
    id: att.id || `so-att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    service_order_id: serviceOrderId,
    name: att.name || 'Anexo OS',
    data_url: att.dataUrl || att.fileUrl || '',
    size: parseNumber(att.size ?? att.fileSize, 0) || 0,
    type: att.type || att.fileType || 'image/jpeg',
    uploaded_at: parseTimestampToIso(att.uploadedAt) || new Date().toISOString(),
  };
}

function makeTombstoneId(entityType: string, entityId: string): string {
  return `tombstone-${entityType}-${entityId}`.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
}

// =========================================================================
// SUPABASE SERVICE CLASS
// =========================================================================

export class SupabaseService {
  static isRestricted(): boolean {
    return isProjectRestricted();
  }

  static getRestrictionMessage(): string | null {
    return getProjectRestrictedMessage();
  }

  static clearRestriction(): void {
    clearProjectRestricted();
  }

  /**
   * Testa a conexão com o Supabase e afere latência
   */
  static async testConnection(): Promise<{ success: boolean; message: string; pingMs?: number }> {
    const client = getSupabaseClient();
    const config = getSupabaseConfig();

    if (!client || !config.isConfigured) {
      return {
        success: false,
        message: 'Supabase não configurado. Verifique a URL e a Chave nas configurações.'
      };
    }

    if (isProjectRestricted()) {
      return {
        success: false,
        message: 'Cota de transferência mensal (egress quota) excedida no Supabase. O sistema está operando com persistência local segura (IndexedDB).'
      };
    }

    const start = performance.now();
    try {
      const { error } = await client.from('vehicles').select('id', { count: 'exact', head: true });
      const pingMs = Math.round(performance.now() - start);

      if (error && error.code !== 'PGRST116' && error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(error)) {
          setProjectRestricted(error.message);
          return {
            success: false,
            message: 'Cota de transferência mensal (egress quota) excedida no Supabase. O sistema está operando com persistência local segura.',
            pingMs
          };
        }
        if (error.message.includes('fetch failed') || error.message.includes('Failed to fetch')) {
          return {
            success: false,
            message: `Falha de conexão com a URL: ${config.url}`,
            pingMs
          };
        }
      }

      clearProjectRestricted();
      return {
        success: true,
        message: `Conectado com sucesso ao Supabase (${config.url})`,
        pingMs
      };
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) {
        setProjectRestricted(err.message);
        return {
          success: false,
          message: 'Cota de transferência mensal (egress quota) excedida no Supabase.',
          pingMs: Math.round(performance.now() - start)
        };
      }
      return {
        success: false,
        message: err.message || 'Erro inesperado ao conectar ao Supabase',
        pingMs: Math.round(performance.now() - start)
      };
    }
  }

  /**
   * Verifica a existência e quantidade de registros de cada tabela
   */
  static async checkTablesStatus(): Promise<SupabaseHealthResult> {
    const config = getSupabaseConfig();
    const client = getSupabaseClient();

    if (!client || !config.isConfigured) {
      return {
        connected: false,
        url: config.url || 'Não configurada',
        message: 'Supabase não configurado',
        tables: REQUIRED_TABLES.map(t => ({
          ...t,
          exists: false,
          count: 0,
          error: 'Credenciais ausentes'
        }))
      };
    }

    if (isProjectRestricted()) {
      return {
        connected: false,
        url: config.url,
        message: 'Cota de transferência mensal (egress quota) excedida no Supabase. Sistema em modo local seguro.',
        tables: REQUIRED_TABLES.map(t => ({
          ...t,
          exists: false,
          count: 0,
          error: 'Cota de transferência (egress quota) atingida'
        }))
      };
    }

    const start = performance.now();
    let isConnected = true;
    let message = 'Conexão ativa com Supabase';

    const tablesInfo: TableStatusInfo[] = await Promise.all(
      REQUIRED_TABLES.map(async (t): Promise<TableStatusInfo> => {
        try {
          const { count, error } = await client
            .from(t.name)
            .select('*', { count: 'exact', head: true });

          if (error) {
            if (isQuotaOrRestrictionError(error)) {
              setProjectRestricted(error.message);
              isConnected = false;
              message = 'Cota de transferência mensal (egress quota) excedida no Supabase.';
              return {
                ...t,
                exists: false,
                count: 0,
                error: 'Cota de transferência (egress quota) atingida'
              };
            }
            if (error.code === 'PGRST205') {
              return {
                ...t,
                exists: false,
                count: 0,
                error: 'Tabela não criada no banco (execute o script SQL)'
              };
            }
            return {
              ...t,
              exists: false,
              count: 0,
              error: error.message
            };
          }

          return {
            ...t,
            exists: true,
            count: count || 0
          };
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) {
            setProjectRestricted(err.message);
            isConnected = false;
            message = 'Cota de transferência mensal (egress quota) excedida no Supabase.';
            return {
              ...t,
              exists: false,
              count: 0,
              error: 'Cota de transferência (egress quota) atingida'
            };
          }
          isConnected = false;
          return {
            ...t,
            exists: false,
            count: 0,
            error: err.message
          };
        }
      })
    );

    const pingMs = Math.round(performance.now() - start);

    return {
      connected: isConnected,
      url: config.url,
      message,
      pingMs,
      tables: tablesInfo
    };
  }

  /**
   * Consulta ultraleve (~1KB) para verificar se há alterações remotas antes de baixar payloads maiores
   */
  static async fetchSyncDigest(): Promise<SyncDigest | null> {
    if (isProjectRestricted()) return null;
    const client = getSupabaseClient();
    if (!client) return null;

    try {
      const [vehRes, soRes, userRes, notifRes, setRes, tombRes] = await Promise.all([
        client.from('vehicles').select('id, updated_at'),
        client.from('service_orders').select('id, updated_at'),
        client.from('users').select('id, updated_at'),
        client.from('notifications').select('id, read'),
        client.from('notification_settings').select('id, updated_at').eq('id', 'default').maybeSingle(),
        client.from('audit_logs').select('id, created_at').eq('action', 'DELETE'),
      ]);

      for (const r of [vehRes, soRes, userRes, notifRes, setRes, tombRes]) {
        if (r.error) {
          if (isQuotaOrRestrictionError(r.error)) {
            setProjectRestricted(r.error.message);
            return null;
          }
          // Nunca retornar listas vazias em falhas transitórias de rede/timeout, senão o cliente interpreta como exclusão remota
          if (r.error.code !== 'PGRST205') {
            return null;
          }
        }
      }

      const tombs = Array.isArray(tombRes.data) ? tombRes.data : [];
      const latestTomb = tombs.reduce<string | null>((max, t: any) => {
        if (!t.created_at) return max;
        return !max || t.created_at > max ? t.created_at : max;
      }, null);

      return {
        vehicles: (vehRes.data || []).map((v: any) => ({ id: v.id, updatedAt: v.updated_at || '' })),
        serviceOrders: (soRes.data || []).map((s: any) => ({ id: s.id, updatedAt: s.updated_at || '' })),
        users: (userRes.data || []).map((u: any) => ({ id: u.id, updatedAt: u.updated_at || '' })),
        notifications: (notifRes.data || []).map((n: any) => ({ id: n.id, read: Boolean(n.read) })),
        settingsUpdatedAt: setRes.data?.updated_at || null,
        tombstonesCount: tombs.length,
        latestTombstoneAt: latestTomb,
      };
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return null;
    }
  }

  /**
   * Registra um tombstone de exclusão em audit_logs para propagar exclusões entre navegadores/dispositivos
   */
  static async recordDeleteTombstone(entityType: string, entityId: string, meta?: Record<string, any>): Promise<void> {
    if (isProjectRestricted()) return;
    const client = getSupabaseClient();
    if (!client) return;

    try {
      await client.from('audit_logs').upsert(
        {
          id: makeTombstoneId(entityType, entityId),
          action: 'DELETE',
          entity_type: entityType,
          entity_id: entityId,
          details: {
            deletedAt: new Date().toISOString(),
            ...(meta || {}),
          },
          created_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );
    } catch {}
  }

  static async clearDeleteTombstone(entityType: string, entityId: string): Promise<void> {
    if (isProjectRestricted()) return;
    const client = getSupabaseClient();
    if (!client) return;

    try {
      await client.from('audit_logs').delete().eq('id', makeTombstoneId(entityType, entityId));
    } catch {}
  }

  static async fetchDeleteTombstones(): Promise<DeleteTombstone[]> {
    if (isProjectRestricted()) return [];
    const client = getSupabaseClient();
    if (!client) return [];

    try {
      const { data, error } = await client
        .from('audit_logs')
        .select('entity_type, entity_id, details, created_at')
        .eq('action', 'DELETE');

      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return [];
      }

      return (data || [])
        .filter((row: any) => row.entity_type && row.entity_id)
        .map((row: any) => ({
          entityType: row.entity_type,
          entityId: row.entity_id,
          deletedAt: row.details?.deletedAt || row.created_at || new Date().toISOString(),
          details: row.details || {},
        }));
    } catch {
      return [];
    }
  }

  /**
   * Busca configurações globais do sistema na tabela notification_settings
   */
  static async fetchSettings(): Promise<NotificationSettings | null> {
    if (isProjectRestricted()) return null;
    const client = getSupabaseClient();
    if (!client) return null;

    try {
      const { data, error } = await client
        .from('notification_settings')
        .select('*')
        .eq('id', 'default')
        .maybeSingle();

      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return null;
      }
      return data ? toFrontendSettings(data) : null;
    } catch {
      return null;
    }
  }

  static async upsertSettings(settings: NotificationSettings): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const row = toDatabaseSettings(settings);
      const { error } = await client.from('notification_settings').upsert(row, { onConflict: 'id' });
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  private static groupByKey(rows: any[], key: string): Map<string, any[]> {
    const map = new Map<string, any[]>();
    for (const row of rows) {
      const k = row?.[key];
      if (!k) continue;
      const list = map.get(k);
      if (list) {
        list.push(row);
      } else {
        map.set(k, [row]);
      }
    }
    return map;
  }

  /**
   * Busca um único veículo completo (incluindo arquivos) por ID - útil em eventos Realtime
   */
  static async fetchVehicleById(vehicleId: string): Promise<Vehicle | null> {
    if (isProjectRestricted()) return null;
    const client = getSupabaseClient();
    if (!client) return null;

    try {
      const [vRes, docRes, attRes, eqRes] = await Promise.all([
        client.from('vehicles').select('*').eq('id', vehicleId).maybeSingle(),
        client.from('vehicle_documents').select('*').eq('vehicle_id', vehicleId),
        client.from('vehicle_attachments').select('*').eq('vehicle_id', vehicleId),
        client.from('vehicle_equipments').select('*').eq('vehicle_id', vehicleId),
      ]);

      if (vRes.error || !vRes.data) return null;
      return SupabaseService.assembleVehicle(
        vRes.data,
        docRes.data || [],
        attRes.data || [],
        eqRes.data || []
      );
    } catch {
      return null;
    }
  }

  /**
   * Busca uma única Ordem de Serviço completa (incluindo anexos) por ID - útil em eventos Realtime
   */
  static async fetchServiceOrderById(soId: string): Promise<ServiceOrder | null> {
    if (isProjectRestricted()) return null;
    const client = getSupabaseClient();
    if (!client) return null;

    try {
      const [soRes, attRes] = await Promise.all([
        client.from('service_orders').select('*').eq('id', soId).maybeSingle(),
        client.from('service_order_attachments').select('*').eq('service_order_id', soId),
      ]);

      if (soRes.error || !soRes.data) return null;
      return SupabaseService.assembleServiceOrder(soRes.data, attRes.data || []);
    } catch {
      return null;
    }
  }

  private static assembleServiceOrder(row: any, osAtts: any[]): ServiceOrder {
    const so = toFrontendServiceOrder(row);
    if (osAtts.length > 0) {
      const tableSoAttMap = new Map<string, any>(
        osAtts.map((a: any) => [
          a.id,
          {
            id: a.id,
            name: a.name,
            dataUrl: a.data_url || '',
            type: a.type || a.file_type || 'image/jpeg',
            size: a.size ?? a.file_size ?? 0,
            uploadedAt: a.uploaded_at ? formatIsoToBrDate(a.uploaded_at) : undefined,
          },
        ])
      );

      const mergedSoAtts: any[] = [];
      const seenSoIds = new Set<string>();

      (so.attachments || []).forEach(existingAtt => {
        const tableAtt = tableSoAttMap.get(existingAtt.id);
        mergedSoAtts.push({
          ...existingAtt,
          ...(tableAtt || {}),
          dataUrl: (tableAtt?.dataUrl && tableAtt.dataUrl.length > 0)
            ? tableAtt.dataUrl
            : (existingAtt.dataUrl || ''),
        });
        seenSoIds.add(existingAtt.id);
      });

      tableSoAttMap.forEach((tableAtt, id) => {
        if (!seenSoIds.has(id)) {
          mergedSoAtts.push(tableAtt);
          seenSoIds.add(id);
        }
      });

      so.attachments = mergedSoAtts;
    }
    return so;
  }

  private static assembleVehicle(
    row: any,
    vehDocs: any[],
    vehAtts: any[],
    vehEqs: any[]
  ): Vehicle {
    const v = toFrontendVehicle(row);

    const excludedSet = new Set<string>(v.excludedDocuments || []);

    // Mesclar documentos da tabela vehicle_documents respeitando documentos excluídos
    const docsObj: any = { ...(v.documents || {}) };
    if (vehDocs.length > 0) {
      vehDocs.forEach((d: any) => {
        if (d.doc_type && !excludedSet.has(d.doc_type)) {
          const existing = docsObj[d.doc_type] || {};
          docsObj[d.doc_type] = {
            ...existing,
            type: d.doc_type,
            number: d.number || existing.number || undefined,
            issueDate: d.issue_date || existing.issueDate || undefined,
            expiryDate: d.expiry_date || existing.expiryDate || '',
            status: d.status || existing.status || 'valid',
            fileUrl: d.file_url || stripLargeDataUrl(existing.fileUrl) || undefined,
            fileName: d.file_name || existing.fileName || undefined,
            fileType: d.file_type || existing.fileType || undefined,
            fileSize: d.file_size || existing.fileSize || undefined,
            notes: d.notes || existing.notes || undefined,
            uploadedAt: d.uploaded_at ? formatIsoToBrDate(d.uploaded_at) : (existing.uploadedAt || undefined),
          };
        }
      });
    }
    excludedSet.forEach(exType => {
      docsObj[exType] = null;
    });
    v.documents = docsObj;

    // Mesclar anexos da tabela vehicle_attachments
    if (vehAtts.length > 0) {
      const tableAttMap = new Map<string, any>(
        vehAtts.map((a: any) => [
          a.id,
          {
            id: a.id,
            name: a.name,
            dataUrl: a.data_url || '',
            fileType: a.file_type || 'application/pdf',
            fileSize: a.file_size || 0,
            category: a.category || 'Outro',
            number: a.number || undefined,
            issueDate: a.issue_date || undefined,
            expiryDate: a.expiry_date || undefined,
            notes: a.notes || undefined,
            uploadedBy: a.uploaded_by || 'Sistema',
            uploadedAt: a.uploaded_at ? formatIsoToBrDate(a.uploaded_at) : '',
          },
        ])
      );

      const mergedAtts: any[] = [];
      const seenAttIds = new Set<string>();

      (v.attachments || []).forEach(existingAtt => {
        const tableAtt = tableAttMap.get(existingAtt.id);
        mergedAtts.push({
          ...existingAtt,
          ...(tableAtt || {}),
          dataUrl: (tableAtt?.dataUrl && tableAtt.dataUrl.length > 0)
            ? tableAtt.dataUrl
            : (existingAtt.dataUrl || ''),
        });
        seenAttIds.add(existingAtt.id);
      });

      tableAttMap.forEach((tableAtt, id) => {
        if (!seenAttIds.has(id)) {
          mergedAtts.push(tableAtt);
          seenAttIds.add(id);
        }
      });

      v.attachments = mergedAtts;
    }

    // Mesclar equipamentos da tabela vehicle_equipments
    if (vehEqs.length > 0) {
      const tableEqMap = new Map<string, any>(
        vehEqs.map((e: any) => [
          e.id,
          {
            id: e.id,
            description: e.description,
            company: e.company || undefined,
            tag: e.tag || undefined,
            certificateNumber: e.certificate_number || undefined,
            calibrationDate: e.calibration_date || undefined,
            nextCalibrationDate: e.next_calibration_date,
            status: e.status || 'valid',
            notes: e.notes || undefined,
            fileUrl: e.file_url || undefined,
            dataUrl: e.file_url || undefined,
            fileName: e.file_name || undefined,
            fileType: e.file_type || undefined,
            fileSize: e.file_size || undefined,
            uploadedBy: e.uploaded_by || 'Sistema',
            uploadedAt: e.uploaded_at ? formatIsoToBrDate(e.uploaded_at) : undefined,
          },
        ])
      );

      const mergedEqs: any[] = [];
      const seenEqIds = new Set<string>();

      (v.equipments || []).forEach(existingEq => {
        const tableEq = tableEqMap.get(existingEq.id);
        mergedEqs.push({
          ...existingEq,
          ...(tableEq || {}),
          fileUrl: tableEq?.fileUrl || existingEq.fileUrl || undefined,
          dataUrl: tableEq?.fileUrl || existingEq.dataUrl || undefined,
        });
        seenEqIds.add(existingEq.id);
      });

      tableEqMap.forEach((tableEq, id) => {
        if (!seenEqIds.has(id)) {
          mergedEqs.push(tableEq);
          seenEqIds.add(id);
        }
      });

      v.equipments = mergedEqs;
    }

    return v;
  }

  /**
   * Busca colunas binárias em pequenos lotes com concorrência limitada e fallback unitário para evitar statement timeout do Postgres
   */
  private static async fetchBlobsInChunks(
    client: NonNullable<ReturnType<typeof getSupabaseClient>>,
    table: string,
    selectCols: string,
    ids: string[],
    chunkSize: number,
    concurrency = 3
  ): Promise<{ rows: any[]; hadErrors: boolean }> {
    if (ids.length === 0 || isProjectRestricted()) {
      return { rows: [], hadErrors: false };
    }

    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
      chunks.push(ids.slice(i, i + chunkSize));
    }

    const rows: any[] = [];
    let hadErrors = false;
    let cursor = 0;

    const worker = async () => {
      while (cursor < chunks.length && !isProjectRestricted()) {
        const myIndex = cursor++;
        const chunk = chunks[myIndex];
        try {
          const { data, error } = await client.from(table).select(selectCols).in('id', chunk);
          if (!error) {
            if (Array.isArray(data)) rows.push(...data);
            continue;
          }
          if (error.code === 'PGRST205') continue;
          if (isQuotaOrRestrictionError(error)) {
            setProjectRestricted(error.message);
            hadErrors = true;
            return;
          }
          // Falha em lote (ex: 57014 statement timeout): tentar cada ID individualmente
          if (chunk.length > 1) {
            for (const singleId of chunk) {
              if (isProjectRestricted()) break;
              try {
                const singleRes = await client.from(table).select(selectCols).eq('id', singleId).maybeSingle();
                if (!singleRes.error) {
                  if (singleRes.data) rows.push(singleRes.data);
                } else if (isQuotaOrRestrictionError(singleRes.error)) {
                  setProjectRestricted(singleRes.error.message);
                  hadErrors = true;
                  return;
                } else {
                  hadErrors = true;
                }
              } catch {
                hadErrors = true;
              }
            }
          } else {
            hadErrors = true;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) {
            setProjectRestricted(err.message);
            hadErrors = true;
            return;
          }
          hadErrors = true;
        }
      }
    };

    const workersCount = Math.min(concurrency, chunks.length);
    await Promise.all(Array.from({ length: workersCount }, () => worker()));
    return { rows, hadErrors };
  }

  /**
   * Executa upserts em lotes menores para evitar timeout/HTTP 413 com payloads base64 grandes
   */
  private static async upsertInChunks(
    client: NonNullable<ReturnType<typeof getSupabaseClient>>,
    table: string,
    rows: any[],
    chunkSize: number,
    onConflict = 'id'
  ): Promise<{ count: number; error: any | null }> {
    if (rows.length === 0) return { count: 0, error: null };
    let count = 0;

    for (let i = 0; i < rows.length; i += chunkSize) {
      if (isProjectRestricted()) {
        return { count, error: { message: 'Supabase restrito' } };
      }
      const chunk = rows.slice(i, i + chunkSize);
      const { error } = await client.from(table).upsert(chunk, { onConflict });
      if (error) {
        if (error.code === 'PGRST205') return { count: 0, error };
        if (isQuotaOrRestrictionError(error)) {
          setProjectRestricted(error.message);
          return { count, error };
        }
        // Fallback unitário se o lote falhar por tamanho/timeout
        if (chunk.length > 1) {
          for (const item of chunk) {
            const single = await client.from(table).upsert(item, { onConflict });
            if (single.error) {
              if (isQuotaOrRestrictionError(single.error)) setProjectRestricted(single.error.message);
              return { count, error: single.error };
            }
            count += 1;
          }
        } else {
          return { count, error };
        }
      } else {
        count += chunk.length;
      }
    }

    return { count, error: null };
  }

  /**
   * Hidrata metadados de subtabelas buscando binários (base64) em lotes paralelos apenas para IDs ausentes no cache local
   */
  private static async hydrateSubtableBlobs(
    client: NonNullable<ReturnType<typeof getSupabaseClient>>,
    rawDocs: any[],
    rawAtts: any[],
    rawEqs: any[],
    rawSoAtts: any[],
    localCache?: LocalBinaryCacheHint
  ): Promise<{
    allDocs: any[];
    allVehAtts: any[];
    allEqs: any[];
    allSoAtts: any[];
    hadBlobErrors: boolean;
    hydratedBlobCount: number;
  }> {
    const missingDocBlobIds = rawDocs
      .filter((d: any) => {
        const hasMetaFile = Boolean(d.file_name || (d.file_size && d.file_size > 0));
        const key = `${d.vehicle_id}:${d.doc_type}`;
        return hasMetaFile && (!localCache?.knownDocFileKeys || !localCache.knownDocFileKeys.has(key));
      })
      .map((d: any) => d.id);

    const missingAttIds = rawAtts
      .filter((a: any) => !localCache?.knownAttIds || !localCache.knownAttIds.has(a.id))
      .map((a: any) => a.id);

    const missingEqIds = rawEqs
      .filter((e: any) => {
        const hasMetaFile = Boolean(e.file_name || (e.file_size && e.file_size > 0));
        return hasMetaFile && (!localCache?.knownEqIds || !localCache.knownEqIds.has(e.id));
      })
      .map((e: any) => e.id);

    const missingSoAttIds = rawSoAtts
      .filter((a: any) => !localCache?.knownSoAttIds || !localCache.knownSoAttIds.has(a.id))
      .map((a: any) => a.id);

    const [docBlobsRes, attBlobsRes, eqBlobsRes, soAttBlobsRes] = await Promise.all([
      SupabaseService.fetchBlobsInChunks(client, 'vehicle_documents', 'id, file_url', missingDocBlobIds, 10, 3),
      SupabaseService.fetchBlobsInChunks(client, 'vehicle_attachments', 'id, data_url', missingAttIds, 4, 3),
      SupabaseService.fetchBlobsInChunks(client, 'vehicle_equipments', 'id, file_url', missingEqIds, 10, 3),
      SupabaseService.fetchBlobsInChunks(client, 'service_order_attachments', 'id, data_url', missingSoAttIds, 4, 3),
    ]);

    const docBlobMap = new Map<string, string>();
    docBlobsRes.rows.forEach((b: any) => { if (b.file_url) docBlobMap.set(b.id, b.file_url); });

    const attBlobMap = new Map<string, string>();
    attBlobsRes.rows.forEach((b: any) => { if (b.data_url) attBlobMap.set(b.id, b.data_url); });

    const eqBlobMap = new Map<string, string>();
    eqBlobsRes.rows.forEach((b: any) => { if (b.file_url) eqBlobMap.set(b.id, b.file_url); });

    const soAttBlobMap = new Map<string, string>();
    soAttBlobsRes.rows.forEach((b: any) => { if (b.data_url) soAttBlobMap.set(b.id, b.data_url); });

    const hydratedBlobCount =
      docBlobMap.size + attBlobMap.size + eqBlobMap.size + soAttBlobMap.size;

    const hadBlobErrors =
      docBlobsRes.hadErrors ||
      attBlobsRes.hadErrors ||
      eqBlobsRes.hadErrors ||
      soAttBlobsRes.hadErrors;

    return {
      allDocs: rawDocs.map((d: any) => ({ ...d, file_url: docBlobMap.get(d.id) || null })),
      allVehAtts: rawAtts.map((a: any) => ({ ...a, data_url: attBlobMap.get(a.id) || '' })),
      allEqs: rawEqs.map((e: any) => ({ ...e, file_url: eqBlobMap.get(e.id) || null })),
      allSoAtts: rawSoAtts.map((a: any) => ({ ...a, data_url: soAttBlobMap.get(a.id) || '' })),
      hadBlobErrors,
      hydratedBlobCount,
    };
  }

  /**
   * Carrega todos os dados em 2 fases rápidas:
   * 1) Metadados completos (~170KB) entregues imediatamente via onMetadataReady
   * 2) Hidratação chunked apenas dos arquivos binários (base64) ausentes no cache local
   */
  static async fetchAll(
    localCache?: LocalBinaryCacheHint,
    onMetadataReady?: (metaResult: FetchAllResult) => void
  ): Promise<FetchAllResult> {
    const client = getSupabaseClient();
    if (!client) throw new Error('Cliente Supabase não configurado');

    if (isProjectRestricted()) {
      throw new Error('Supabase temporariamente restrito (cota mensal excedida). Operando em modo local.');
    }

    // Fase 1: Todas as 10 consultas de metadados em paralelo (1 único round-trip ultraleve)
    const [
      usersRes,
      vehRes,
      soRes,
      notifRes,
      settingsRes,
      tombRes,
      docsMetaRes,
      attsMetaRes,
      eqsMetaRes,
      soAttsMetaRes,
    ] = await Promise.all([
      client.from('users').select('*'),
      client.from('vehicles').select('*'),
      client.from('service_orders').select('*'),
      client.from('notifications').select('*'),
      client.from('notification_settings').select('*').eq('id', 'default').maybeSingle(),
      client.from('audit_logs').select('entity_type, entity_id, details, created_at').eq('action', 'DELETE'),
      client.from('vehicle_documents').select('id, vehicle_id, doc_type, number, issue_date, expiry_date, status, file_name, file_type, file_size, notes, uploaded_at'),
      client.from('vehicle_attachments').select('id, vehicle_id, name, file_type, file_size, category, number, issue_date, expiry_date, notes, uploaded_by, uploaded_at'),
      client.from('vehicle_equipments').select('id, vehicle_id, description, company, tag, certificate_number, calibration_date, next_calibration_date, status, notes, file_name, file_type, file_size, uploaded_by, uploaded_at'),
      client.from('service_order_attachments').select('id, service_order_id, name, size, type, uploaded_at'),
    ]);

    for (const r of [
      usersRes,
      vehRes,
      soRes,
      notifRes,
      settingsRes,
      tombRes,
      docsMetaRes,
      attsMetaRes,
      eqsMetaRes,
      soAttsMetaRes,
    ]) {
      if (r.error && isQuotaOrRestrictionError(r.error)) {
        setProjectRestricted(r.error.message);
        throw new Error(`Cota do Supabase excedida: ${r.error.message}`);
      }
    }
    if (usersRes.error && usersRes.error.code !== 'PGRST205') {
      throw new Error(`Erro ao buscar usuários: ${usersRes.error.message}`);
    }
    if (vehRes.error && vehRes.error.code !== 'PGRST205') {
      throw new Error(`Erro ao buscar veículos: ${vehRes.error.message}`);
    }
    if (soRes.error && soRes.error.code !== 'PGRST205') {
      throw new Error(`Erro ao buscar ordens de serviço: ${soRes.error.message}`);
    }

    const rawVehRows = vehRes.data || [];
    const rawSoRows = soRes.data || [];
    const rawDocsMeta = Array.isArray(docsMetaRes.data) ? docsMetaRes.data : [];
    const rawAttsMeta = Array.isArray(attsMetaRes.data) ? attsMetaRes.data : [];
    const rawEqsMeta = Array.isArray(eqsMetaRes.data) ? eqsMetaRes.data : [];
    const rawSoAttsMeta = Array.isArray(soAttsMetaRes.data) ? soAttsMetaRes.data : [];

    const mappedUsers: User[] = (usersRes.data || []).map(toFrontendUser);
    const mappedNotifications: SystemNotification[] = (notifRes.data || []).map(toFrontendNotification);
    const mappedSettings = settingsRes.data ? toFrontendSettings(settingsRes.data) : null;
    const mappedTombstones: DeleteTombstone[] = (tombRes.data || [])
      .filter((row: any) => row.entity_type && row.entity_id)
      .map((row: any) => ({
        entityType: row.entity_type,
        entityId: row.entity_id,
        deletedAt: row.details?.deletedAt || row.created_at || new Date().toISOString(),
        details: row.details || {},
      }));

    // Entregar metadados imediatamente para desbloquear login e UI em <1s
    if (onMetadataReady) {
      const metaDocsByVeh = SupabaseService.groupByKey(rawDocsMeta, 'vehicle_id');
      const metaAttsByVeh = SupabaseService.groupByKey(rawAttsMeta, 'vehicle_id');
      const metaEqsByVeh = SupabaseService.groupByKey(rawEqsMeta, 'vehicle_id');
      const metaAttsBySo = SupabaseService.groupByKey(rawSoAttsMeta, 'service_order_id');

      const metaVehicles: Vehicle[] = rawVehRows.map(row =>
        SupabaseService.assembleVehicle(
          row,
          metaDocsByVeh.get(row.id) || [],
          metaAttsByVeh.get(row.id) || [],
          metaEqsByVeh.get(row.id) || []
        )
      );

      const metaOrders: ServiceOrder[] = rawSoRows.map(row =>
        SupabaseService.assembleServiceOrder(row, metaAttsBySo.get(row.id) || [])
      );

      try {
        onMetadataReady({
          vehicles: metaVehicles,
          serviceOrders: metaOrders,
          users: mappedUsers,
          notifications: mappedNotifications,
          settings: mappedSettings,
          tombstones: mappedTombstones,
        });
      } catch {}
    }

    // Fase 2: Baixar em lotes pequenos APENAS binários base64 ausentes no cache local
    const {
      allDocs,
      allVehAtts,
      allEqs,
      allSoAtts,
      hadBlobErrors,
      hydratedBlobCount,
    } = await SupabaseService.hydrateSubtableBlobs(
      client,
      rawDocsMeta,
      rawAttsMeta,
      rawEqsMeta,
      rawSoAttsMeta,
      localCache
    );

    const docsByVehicle = SupabaseService.groupByKey(allDocs, 'vehicle_id');
    const attsByVehicle = SupabaseService.groupByKey(allVehAtts, 'vehicle_id');
    const eqsByVehicle = SupabaseService.groupByKey(allEqs, 'vehicle_id');
    const attsBySo = SupabaseService.groupByKey(allSoAtts, 'service_order_id');

    const mappedVehicles: Vehicle[] = rawVehRows.map(row =>
      SupabaseService.assembleVehicle(
        row,
        docsByVehicle.get(row.id) || [],
        attsByVehicle.get(row.id) || [],
        eqsByVehicle.get(row.id) || []
      )
    );

    const mappedServiceOrders: ServiceOrder[] = rawSoRows.map(row =>
      SupabaseService.assembleServiceOrder(row, attsBySo.get(row.id) || [])
    );

    return {
      vehicles: mappedVehicles,
      serviceOrders: mappedServiceOrders,
      users: mappedUsers,
      notifications: mappedNotifications,
      settings: mappedSettings,
      tombstones: mappedTombstones,
      partialBlobs: hadBlobErrors,
      hydratedBlobCount,
    };
  }

  /**
   * Busca incremental (Delta Sync): carrega apenas os registros alterados apontados pelo digest
   */
  static async fetchSelective(
    options: SelectiveFetchOptions,
    localCache?: LocalBinaryCacheHint
  ): Promise<{
    vehicles: Vehicle[];
    serviceOrders: ServiceOrder[];
    users: User[];
    notifications: SystemNotification[] | null;
    settings: NotificationSettings | null;
    tombstones: DeleteTombstone[] | null;
  }> {
    const client = getSupabaseClient();
    if (!client) throw new Error('Cliente Supabase não configurado');
    if (isProjectRestricted()) {
      throw new Error('Supabase temporariamente restrito.');
    }

    const vIds = options.vehicleIds || [];
    const soIds = options.serviceOrderIds || [];
    const uIds = options.userIds || [];

    const [
      usersRes,
      vehRes,
      docsMetaRes,
      attsMetaRes,
      eqsMetaRes,
      soRes,
      soAttsMetaRes,
      notifRes,
      settingsRes,
      tombRes,
    ] = await Promise.all([
      uIds.length > 0 ? client.from('users').select('*').in('id', uIds) : Promise.resolve({ data: [] as any[], error: null }),
      vIds.length > 0 ? client.from('vehicles').select('*').in('id', vIds) : Promise.resolve({ data: [] as any[], error: null }),
      vIds.length > 0
        ? client.from('vehicle_documents').select('id, vehicle_id, doc_type, number, issue_date, expiry_date, status, file_name, file_type, file_size, notes, uploaded_at').in('vehicle_id', vIds)
        : Promise.resolve({ data: [] as any[] }),
      vIds.length > 0
        ? client.from('vehicle_attachments').select('id, vehicle_id, name, file_type, file_size, category, number, issue_date, expiry_date, notes, uploaded_by, uploaded_at').in('vehicle_id', vIds)
        : Promise.resolve({ data: [] as any[] }),
      vIds.length > 0
        ? client.from('vehicle_equipments').select('id, vehicle_id, description, company, tag, certificate_number, calibration_date, next_calibration_date, status, notes, file_name, file_type, file_size, uploaded_by, uploaded_at').in('vehicle_id', vIds)
        : Promise.resolve({ data: [] as any[] }),
      soIds.length > 0 ? client.from('service_orders').select('*').in('id', soIds) : Promise.resolve({ data: [] as any[], error: null }),
      soIds.length > 0
        ? client.from('service_order_attachments').select('id, service_order_id, name, size, type, uploaded_at').in('service_order_id', soIds)
        : Promise.resolve({ data: [] as any[] }),
      options.fetchNotifications ? client.from('notifications').select('*') : Promise.resolve({ data: null }),
      options.fetchSettings ? client.from('notification_settings').select('*').eq('id', 'default').maybeSingle() : Promise.resolve({ data: null }),
      options.fetchTombstones
        ? client.from('audit_logs').select('entity_type, entity_id, details, created_at').eq('action', 'DELETE')
        : Promise.resolve({ data: null }),
    ]);

    for (const r of [
      usersRes,
      vehRes,
      soRes,
      notifRes,
      settingsRes,
      tombRes,
      docsMetaRes,
      attsMetaRes,
      eqsMetaRes,
      soAttsMetaRes,
    ]) {
      const err = (r as any)?.error;
      if (err) {
        if (isQuotaOrRestrictionError(err)) {
          setProjectRestricted(err.message);
          throw new Error(`Cota do Supabase excedida: ${err.message}`);
        }
        if (err.code !== 'PGRST205') {
          throw new Error(`Erro na sincronização incremental: ${err.message}`);
        }
      }
    }

    const { allDocs, allVehAtts, allEqs, allSoAtts } = await SupabaseService.hydrateSubtableBlobs(
      client,
      Array.isArray(docsMetaRes.data) ? docsMetaRes.data : [],
      Array.isArray(attsMetaRes.data) ? attsMetaRes.data : [],
      Array.isArray(eqsMetaRes.data) ? eqsMetaRes.data : [],
      Array.isArray(soAttsMetaRes.data) ? soAttsMetaRes.data : [],
      localCache
    );

    const docsByVehicle = SupabaseService.groupByKey(allDocs, 'vehicle_id');
    const attsByVehicle = SupabaseService.groupByKey(allVehAtts, 'vehicle_id');
    const eqsByVehicle = SupabaseService.groupByKey(allEqs, 'vehicle_id');
    const attsBySo = SupabaseService.groupByKey(allSoAtts, 'service_order_id');

    return {
      vehicles: (vehRes.data || []).map(row =>
        SupabaseService.assembleVehicle(
          row,
          docsByVehicle.get(row.id) || [],
          attsByVehicle.get(row.id) || [],
          eqsByVehicle.get(row.id) || []
        )
      ),
      serviceOrders: (soRes.data || []).map(row =>
        SupabaseService.assembleServiceOrder(row, attsBySo.get(row.id) || [])
      ),
      users: (usersRes.data || []).map(toFrontendUser),
      notifications: Array.isArray(notifRes.data) ? notifRes.data.map(toFrontendNotification) : null,
      settings: settingsRes.data ? toFrontendSettings(settingsRes.data) : null,
      tombstones: Array.isArray(tombRes.data)
        ? tombRes.data
            .filter((row: any) => row.entity_type && row.entity_id)
            .map((row: any) => ({
              entityType: row.entity_type,
              entityId: row.entity_id,
              deletedAt: row.details?.deletedAt || row.created_at || new Date().toISOString(),
              details: row.details || {},
            }))
        : null,
    };
  }

  /**
   * Envia todos os dados locais para o Supabase em lotes paralelos e chunked
   */
  static async pushAll(
    vehicles: Vehicle[],
    serviceOrders: ServiceOrder[],
    users: User[],
    notifications: SystemNotification[],
    settings?: NotificationSettings
  ): Promise<{
    usersCount: number;
    vehiclesCount: number;
    ordersCount: number;
    notifsCount: number;
    documentsCount: number;
    attachmentsCount: number;
    equipmentsCount: number;
    errors: string[];
  }> {
    const client = getSupabaseClient();
    if (!client) throw new Error('Cliente Supabase não configurado');

    if (isProjectRestricted()) {
      return {
        usersCount: 0,
        vehiclesCount: 0,
        ordersCount: 0,
        notifsCount: 0,
        documentsCount: 0,
        attachmentsCount: 0,
        equipmentsCount: 0,
        errors: ['Cota de transferência mensal do Supabase atingida. Os dados estão preservados com segurança na persistência local (IndexedDB/LocalStorage).']
      };
    }

    const errors: string[] = [];
    let usersCount = 0;
    let vehiclesCount = 0;
    let ordersCount = 0;
    let notifsCount = 0;
    let documentsCount = 0;
    let attachmentsCount = 0;
    let equipmentsCount = 0;

    // Lote 1: Tabelas principais em paralelo (users, vehicles, service_orders, notifications, settings)
    const usersRows = users.map(toDatabaseUser);
    const vehicleRows = vehicles.map(toDatabaseVehicle);
    const orderRows = serviceOrders.map(toDatabaseServiceOrder);
    const notifRows = notifications.map(toDatabaseNotification);

    await Promise.all([
      (async () => {
        if (usersRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'users', usersRows, 25);
          if (res.error) {
            errors.push(`Usuários: ${res.error.message}`);
          } else {
            usersCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Usuários erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (vehicleRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'vehicles', vehicleRows, 20);
          if (res.error) {
            errors.push(`Veículos: ${res.error.message}`);
          } else {
            vehiclesCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Veículos erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (orderRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'service_orders', orderRows, 20);
          if (res.error) {
            errors.push(`Ordens de Serviço: ${res.error.message}`);
          } else {
            ordersCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Ordens de Serviço erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (notifRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'notifications', notifRows, 25);
          if (res.error) {
            errors.push(`Notificações: ${res.error.message}`);
          } else {
            notifsCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Notificações erro: ${err.message}`);
        }
      })(),
      settings ? SupabaseService.upsertSettings(settings) : Promise.resolve(true),
    ]);

    if (isProjectRestricted()) {
      return { usersCount, vehiclesCount, ordersCount, notifsCount, documentsCount, attachmentsCount, equipmentsCount, errors };
    }

    // Lote 2: Subtabelas em lotes pequenos para evitar payload excessivo/timeout
    const docRows: any[] = [];
    const attRows: any[] = [];
    const eqRows: any[] = [];
    const soAttRows: any[] = [];

    vehicles.forEach(v => {
      if (v.documents) {
        Object.entries(v.documents).forEach(([docType, doc]) => {
          if (doc && ((doc as any).expiryDate || (doc as any).fileUrl)) {
            const row = toDatabaseVehicleDocument(v.id, docType, doc);
            if (row) docRows.push(row);
          }
        });
      }
      if (Array.isArray(v.attachments)) {
        v.attachments.forEach(att => attRows.push(toDatabaseVehicleAttachment(v.id, att)));
      }
      if (Array.isArray(v.equipments)) {
        v.equipments.forEach(eq => eqRows.push(toDatabaseVehicleEquipment(v.id, eq)));
      }
    });

    serviceOrders.forEach(so => {
      if (Array.isArray(so.attachments)) {
        so.attachments.forEach(att => soAttRows.push(toDatabaseServiceOrderAttachment(so.id, att)));
      }
    });

    await Promise.all([
      (async () => {
        if (docRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'vehicle_documents', docRows, 10);
          if (res.error && res.error.code !== 'PGRST205') {
            errors.push(`Documentos: ${res.error.message}`);
          } else {
            documentsCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Documentos erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (attRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'vehicle_attachments', attRows, 4);
          if (res.error && res.error.code !== 'PGRST205') {
            errors.push(`Anexos de veículos: ${res.error.message}`);
          } else {
            attachmentsCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Anexos veículos erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (eqRows.length === 0) return;
        try {
          const res = await SupabaseService.upsertInChunks(client, 'vehicle_equipments', eqRows, 10);
          if (res.error && res.error.code !== 'PGRST205') {
            errors.push(`Equipamentos: ${res.error.message}`);
          } else {
            equipmentsCount = res.count;
          }
        } catch (err: any) {
          if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
          errors.push(`Equipamentos erro: ${err.message}`);
        }
      })(),
      (async () => {
        if (soAttRows.length === 0) return;
        try {
          await SupabaseService.upsertInChunks(client, 'service_order_attachments', soAttRows, 4);
        } catch {}
      })(),
    ]);

    return {
      usersCount,
      vehiclesCount,
      ordersCount,
      notifsCount,
      documentsCount,
      attachmentsCount,
      equipmentsCount,
      errors
    };
  }

  /**
   * Salvar ou atualizar veículo no Supabase (metadados + opcionalmente subtabelas em paralelo)
   */
  static async upsertVehicle(v: Vehicle, options?: { syncSubtables?: boolean }): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    const shouldSyncSubtables = options?.syncSubtables !== false;

    try {
      const row = toDatabaseVehicle(v);
      const { error } = await client.from('vehicles').upsert(row, { onConflict: 'id' });
      if (error) {
        if (isQuotaOrRestrictionError(error)) {
          setProjectRestricted(error.message);
        } else {
          console.warn('Falha ao salvar veículo no Supabase:', error.message);
        }
        return false;
      }

      if (shouldSyncSubtables && !isProjectRestricted()) {
        const subTasks: Promise<{ error: any | null }>[] = [];

        if (v.documents) {
          const docRows: any[] = [];
          Object.entries(v.documents).forEach(([docType, doc]) => {
            if (doc && ((doc as any).expiryDate || (doc as any).fileUrl)) {
              const dRow = toDatabaseVehicleDocument(v.id, docType, doc);
              if (dRow) docRows.push(dRow);
            }
          });
          if (docRows.length > 0) {
            subTasks.push(SupabaseService.upsertInChunks(client, 'vehicle_documents', docRows, 10));
          }
        }

        if (Array.isArray(v.attachments) && v.attachments.length > 0) {
          const attRows = v.attachments.map(att => toDatabaseVehicleAttachment(v.id, att));
          subTasks.push(SupabaseService.upsertInChunks(client, 'vehicle_attachments', attRows, 4));
        }

        if (Array.isArray(v.equipments) && v.equipments.length > 0) {
          const eqRows = v.equipments.map(eq => toDatabaseVehicleEquipment(v.id, eq));
          subTasks.push(SupabaseService.upsertInChunks(client, 'vehicle_equipments', eqRows, 10));
        }

        if (subTasks.length > 0) {
          const results = await Promise.allSettled(subTasks);
          for (const res of results) {
            if (res.status === 'rejected') return false;
            const err = res.value?.error;
            if (err && err.code !== 'PGRST205') {
              return false;
            }
          }
        }
      }

      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Atualiza o registro pai na tabela vehicles com snapshot completo (sem sobrescrever subtabelas)
   * ou via fallback quando não houver snapshot completo.
   */
  private static async syncParentVehicleRow(
    client: NonNullable<ReturnType<typeof getSupabaseClient>>,
    vehicleSnapshot: Vehicle
  ): Promise<boolean> {
    const row = toDatabaseVehicle(vehicleSnapshot);
    const { error } = await client.from('vehicles').upsert(row, { onConflict: 'id' });
    if (error) {
      if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
      return false;
    }
    return true;
  }

  /**
   * Salvar anexo diretamente no Supabase na tabela vehicle_attachments e atualizar o veículo pai após confirmação
   */
  static async saveVehicleAttachment(
    vehicleId: string,
    att: any,
    vehicleSnapshot?: Vehicle
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      const attRow = toDatabaseVehicleAttachment(vehicleId, att);
      const { error: attError } = await client.from('vehicle_attachments').upsert(attRow, { onConflict: 'id' });
      if (attError && attError.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(attError)) setProjectRestricted(attError.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('attachments').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existing: any[] = Array.isArray(data.attachments) ? data.attachments : [];
        const filtered = existing.filter((a: any) => a.id !== att.id);
        const updated = [sanitizeAttachmentForJson(att), ...filtered.map(sanitizeAttachmentForJson)];
        const { error: updErr } = await client
          .from('vehicles')
          .update({ attachments: updated, updated_at: new Date().toISOString() })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Excluir anexo de veículo no Supabase + tombstone + atualizar veículo pai após exclusão
   */
  static async deleteVehicleAttachment(
    vehicleId: string,
    attachmentId: string,
    vehicleSnapshot?: Vehicle
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      const [delRes] = await Promise.all([
        client.from('vehicle_attachments').delete().eq('id', attachmentId),
        SupabaseService.recordDeleteTombstone('vehicle_attachment', attachmentId, { vehicleId }),
      ]);

      if (delRes.error && delRes.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(delRes.error)) setProjectRestricted(delRes.error.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('attachments').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existing: any[] = Array.isArray(data.attachments) ? data.attachments : [];
        const updated = existing.filter((a: any) => a.id !== attachmentId);
        const { error: updErr } = await client
          .from('vehicles')
          .update({ attachments: updated, updated_at: new Date().toISOString() })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Salvar equipamento diretamente no Supabase na tabela vehicle_equipments e atualizar o veículo pai
   */
  static async saveVehicleEquipment(
    vehicleId: string,
    eq: VehicleEquipment,
    vehicleSnapshot?: Vehicle
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      const eqRow = toDatabaseVehicleEquipment(vehicleId, eq);
      const { error } = await client.from('vehicle_equipments').upsert(eqRow, { onConflict: 'id' });
      if (error && error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('equipments').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existing: any[] = Array.isArray(data.equipments) ? data.equipments : [];
        const exists = existing.some((e: any) => e.id === eq.id);
        const sanitizedEq = sanitizeEquipmentForJson(eq);
        const updated = exists
          ? existing.map((e: any) => (e.id === eq.id ? sanitizedEq : sanitizeEquipmentForJson(e)))
          : [sanitizedEq, ...existing.map(sanitizeEquipmentForJson)];
        const { error: updErr } = await client
          .from('vehicles')
          .update({ equipments: updated, updated_at: new Date().toISOString() })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Excluir equipamento de veículo no Supabase + tombstone + atualizar veículo pai
   */
  static async deleteVehicleEquipment(
    vehicleId: string,
    equipmentId: string,
    vehicleSnapshot?: Vehicle
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      const [delRes] = await Promise.all([
        client.from('vehicle_equipments').delete().eq('id', equipmentId),
        SupabaseService.recordDeleteTombstone('vehicle_equipment', equipmentId, { vehicleId }),
      ]);

      if (delRes.error && delRes.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(delRes.error)) setProjectRestricted(delRes.error.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('equipments').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existing: any[] = Array.isArray(data.equipments) ? data.equipments : [];
        const updated = existing.filter((e: any) => e.id !== equipmentId);
        const { error: updErr } = await client
          .from('vehicles')
          .update({ equipments: updated, updated_at: new Date().toISOString() })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Salvar documento de veículo no Supabase e atualizar o veículo pai após confirmação
   */
  static async saveVehicleDocument(
    vehicleId: string,
    docType: string,
    doc: any,
    vehicleSnapshot?: Vehicle
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      const docRow = toDatabaseVehicleDocument(vehicleId, docType, doc);
      const [docRes] = await Promise.all([
        docRow ? client.from('vehicle_documents').upsert(docRow, { onConflict: 'id' }) : Promise.resolve({ error: null }),
        SupabaseService.clearDeleteTombstone('vehicle_document', `${vehicleId}:${docType}`),
      ]);

      if (docRes?.error && docRes.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(docRes.error)) setProjectRestricted(docRes.error.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('documents').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existingDocs = data.documents || {};
        const excluded = Array.isArray(existingDocs._excludedDocuments)
          ? existingDocs._excludedDocuments.filter((d: string) => d !== docType)
          : undefined;
        const updatedDocs: Record<string, any> = {
          ...existingDocs,
          [docType]: sanitizeDocForJson(doc),
        };
        if (excluded) updatedDocs._excludedDocuments = excluded;
        const { error: updErr } = await client
          .from('vehicles')
          .update({ documents: updatedDocs, updated_at: new Date().toISOString() })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Excluir documento de veículo no Supabase + anexos da categoria + tombstones + atualizar veículo pai
   */
  static async deleteVehicleDocument(
    vehicleId: string,
    docType: string,
    vehicleSnapshot?: Vehicle,
    removedAttIds: string[] = []
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;
    try {
      // Descobrir também quaisquer anexos vinculados à categoria no banco remoto para evitar retorno em outros navegadores
      const existingAttRes = await client
        .from('vehicle_attachments')
        .select('id')
        .eq('vehicle_id', vehicleId)
        .eq('category', docType);

      const allAttIdsToRemove = Array.from(
        new Set([
          ...removedAttIds,
          ...((existingAttRes.data || []).map((a: any) => a.id).filter(Boolean)),
        ])
      );

      const [docDelRes, attDelRes] = await Promise.all([
        client.from('vehicle_documents').delete().eq('vehicle_id', vehicleId).eq('doc_type', docType),
        client.from('vehicle_attachments').delete().eq('vehicle_id', vehicleId).eq('category', docType),
        SupabaseService.recordDeleteTombstone('vehicle_document', `${vehicleId}:${docType}`, { vehicleId, docType }),
        ...allAttIdsToRemove.map(attId =>
          SupabaseService.recordDeleteTombstone('vehicle_attachment', attId, { vehicleId, docType })
        ),
      ]);

      if (docDelRes.error && docDelRes.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(docDelRes.error)) setProjectRestricted(docDelRes.error.message);
        return false;
      }
      if (attDelRes.error && attDelRes.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(attDelRes.error)) setProjectRestricted(attDelRes.error.message);
        return false;
      }

      if (vehicleSnapshot) {
        return await SupabaseService.syncParentVehicleRow(client, vehicleSnapshot);
      }

      const { data } = await client.from('vehicles').select('documents, attachments').eq('id', vehicleId).maybeSingle();
      if (data) {
        const existingDocs = { ...(data.documents || {}) };
        delete existingDocs[docType];
        const prevExcluded = Array.isArray(existingDocs._excludedDocuments) ? existingDocs._excludedDocuments : [];
        existingDocs._excludedDocuments = Array.from(new Set([...prevExcluded, docType]));
        const updatedAtts = Array.isArray(data.attachments)
          ? data.attachments.filter((a: any) => a.category !== docType && !allAttIdsToRemove.includes(a.id))
          : [];
        const { error: updErr } = await client
          .from('vehicles')
          .update({
            documents: existingDocs,
            attachments: updatedAtts,
            updated_at: new Date().toISOString(),
          })
          .eq('id', vehicleId);
        if (updErr) {
          if (isQuotaOrRestrictionError(updErr)) setProjectRestricted(updErr.message);
          return false;
        }
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Deletar veículo no Supabase + subtabelas + tombstone
   */
  static async deleteVehicle(id: string): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      await Promise.allSettled([
        client.from('vehicle_documents').delete().eq('vehicle_id', id),
        client.from('vehicle_attachments').delete().eq('vehicle_id', id),
        client.from('vehicle_equipments').delete().eq('vehicle_id', id),
      ]);

      const [delRes] = await Promise.all([
        client.from('vehicles').delete().eq('id', id),
        SupabaseService.recordDeleteTombstone('vehicle', id),
      ]);
      if (delRes.error) {
        if (isQuotaOrRestrictionError(delRes.error)) setProjectRestricted(delRes.error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Salvar ou atualizar Ordem de Serviço + anexos em paralelo
   */
  static async upsertServiceOrder(
    so: ServiceOrder,
    vehicleFallback?: Vehicle,
    options?: { skipVehicleSync?: boolean }
  ): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      if (vehicleFallback && !options?.skipVehicleSync) {
        await SupabaseService.upsertVehicle(vehicleFallback, { syncSubtables: false });
      }

      const row = toDatabaseServiceOrder(so);
      const hasAtts = Array.isArray(so.attachments) && so.attachments.length > 0;

      const [soResult, attResult] = await Promise.all([
        client.from('service_orders').upsert(row, { onConflict: 'id' }),
        hasAtts
          ? SupabaseService.upsertInChunks(
              client,
              'service_order_attachments',
              so.attachments!.map(att => toDatabaseServiceOrderAttachment(so.id, att)),
              4
            )
          : Promise.resolve({ error: null }),
      ]);

      if (soResult.error) {
        if (isQuotaOrRestrictionError(soResult.error)) setProjectRestricted(soResult.error.message);
        return false;
      }
      if (attResult?.error && attResult.error.code !== 'PGRST205') {
        if (isQuotaOrRestrictionError(attResult.error)) setProjectRestricted(attResult.error.message);
        return false;
      }

      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Deletar Ordem de Serviço + tombstone
   */
  static async deleteServiceOrder(id: string): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      await client.from('service_order_attachments').delete().eq('service_order_id', id);
      const [delRes] = await Promise.all([
        client.from('service_orders').delete().eq('id', id),
        SupabaseService.recordDeleteTombstone('service_order', id),
      ]);
      if (delRes.error) {
        if (isQuotaOrRestrictionError(delRes.error)) setProjectRestricted(delRes.error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Salvar ou atualizar Usuário
   */
  static async upsertUser(u: User): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const row = toDatabaseUser(u);
      const { error } = await client.from('users').upsert(row, { onConflict: 'id' });
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Deletar Usuário + tombstone
   */
  static async deleteUser(id: string): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const { error } = await client.from('users').delete().eq('id', id);
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      await SupabaseService.recordDeleteTombstone('user', id);
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Salvar / Atualizar / Deletar Notificações
   */
  static async upsertNotification(n: SystemNotification): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const row = toDatabaseNotification(n);
      const { error } = await client.from('notifications').upsert(row, { onConflict: 'id' });
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  static async upsertNotifications(list: SystemNotification[]): Promise<boolean> {
    if (isProjectRestricted() || list.length === 0) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const rows = list.map(toDatabaseNotification);
      const { error } = await client.from('notifications').upsert(rows, { onConflict: 'id' });
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  static async deleteNotification(id: string): Promise<boolean> {
    if (isProjectRestricted()) return false;
    const client = getSupabaseClient();
    if (!client) return false;

    try {
      const { error } = await client.from('notifications').delete().eq('id', id);
      if (error) {
        if (isQuotaOrRestrictionError(error)) setProjectRestricted(error.message);
        return false;
      }
      await SupabaseService.recordDeleteTombstone('notification', id);
      return true;
    } catch (err: any) {
      if (isQuotaOrRestrictionError(err)) setProjectRestricted(err.message);
      return false;
    }
  }

  /**
   * Assinar atualizações em tempo real (Supabase Realtime) em todas as tabelas
   */
  static subscribeToChanges(callbacks: {
    onVehicleChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onServiceOrderChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onUserChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onNotificationChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onSettingsChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onVehicleDocumentChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onVehicleAttachmentChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onVehicleEquipmentChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onServiceOrderAttachmentChange?: (event: 'INSERT' | 'UPDATE' | 'DELETE', payload: any) => void;
    onAuditDelete?: (tombstone: DeleteTombstone) => void;
  }): () => void {
    if (isProjectRestricted()) return () => {};
    const client = getSupabaseClient();
    if (!client) return () => {};

    try {
      const channel = client
        .channel('public_fleet_realtime')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'vehicles' },
          payload => callbacks.onVehicleChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'service_orders' },
          payload => callbacks.onServiceOrderChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'service_order_attachments' },
          payload => callbacks.onServiceOrderAttachmentChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'users' },
          payload => callbacks.onUserChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'notifications' },
          payload => callbacks.onNotificationChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'notification_settings' },
          payload => callbacks.onSettingsChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'vehicle_documents' },
          payload => callbacks.onVehicleDocumentChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'vehicle_attachments' },
          payload => callbacks.onVehicleAttachmentChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'vehicle_equipments' },
          payload => callbacks.onVehicleEquipmentChange?.(payload.eventType as any, payload)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'audit_logs' },
          payload => {
            const row = payload.new as any;
            if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && row?.action === 'DELETE' && row?.entity_type && row?.entity_id) {
              callbacks.onAuditDelete?.({
                entityType: row.entity_type,
                entityId: row.entity_id,
                deletedAt: row.details?.deletedAt || row.created_at || new Date().toISOString(),
                details: row.details || {},
              });
            }
          }
        )
        .subscribe();

      return () => {
        client.removeChannel(channel);
      };
    } catch (err) {
      console.warn('Realtime subscription not available:', err);
      return () => {};
    }
  }
}
