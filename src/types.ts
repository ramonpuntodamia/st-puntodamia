import { Timestamp } from 'firebase/firestore';

export type UserRole = 'admin' | 'recepcion' | 'tecnico';

export interface UserProfile {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  role: UserRole;
}

export interface Board {
  id: string;
  name: string;
  ownerId: string;
  createdAt: Timestamp;
}

export interface Column {
  id: string;
  boardId: string;
  name: string;
  order: number;
}

export type ClosingStatus = 'reparado' | 'no_reparado' | 'nvf';

export interface Card {
  id: string;
  columnId: string;
  boardId: string;
  title: string;
  description: string;
  order: number;
  lastMessageAt?: Timestamp;
  assignedTechnicianId?: string | null;
  assignedTechnicianName?: string | null;
  tags?: string[];
  createdAt: Timestamp;
  currentStep: 'recepcion' | 'taller' | 'reparacion' | 'espera' | 'finalizada';
  finalizedAt?: Timestamp;
  isRepaired?: boolean;
  closingStatus?: ClosingStatus;
  closingComment?: string;
  returnToStep?: string;
  history?: Array<{
    step: string;
    timestamp: Timestamp;
    userId: string;
    userName: string;
    comment?: string;
  }>;
  originalPart?: {
    type: string;
    code: string;
    imei: string;
    isSellAndBuy: boolean;
    isConsign: boolean;
    isAudited: boolean;
    auditedBy?: string;
    auditedByName?: string;
    auditedAt?: Timestamp;
    registeredAt?: Timestamp;
    registeredBy?: string;
    registeredByName?: string;
  };
}

export interface InvolvedUser {
  userId: string;
  userName: string;
  role: UserRole;
  responsibility: string;
}

export interface Incident {
  id: string;
  type: 'garantia' | 'personal';
  orderNumber?: string; // Nro de orden actual (automático en garantía)
  primaryOrderNumber?: string; // Garantía de Orden (nro de orden primaria)
  involvedUsers: InvolvedUser[]; // Usuarios involucrados y sus responsabilidades
  solvingUserId?: string; // Usuario que Solucionó
  solvingUserName?: string;
  solutionComment?: string; // Caja de comentario (registro de solución)
  status: 'abierta' | 'resuelta';
  createdAt: Timestamp;
  reportedBy: string; // Quien registra la incidencia
  reportedByName: string;
  incidentUserId?: string; // Legacy field
  incidentUserName?: string; // Legacy field
}

export interface Attendance {
  id: string;
  userId: string;
  userName: string;
  date: string; // YYYY-MM-DD
  reason: string;
  justified: boolean;
  note?: string;
  createdAt: Timestamp;
}

export interface DailyTask {
  id: string;
  userId: string;
  userName: string;
  date: string; // YYYY-MM-DD
  taskType: 'BASURA' | 'TRAPO TALLER' | 'TRAPO COMEDOR' | 'ESCOBA TALLER' | 'ESCOBA COMEDOR' | 'MICROONDAS' | 'ESCALERA';
  createdAt: Timestamp;
}

export interface Message {
  id: string;
  cardId: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: Timestamp;
}

export interface UserReadStatus {
  id: string;
  userId: string;
  cardId: string;
  lastReadAt: Timestamp;
}
