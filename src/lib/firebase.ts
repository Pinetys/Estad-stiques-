import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocFromServer,
  getDocs,
  deleteDoc,
  writeBatch,
  onSnapshot,
  query,
  orderBy,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { TeamProfile, Game } from '../types';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  timestamp: string;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorInfo {
  const message = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: message,
    operationType,
    path,
    timestamp: new Date().toISOString(),
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  return errInfo;
}

/**
 * Universal timeout wrapper to guarantee Firestore calls NEVER hang indefinitely
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operationName: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout en ${operationName} (${timeoutMs}ms)`)), timeoutMs)
    ),
  ]);
}

// Initialize Firebase App
const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

// Initialize Firestore with configured database ID
export const db = firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

export const isFirebaseConfigured = Boolean(firebaseConfig.projectId && firebaseConfig.apiKey);
const QUOTA_STORAGE_KEY = 'basketstats_firestore_quota_exceeded_timestamp';
const QUOTA_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes cooldown so live games recover fast

function checkStoredQuotaExceeded(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const stored = localStorage.getItem(QUOTA_STORAGE_KEY);
    if (!stored) return false;
    const ts = Number(stored);
    if (Date.now() - ts < QUOTA_COOLDOWN_MS) {
      return true;
    }
    localStorage.removeItem(QUOTA_STORAGE_KEY);
    return false;
  } catch {
    return false;
  }
}

export let isFirestoreQuotaExceeded = checkStoredQuotaExceeded();
export let lastFirestoreErrorMessage: string | null = null;

export function markFirestoreQuotaExceeded(): void {
  isFirestoreQuotaExceeded = true;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(QUOTA_STORAGE_KEY, String(Date.now()));
    }
  } catch {}
}

export function resetFirestoreQuotaExceeded(): void {
  isFirestoreQuotaExceeded = false;
  lastFirestoreErrorMessage = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
    }
  } catch {}
}

/**
 * Test connectivity with Cloud Firestore (with 3s timeout)
 */
export async function testFirebaseConnection(): Promise<{ connected: boolean; error?: string }> {
  if (!isFirebaseConfigured) {
    return { connected: false, error: 'Firebase no configurado en firebase-applet-config.json' };
  }
  if (isFirestoreQuotaExceeded) {
    return {
      connected: false,
      error: 'Cuota diaria de Firestore alcanzada. Sincronización continua activa vía Servidor BasketStats.',
    };
  }
  try {
    const testDoc = doc(db, 'metadata', 'connection_test');
    await withTimeout(
      setDoc(testDoc, {
        lastPing: new Date().toISOString(),
        platform: 'web',
        status: 'active',
      }, { merge: true }),
      3000,
      'testFirebaseConnection'
    );
    return { connected: true };
  } catch (err: any) {
    const isQuota = err?.message?.includes('RESOURCE_EXHAUSTED') || err?.message?.includes('Quota exceeded') || err?.code === 'resource-exhausted';
    if (isQuota) {
      markFirestoreQuotaExceeded();
      console.warn('Firestore write quota reached. App is operating seamlessly on autonomous Server Sync engine.');
      return {
        connected: false,
        error: 'Cuota diaria de Firestore agotada (20.000 escrituras). Sincronización continua activa vía Servidor BasketStats.',
      };
    }
    handleFirestoreError(err, OperationType.WRITE, 'metadata/connection_test');
    return {
      connected: false,
      error: err?.message || 'Error conectando con Firestore',
    };
  }
}

/**
 * Utility to strip undefined values so Firestore never rejects the write
 */
function cleanForFirestore<T>(data: T): any {
  if (data === undefined) return null;
  return JSON.parse(JSON.stringify(data));
}

function clampStr(val: any, maxLen: number, fallback?: string): string | undefined {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  if (!s) return fallback;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampNum(val: any, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeLogoForFirestore(logo: any): string | undefined {
  if (!logo || typeof logo !== 'string') return undefined;
  // Keep URLs, emoji, preset IDs, and compact images; strip oversized base64 > 120KB
  // so combined home+away+events never exceed Firestore's 1 MiB document size limit.
  if (logo.length > 120000) {
    return undefined;
  }
  return logo;
}

const ALLOWED_FIRESTORE_TEAM_KEYS = new Set([
  'id', 'name', 'category', 'season', 'primaryColor',
  'logo', 'roster', 'createdAt', 'updatedAt',
]);

function sanitizeTeamForFirestore(team: TeamProfile): any {
  const safeLogo = sanitizeLogoForFirestore(team.logo);
  const raw = cleanForFirestore({
    id: clampStr(team.id, 128),
    name: clampStr(team.name, 120, 'Equipo')!,
    category: clampStr(team.category, 80),
    season: clampStr(team.season, 40),
    primaryColor: clampStr(team.primaryColor, 40),
    logo: safeLogo ?? (team.logo && team.logo.length > 120000 ? '🏀' : undefined),
    roster: Array.isArray(team.roster) ? team.roster.slice(0, 40) : [],
    createdAt: clampStr(team.createdAt, 64),
    updatedAt: clampStr(new Date().toISOString(), 64),
  });
  const result: Record<string, any> = {};
  for (const key of Object.keys(raw)) {
    if (ALLOWED_FIRESTORE_TEAM_KEYS.has(key) && raw[key] !== undefined) {
      result[key] = raw[key];
    }
  }
  return result;
}

/**
 * Cloud Firestore Team operations
 */
export async function syncTeamToCloud(team: TeamProfile): Promise<boolean> {
  if (!isFirebaseConfigured || !team || !team.id) return false;
  if (isFirestoreQuotaExceeded && !checkStoredQuotaExceeded()) {
    resetFirestoreQuotaExceeded();
  }
  if (isFirestoreQuotaExceeded) return false;
  try {
    const docRef = doc(db, 'teams', team.id);
    const sanitized = sanitizeTeamForFirestore(team);
    await withTimeout(setDoc(docRef, sanitized, { merge: true }), 8000, `syncTeamToCloud-${team.id}`);
    return true;
  } catch (err: any) {
    if (err?.message?.includes('RESOURCE_EXHAUSTED') || err?.message?.includes('Quota exceeded') || err?.code === 'resource-exhausted') {
      markFirestoreQuotaExceeded();
    }
    lastFirestoreErrorMessage = err?.message || 'Error guardando equipo en Firestore';
    handleFirestoreError(err, OperationType.WRITE, `teams/${team.id}`);
    return false;
  }
}

export async function deleteTeamFromCloud(teamId: string): Promise<boolean> {
  if (!isFirebaseConfigured || !teamId) return false;
  try {
    const docRef = doc(db, 'teams', teamId);
    await withTimeout(deleteDoc(docRef), 5000, `deleteTeamFromCloud-${teamId}`);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `teams/${teamId}`);
    return false;
  }
}

export async function fetchAllTeamsFromCloud(): Promise<TeamProfile[]> {
  if (!isFirebaseConfigured) return [];
  try {
    const colRef = collection(db, 'teams');
    const snap = await withTimeout(getDocs(colRef), 6000, 'fetchAllTeamsFromCloud');
    const teams: TeamProfile[] = [];
    snap.forEach(docSnap => {
      const data = docSnap.data() as TeamProfile;
      if (data && data.id && data.name) {
        teams.push(data);
      }
    });
    return teams;
  } catch (err) {
    console.warn('fetchAllTeamsFromCloud note:', err);
    return [];
  }
}

/**
 * Subscribe to Teams collection in real time
 */
export function subscribeToTeams(onUpdate: (teams: TeamProfile[]) => void): Unsubscribe {
  if (!isFirebaseConfigured) {
    return () => {};
  }
  try {
    const colRef = collection(db, 'teams');
    return onSnapshot(
      colRef,
      snapshot => {
        const teams: TeamProfile[] = [];
        snapshot.forEach(docSnap => {
          const data = docSnap.data() as TeamProfile;
          if (data && data.id && data.name) {
            teams.push(data);
          }
        });
        onUpdate(teams);
      },
      error => {
        handleFirestoreError(error, OperationType.LIST, 'teams');
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'teams');
    return () => {};
  }
}

const ALLOWED_FIRESTORE_MATCH_KEYS = new Set([
  'id', 'teamId', 'category', 'title', 'date', 'location',
  'season', 'notes', 'createdAt', 'deletedAt', 'updatedAt',
  'homeTeamName', 'awayTeamName', 'homeTeamLogo', 'awayTeamLogo',
  'homeTeamColor', 'awayTeamColor', 'homeScore', 'awayScore',
  'currentQuarter', 'currentSecondsRemaining', 'isClockRunning',
  'homeTimeouts', 'awayTimeouts', 'homeQuarterFouls', 'awayQuarterFouls',
  'shotClockSeconds', 'isShotClockRunning', 'status',
  'settings', 'players', 'awayPlayers', 'events', 'quarterScores',
]);

function sanitizeMatchForFirestore(game: Game, overrideUpdatedAt?: string): any {
  const safeStatus =
    game.status === 'setup' || game.status === 'live' || game.status === 'finished'
      ? game.status
      : 'live';

  const safeEvents = Array.isArray(game.events)
    ? game.events.slice(0, 2500)
    : [];

  const sanitizedInput = {
    ...game,
    id: clampStr(game.id, 128),
    teamId: clampStr(game.teamId, 128),
    category: clampStr(game.category, 80),
    title: clampStr(game.title, 160),
    date: clampStr(game.date, 64),
    location: clampStr(game.location, 160),
    season: clampStr((game as any).season, 40),
    notes: clampStr(game.notes, 2000),
    createdAt: clampStr((game as any).createdAt, 64),
    deletedAt: clampStr((game as any).deletedAt, 64),
    updatedAt: clampStr(overrideUpdatedAt || game.updatedAt || new Date().toISOString(), 64),
    homeTeamName: clampStr(game.homeTeamName, 120, 'Local')!,
    awayTeamName: clampStr(game.awayTeamName, 120, 'Visitante')!,
    homeTeamLogo: sanitizeLogoForFirestore(game.homeTeamLogo),
    awayTeamLogo: sanitizeLogoForFirestore(game.awayTeamLogo),
    homeTeamColor: clampStr(game.homeTeamColor, 40),
    awayTeamColor: clampStr(game.awayTeamColor, 40),
    homeScore: clampNum(game.homeScore, 0, 500, 0),
    awayScore: clampNum(game.awayScore, 0, 500, 0),
    currentQuarter: clampNum(game.currentQuarter, 1, 20, 1),
    currentSecondsRemaining: clampNum(game.currentSecondsRemaining, 0, 3600, 600),
    isClockRunning: Boolean(game.isClockRunning),
    homeTimeouts: clampNum(game.homeTimeouts, 0, 20, 2),
    awayTimeouts: clampNum(game.awayTimeouts, 0, 20, 2),
    homeQuarterFouls: clampNum(game.homeQuarterFouls, 0, 99, 0),
    awayQuarterFouls: clampNum(game.awayQuarterFouls, 0, 99, 0),
    shotClockSeconds:
      game.shotClockSeconds !== undefined && game.shotClockSeconds !== null
        ? clampNum(game.shotClockSeconds, 0, 60, 24)
        : undefined,
    isShotClockRunning:
      game.isShotClockRunning !== undefined ? Boolean(game.isShotClockRunning) : undefined,
    status: safeStatus,
    settings: game.settings && typeof game.settings === 'object' ? game.settings : undefined,
    players: Array.isArray(game.players) ? game.players.slice(0, 40) : [],
    awayPlayers: Array.isArray(game.awayPlayers) ? game.awayPlayers.slice(0, 40) : undefined,
    events: safeEvents,
    quarterScores: Array.isArray(game.quarterScores) ? game.quarterScores.slice(0, 12) : [],
  };

  const raw = cleanForFirestore(sanitizedInput);
  const result: Record<string, any> = {};
  for (const key of Object.keys(raw)) {
    if (ALLOWED_FIRESTORE_MATCH_KEYS.has(key) && raw[key] !== undefined && raw[key] !== null) {
      result[key] = raw[key];
    }
  }
  return result;
}

/**
 * Cloud Firestore Match operations
 */
export async function syncMatchToCloud(
  game: Game,
  skipActivePointer: boolean = false,
  options: { bypassQuotaCooldown?: boolean; timeoutMs?: number } = {}
): Promise<boolean> {
  if (!isFirebaseConfigured || !game || !game.id) return false;

  const isFinished = game.status === 'finished';
  if (options.bypassQuotaCooldown || isFinished) {
    if (!checkStoredQuotaExceeded() || options.bypassQuotaCooldown) {
      resetFirestoreQuotaExceeded();
    }
  } else if (isFirestoreQuotaExceeded && !checkStoredQuotaExceeded()) {
    resetFirestoreQuotaExceeded();
  }

  if (isFirestoreQuotaExceeded && !options.bypassQuotaCooldown) {
    lastFirestoreErrorMessage = 'Cuota temporal de Firestore en enfriamiento (30 min).';
    return false;
  }

  const writeTimeout = options.timeoutMs || (isFinished ? 12000 : 8000);

  try {
    const docRef = doc(db, 'matches', game.id);
    const sanitized = sanitizeMatchForFirestore(game);
    await withTimeout(setDoc(docRef, sanitized, { merge: true }), writeTimeout, `syncMatchToCloud-${game.id}`);
    lastFirestoreErrorMessage = null;

    // Only update active_match pointer for live matches on significant state changes or >=12s apart
    // to preserve Firestore write quota while keeping live discovery responsive
    if (
      !skipActivePointer &&
      game.status === 'live' &&
      ((game.events && game.events.length > 0) ||
       (game.homeScore || 0) > 0 ||
       (game.awayScore || 0) > 0 ||
       game.isClockRunning)
    ) {
      maybeUpdateActiveMatchMetadata(game).catch(() => {});
    }

    return true;
  } catch (err: any) {
    const msg = err?.message || String(err);
    lastFirestoreErrorMessage = msg;
    if (
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('Quota exceeded') ||
      err?.code === 'resource-exhausted'
    ) {
      markFirestoreQuotaExceeded();
    }
    handleFirestoreError(err, OperationType.WRITE, `matches/${game.id}`);
    return false;
  }
}

/**
 * Direct Cloud Firestore synchronization for Coach Pinety.
 * Transmits the match to the cloud 'coach_pinety_sync' collection with zero 405 errors and full cross-device accessibility.
 */
export async function syncMatchToCoachPinetyCloud(payload: any, matchId: string): Promise<boolean> {
  if (!isFirebaseConfigured || isFirestoreQuotaExceeded) return false;
  try {
    const docRef = doc(db, 'coach_pinety_sync', matchId);
    await withTimeout(
      setDoc(docRef, {
        ...payload,
        syncedAt: new Date().toISOString(),
        timestamp: Date.now(),
      }, { merge: true }),
      4000,
      `syncToCoachPinetyCloud-${matchId}`
    );
    return true;
  } catch (err: any) {
    console.warn('[CoachPinetyCloud] Error guardando en colección cloud Firestore:', err?.message);
    return false;
  }
}

export async function deleteMatchFromCloud(matchId: string): Promise<boolean> {
  if (!isFirebaseConfigured || !matchId) return false;
  try {
    const docRef = doc(db, 'matches', matchId);
    await withTimeout(deleteDoc(docRef), 5000, `deleteMatchFromCloud-${matchId}`);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `matches/${matchId}`);
    return false;
  }
}

export async function fetchAllMatchesFromCloud(): Promise<Game[]> {
  if (!isFirebaseConfigured) return [];
  try {
    const colRef = collection(db, 'matches');
    const snap = await withTimeout(getDocs(colRef), 20000, 'fetchAllMatchesFromCloud');
    const matches: Game[] = [];
    snap.forEach(docSnap => {
      const data = docSnap.data() as Game;
      if (data && data.id) {
        matches.push(data);
      }
    });
    // Sort in memory safely by updatedAt or date
    matches.sort((a, b) => {
      const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return timeB - timeA;
    });
    return matches;
  } catch (err) {
    console.warn('fetchAllMatchesFromCloud note:', err);
    return [];
  }
}

/**
 * Fetch a single match document from Cloud Firestore by ID (ideal for spectator followers)
 */
export async function fetchMatchFromCloud(matchId: string): Promise<Game | null> {
  if (!isFirebaseConfigured || !matchId) return null;
  try {
    const docRef = doc(db, 'matches', matchId);
    const snap = await withTimeout(getDoc(docRef), 12000, `fetchMatchFromCloud-${matchId}`);
    if (snap.exists()) {
      return snap.data() as Game;
    }
    return null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `matches/${matchId}`);
    return null;
  }
}

/**
 * High-performance Bulk upload using Firestore writeBatch (Never hangs, handles 100+ matches in seconds)
 */
export async function syncBulkToCloud(
  matches: Game[],
  teams: TeamProfile[] = [],
  options: { bypassQuotaCooldown?: boolean } = {}
): Promise<{ uploadedMatches: number; uploadedTeams: number; uploadedMatchIds: string[]; allCommitted: boolean }> {
  if (!isFirebaseConfigured) {
    return { uploadedMatches: 0, uploadedTeams: 0, uploadedMatchIds: [], allCommitted: false };
  }
  if (options.bypassQuotaCooldown) {
    resetFirestoreQuotaExceeded();
  } else if (isFirestoreQuotaExceeded && !checkStoredQuotaExceeded()) {
    resetFirestoreQuotaExceeded();
  }
  if (isFirestoreQuotaExceeded) {
    return { uploadedMatches: 0, uploadedTeams: 0, uploadedMatchIds: [], allCommitted: false };
  }

  let uploadedMatches = 0;
  let uploadedTeams = 0;
  const uploadedMatchIds: string[] = [];
  let allCommitted = true;

  try {
    // 1. Upload teams in a single batch (with per-item fallback if batch fails)
    if (teams && teams.length > 0) {
      const validTeams = teams.filter(t => t && t.id && t.name);
      if (validTeams.length > 0) {
        try {
          const teamBatch = writeBatch(db);
          validTeams.forEach(team => {
            const docRef = doc(db, 'teams', team.id);
            teamBatch.set(docRef, sanitizeTeamForFirestore(team), { merge: true });
          });
          await withTimeout(teamBatch.commit(), 10000, 'commitTeamBatch');
          uploadedTeams = validTeams.length;
        } catch (err) {
          console.warn('Team batch commit fallback to individual writes:', err);
          for (const team of validTeams) {
            const ok = await syncTeamToCloud(team);
            if (ok) uploadedTeams++;
            else allCommitted = false;
          }
        }
      }
    }

    // 2. Upload matches in safe chunks of 20 (with per-match fallback so 1 bad doc never blocks others)
    if (matches && matches.length > 0) {
      const validMatches = matches.filter(m => m && m.id);
      const chunkSize = 20;
      for (let i = 0; i < validMatches.length; i += chunkSize) {
        const chunk = validMatches.slice(i, i + chunkSize);
        const matchBatch = writeBatch(db);
        chunk.forEach(match => {
          const docRef = doc(db, 'matches', match.id);
          matchBatch.set(docRef, sanitizeMatchForFirestore(match, match.updatedAt || new Date().toISOString()), { merge: true });
        });
        try {
          await withTimeout(matchBatch.commit(), 12000, `commitMatchBatchChunk-${i}`);
          chunk.forEach(m => uploadedMatchIds.push(m.id));
          uploadedMatches += chunk.length;
        } catch (err) {
          console.warn(`Match batch chunk ${i} failed, falling back to individual match uploads:`, err);
          for (const match of chunk) {
            const ok = await syncMatchToCloud(match, true, { bypassQuotaCooldown: options.bypassQuotaCooldown });
            if (ok) {
              uploadedMatches++;
              uploadedMatchIds.push(match.id);
            } else {
              allCommitted = false;
            }
          }
        }
      }
    }

    // 3. Update active match pointer ONCE only if there is an active live match
    const activeCandidate = matches.find(m => m.status === 'live');
    if (activeCandidate) {
      updateActiveMatchMetadata(activeCandidate).catch(() => {});
    }

    return { uploadedMatches, uploadedTeams, uploadedMatchIds, allCommitted };
  } catch (err: any) {
    console.warn('syncBulkToCloud error or timeout:', err?.message || err);
    return { uploadedMatches, uploadedTeams, uploadedMatchIds, allCommitted: false };
  }
}

/**
 * Subscribe to Matches collection in real time across devices
 */
export function subscribeToMatches(onUpdate: (matches: Game[]) => void): Unsubscribe {
  if (!isFirebaseConfigured) {
    return () => {};
  }
  try {
    const colRef = collection(db, 'matches');
    return onSnapshot(
      colRef,
      snapshot => {
        const matches: Game[] = [];
        snapshot.forEach(docSnap => {
          const data = docSnap.data() as Game;
          if (data && data.id) {
            matches.push(data);
          }
        });
        onUpdate(matches);
      },
      error => {
        handleFirestoreError(error, OperationType.LIST, 'matches');
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'matches');
    return () => {};
  }
}

/**
 * Subscribe to a single Match document in real time (ideal for QR spectator / follower devices)
 */
export function subscribeToMatch(matchId: string, onUpdate: (match: Game | null) => void): Unsubscribe {
  if (!isFirebaseConfigured || !matchId) {
    return () => {};
  }
  try {
    const cleanId = matchId.trim();
    const docRef = doc(db, 'matches', cleanId);
    return onSnapshot(
      docRef,
      docSnap => {
        if (docSnap.exists()) {
          const data = docSnap.data() as Game;
          if (data && data.id) {
            onUpdate(data);
            return;
          }
        }
        onUpdate(null);
      },
      error => {
        handleFirestoreError(error, OperationType.GET, `matches/${cleanId}`);
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `matches/${matchId}`);
    return () => {};
  }
}

/**
 * Active Match Cross-Device Metadata
 */
export interface ActiveMatchMetadata {
  activeGameId: string;
  title?: string;
  category?: string;
  homeTeamName: string;
  awayTeamName: string;
  homeScore: number;
  awayScore: number;
  currentQuarter: number;
  currentSecondsRemaining: number;
  status: 'setup' | 'live' | 'finished';
  updatedAt: string;
}

let lastActiveMetaWriteAt = 0;
let lastActiveMetaSig = '';

async function maybeUpdateActiveMatchMetadata(game: Game): Promise<void> {
  const sig = `${game.id}_${game.homeScore ?? 0}_${game.awayScore ?? 0}_${game.currentQuarter ?? 1}_${game.status}`;
  const now = Date.now();
  if (sig === lastActiveMetaSig && now - lastActiveMetaWriteAt < 12000) {
    return;
  }
  lastActiveMetaSig = sig;
  lastActiveMetaWriteAt = now;
  await updateActiveMatchMetadata(game);
}

export async function updateActiveMatchMetadata(game: Game): Promise<void> {
  if (!isFirebaseConfigured || !game || !game.id) return;
  try {
    const docRef = doc(db, 'metadata', 'active_match');
    const meta: ActiveMatchMetadata = {
      activeGameId: clampStr(game.id, 128, game.id)!,
      title: clampStr(game.title, 160, 'Partido en Directo'),
      category: clampStr(game.category, 80, ''),
      homeTeamName: clampStr(game.homeTeamName, 120, 'Local')!,
      awayTeamName: clampStr(game.awayTeamName, 120, 'Visitante')!,
      homeScore: clampNum(game.homeScore, 0, 500, 0),
      awayScore: clampNum(game.awayScore, 0, 500, 0),
      currentQuarter: clampNum(game.currentQuarter, 1, 20, 1),
      currentSecondsRemaining: clampNum(game.currentSecondsRemaining, 0, 3600, 600),
      status: (game.status === 'setup' || game.status === 'live' || game.status === 'finished') ? game.status : 'live',
      updatedAt: new Date().toISOString(),
    };
    const sanitized = cleanForFirestore(meta);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'metadata/active_match');
  }
}

export async function fetchActiveMatchMetadataFromCloud(): Promise<ActiveMatchMetadata | null> {
  if (!isFirebaseConfigured) return null;
  try {
    const docRef = doc(db, 'metadata', 'active_match');
    const snap = await withTimeout(getDoc(docRef), 6000, 'fetchActiveMatchMetadataFromCloud');
    if (snap.exists()) {
      return snap.data() as ActiveMatchMetadata;
    }
    return null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'metadata/active_match');
    return null;
  }
}

export function subscribeToActiveMatchMetadata(onUpdate: (meta: ActiveMatchMetadata | null) => void): Unsubscribe {
  if (!isFirebaseConfigured) {
    return () => {};
  }
  try {
    const docRef = doc(db, 'metadata', 'active_match');
    return onSnapshot(
      docRef,
      docSnap => {
        if (docSnap.exists()) {
          onUpdate(docSnap.data() as ActiveMatchMetadata);
        } else {
          onUpdate(null);
        }
      },
      error => {
        handleFirestoreError(error, OperationType.GET, 'metadata/active_match');
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'metadata/active_match');
    return () => {};
  }
}

/**
 * Cloud Firestore Subscribers Synchronization (Mobile to PC Central & Vice-Versa)
 */
export async function syncSubscriberToCloud(subscriber: any): Promise<boolean> {
  if (!isFirebaseConfigured || !subscriber || !subscriber.id) return false;
  try {
    const docRef = doc(db, 'subscribers', subscriber.id);
    const sanitized = cleanForFirestore({
      ...subscriber,
      updatedAt: new Date().toISOString(),
    });
    await setDoc(docRef, sanitized, { merge: true });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `subscribers/${subscriber.id}`);
    return false;
  }
}

export async function deleteSubscriberFromCloud(subscriberId: string): Promise<boolean> {
  if (!isFirebaseConfigured || !subscriberId) return false;
  try {
    const docRef = doc(db, 'subscribers', subscriberId);
    await deleteDoc(docRef);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `subscribers/${subscriberId}`);
    return false;
  }
}

export async function fetchAllSubscribersFromCloud(): Promise<any[]> {
  if (!isFirebaseConfigured) return [];
  try {
    const colRef = collection(db, 'subscribers');
    const snap = await getDocs(colRef);
    const subscribers: any[] = [];
    snap.forEach(docSnap => {
      const data = docSnap.data();
      if (data && data.id && (data.name || data.licenseKey)) {
        subscribers.push(data);
      }
    });
    return subscribers;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'subscribers');
    return [];
  }
}

export function subscribeToSubscribers(onUpdate: (subscribers: any[]) => void): Unsubscribe {
  if (!isFirebaseConfigured) {
    return () => {};
  }
  try {
    const colRef = collection(db, 'subscribers');
    return onSnapshot(
      colRef,
      snapshot => {
        const subscribers: any[] = [];
        snapshot.forEach(docSnap => {
          const data = docSnap.data();
          if (data && data.id && (data.name || data.licenseKey)) {
            subscribers.push(data);
          }
        });
        onUpdate(subscribers);
      },
      error => {
        handleFirestoreError(error, OperationType.LIST, 'subscribers');
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'subscribers');
    return () => {};
  }
}

/**
 * Cloud Firestore Tactical Plays synchronization (permanentes por categoría)
 */
export async function syncTacticalPlayToCloud(play: any): Promise<boolean> {
  if (!isFirebaseConfigured || isFirestoreQuotaExceeded || !play || !play.id) return false;
  try {
    const docRef = doc(db, 'tactical_plays', play.id);
    const sanitized = cleanForFirestore({
      ...play,
      updatedAt: play.updatedAt || Date.now(),
    });
    await withTimeout(setDoc(docRef, sanitized, { merge: true }), 4000, `syncTacticalPlayToCloud-${play.id}`);
    return true;
  } catch (err: any) {
    if (err?.message?.includes('RESOURCE_EXHAUSTED') || err?.message?.includes('Quota exceeded')) {
      markFirestoreQuotaExceeded();
    }
    handleFirestoreError(err, OperationType.WRITE, `tactical_plays/${play.id}`);
    return false;
  }
}

export async function deleteTacticalPlayFromCloud(playId: string): Promise<boolean> {
  if (!isFirebaseConfigured || !playId) return false;
  try {
    const docRef = doc(db, 'tactical_plays', playId);
    await withTimeout(deleteDoc(docRef), 4000, `deleteTacticalPlayFromCloud-${playId}`);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tactical_plays/${playId}`);
    return false;
  }
}

export async function fetchAllTacticalPlaysFromCloud(): Promise<any[]> {
  if (!isFirebaseConfigured) return [];
  try {
    const colRef = collection(db, 'tactical_plays');
    const snap = await getDocs(colRef);
    const plays: any[] = [];
    snap.forEach(docSnap => {
      const data = docSnap.data();
      if (data && data.id && data.name) {
        plays.push(data);
      }
    });
    return plays;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'tactical_plays');
    return [];
  }
}

