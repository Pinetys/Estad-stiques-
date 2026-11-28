import { Game, TeamProfile } from '../types';
import {
  getSavedGamesFromStorage,
  saveGamesToStorage,
  mergeCloudMatches,
  isDemoGame,
  addDeletedTombstone,
  resolveFreshestMatch,
  saveSafetyBackupAsync,
} from '../utils/libraryUtils';
import { getDeviceRole } from '../utils/deviceRole';
import {
  getRegisteredTeams,
  saveRegisteredTeams,
  mergeCloudTeams,
  addDeletedTeamTombstone,
  deleteTeamProfile,
} from '../utils/teamStorage';
import {
  syncMatchToCloud,
  syncTeamToCloud,
  syncBulkToCloud,
  deleteMatchFromCloud,
  deleteTeamFromCloud,
  fetchAllMatchesFromCloud,
  fetchMatchFromCloud,
  fetchAllTeamsFromCloud,
  fetchActiveMatchMetadataFromCloud,
  isFirebaseConfigured,
  isFirestoreQuotaExceeded,
  resetFirestoreQuotaExceeded,
  lastFirestoreErrorMessage,
} from './firebase';

export interface SyncEngineStatus {
  status: 'connected' | 'syncing' | 'offline' | 'error';
  engineMode: 'dual' | 'server-only' | 'firestore-only' | 'local';
  lastSyncTime: Date | null;
  serverMatchesCount: number;
  serverTeamsCount: number;
  pendingOfflineCount: number;
  pendingCloudCount: number;
  errorMessage?: string;
  activeRemoteMatch?: Game | null;
}

type SyncListener = (status: SyncEngineStatus) => void;
type MatchUpdateListener = (updatedMatch: Game) => void;
type RemoteMatchDetectedListener = (match: Game, isNewerSession: boolean) => void;

const OFFLINE_QUEUE_KEY = 'basketstats_offline_queue_v3';
const CLOUD_PENDING_MATCH_IDS_KEY = 'basketstats_cloud_pending_match_ids_v1';

interface QueuedMutation {
  type: 'match' | 'team';
  id: string;
  data: any;
  timestamp: number;
  pendingServer?: boolean;
  pendingCloud?: boolean;
}

export interface QRGameValidationResult {
  isValid: boolean;
  game: Game | null;
  errors: string[];
}

/**
 * Validates whether incoming match data (received via QR, transfer PIN, or remote sync)
 * contains a complete and consistent player roster, valid events structure, and core metadata
 * before overwriting or merging into local state.
 * Emits detailed error logs when data is missing or corrupted.
 */
export function validateQRGameData(raw: any, context = 'QR / Remote Sync'): QRGameValidationResult {
  const errors: string[] = [];

  if (!raw || typeof raw !== 'object') {
    const errorMsg = 'El objeto de partido recibido es nulo o no es un objeto válido.';
    errors.push(errorMsg);
    return { isValid: false, game: null, errors };
  }

  // 1. Validate gameId / id with robust auto-generation fallback
  const rawId = raw.id || raw.gameId || raw.matchId;
  const gameId = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : (rawId ? String(rawId).trim() : `match-${Date.now()}`);

  // 4. Map & sanitize events safely without dropping collisions or rejecting on minor quirks
  const rawEventsList = Array.isArray(raw.events) ? raw.events : [];
  const seenEventIds = new Set<string>();
  const normalizedEvents = rawEventsList
    .filter(e => e && typeof e === 'object')
    .map((e, idx) => {
      let eventId = e.id !== undefined && e.id !== null ? String(e.id).trim() : '';
      if (!eventId) {
        eventId = `ev-${e.timestamp || Date.now()}-${idx}`;
      }
      if (seenEventIds.has(eventId)) {
        eventId = `${eventId}-${idx}`;
      }
      seenEventIds.add(eventId);

      const actionType = typeof e.actionType === 'string' && e.actionType.trim() ? e.actionType.trim() : 'ACTION';
      const resolvedGameSeconds =
        typeof e.gameSeconds === 'number' && !isNaN(e.gameSeconds)
          ? e.gameSeconds
          : (typeof e.secondsRemaining === 'number' && !isNaN(e.secondsRemaining) ? e.secondsRemaining : 600);
      const mins = Math.floor(resolvedGameSeconds / 60);
      const secs = resolvedGameSeconds % 60;
      const resolvedFormatted =
        e.gameTimeFormatted ||
        `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

      return {
        ...e,
        id: eventId,
        actionType,
        quarter: typeof e.quarter === 'number' && !isNaN(e.quarter) ? e.quarter : 1,
        gameSeconds: resolvedGameSeconds,
        secondsRemaining: resolvedGameSeconds,
        gameTimeFormatted: resolvedFormatted,
        timestamp: e.timestamp ? (Number(e.timestamp) || Date.now()) : Date.now(),
        pointsAdded: typeof e.pointsAdded === 'number' && !isNaN(e.pointsAdded) ? e.pointsAdded : 0,
        isOpponentAction: Boolean(e.isOpponentAction),
      };
    });

  // 5. Map & sanitize players
  const VALID_POSITIONS = new Set(['B', 'E', 'A', 'AP', 'P']);
  const rawPlayersList = Array.isArray(raw.players) ? raw.players : [];
  const normalizedPlayers = rawPlayersList.map((p, idx) => ({
    ...p,
    id: String(p.id ?? `p-${idx}`),
    name: String(p.name || `Jugador #${p.number ?? idx + 1}`),
    number: typeof p.number === 'number' ? p.number : (Number(p.number) || (idx + 1)),
    starter: typeof p.starter === 'boolean' ? p.starter : idx < 5,
    onCourt: Boolean(p.onCourt),
    position: VALID_POSITIONS.has(p.position) ? p.position : 'A',
    foulsCount: typeof p.foulsCount === 'number' && !isNaN(p.foulsCount)
      ? p.foulsCount
      : (typeof p.fouls === 'number' && !isNaN(p.fouls) ? p.fouls : 0),
    isFouledOut: Boolean(p.isFouledOut),
    minutesPlayedSeconds: typeof p.minutesPlayedSeconds === 'number' && !isNaN(p.minutesPlayedSeconds) ? p.minutesPlayedSeconds : 0,
    quarterSeconds: p.quarterSeconds && typeof p.quarterSeconds === 'object' ? p.quarterSeconds : {},
  }));

  const normalizedSettings = raw.settings && typeof raw.settings === 'object'
    ? {
        quarterDurationMinutes: 10,
        totalQuarters: 4,
        foulOutLimit: 5,
        bonusFoulsLimit: 5,
        soundEnabled: true,
        vibrationEnabled: true,
        assistPromptEnabled: true,
        courtMode: false,
        ...raw.settings,
      }
    : {
        quarterDurationMinutes: 10,
        totalQuarters: 4,
        foulOutLimit: 5,
        bonusFoulsLimit: 5,
        soundEnabled: true,
        vibrationEnabled: true,
        assistPromptEnabled: true,
        courtMode: false,
      };

  // 6. Build clean, type-safe Game object
  const normalizedGame: Game = {
    ...raw,
    id: gameId,
    homeTeamName: (raw.homeTeamName && String(raw.homeTeamName).trim()) || 'Local',
    awayTeamName: (raw.awayTeamName && String(raw.awayTeamName).trim()) || 'Visitante',
    homeScore: typeof raw.homeScore === 'number' && !isNaN(raw.homeScore) ? raw.homeScore : 0,
    awayScore: typeof raw.awayScore === 'number' && !isNaN(raw.awayScore) ? raw.awayScore : 0,
    currentQuarter: typeof raw.currentQuarter === 'number' && !isNaN(raw.currentQuarter) ? Math.max(1, raw.currentQuarter) : 1,
    currentSecondsRemaining: typeof raw.currentSecondsRemaining === 'number' && !isNaN(raw.currentSecondsRemaining) ? Math.max(0, raw.currentSecondsRemaining) : 600,
    isClockRunning: Boolean(raw.isClockRunning),
    homeQuarterFouls: typeof raw.homeQuarterFouls === 'number' && !isNaN(raw.homeQuarterFouls) ? raw.homeQuarterFouls : 0,
    awayQuarterFouls: typeof raw.awayQuarterFouls === 'number' && !isNaN(raw.awayQuarterFouls) ? raw.awayQuarterFouls : 0,
    homeTimeouts: typeof raw.homeTimeouts === 'number' && !isNaN(raw.homeTimeouts) ? raw.homeTimeouts : 2,
    awayTimeouts: typeof raw.awayTimeouts === 'number' && !isNaN(raw.awayTimeouts) ? raw.awayTimeouts : 2,
    status: raw.status || 'setup',
    settings: normalizedSettings,
    players: normalizedPlayers,
    events: normalizedEvents,
    quarterScores: Array.isArray(raw.quarterScores) ? raw.quarterScores : [],
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };

  return {
    isValid: true,
    game: normalizedGame,
    errors: [],
  };
}

function getOfflineQueue(): QueuedMutation[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(queue: QueuedMutation[]): void {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.warn('Could not persist offline queue:', e);
  }
}

export function getPendingCloudMatchIdsList(): string[] {
  try {
    const raw = localStorage.getItem(CLOUD_PENDING_MATCH_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePendingCloudMatchIdsList(ids: string[]): void {
  try {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    localStorage.setItem(CLOUD_PENDING_MATCH_IDS_KEY, JSON.stringify(unique));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('basketstats-cloud-pending-updated', { detail: { pendingIds: unique } }));
    }
  } catch {}
}

function markMatchCloudPending(matchId: string, pending: boolean): void {
  if (!matchId) return;
  const current = getPendingCloudMatchIdsList();
  if (pending) {
    if (!current.includes(matchId)) {
      savePendingCloudMatchIdsList([...current, matchId]);
    }
  } else if (current.includes(matchId)) {
    savePendingCloudMatchIdsList(current.filter(id => id !== matchId));
  }
}

class AutoSyncManager {
  private statusListeners: Set<SyncListener> = new Set();
  private matchUpdateListeners: Set<MatchUpdateListener> = new Set();
  private remoteMatchDetectedListeners: Set<RemoteMatchDetectedListener> = new Set();

  private isStarted = false;
  private sseEventSource: EventSource | null = null;
  private pollIntervalId: any = null;
  private isSyncing = false;
  private lastSyncTime: Date | null = null;
  private firestoreQuotaExceeded = false;
  private lastSavedGameHash: string = '';
  private debounceTimer: any = null;
  private watchedMatchId: string | null = null;
  private lastKnownServerUpdate: number = 0;
  private lastRealtimeDeliveryAt: Map<string, number> = new Map();
  private lastFirestoreMatchPushAt: number = 0;

  public currentStatus: SyncEngineStatus = {
    status: 'connected',
    engineMode: 'dual',
    lastSyncTime: null,
    serverMatchesCount: 0,
    serverTeamsCount: 0,
    pendingOfflineCount: 0,
    pendingCloudCount: getPendingCloudMatchIdsList().length,
  };

  public getPendingCloudMatchIds(): Set<string> {
    return new Set(getPendingCloudMatchIdsList());
  }

  public isMatchPendingCloud(matchId: string): boolean {
    if (!matchId) return false;
    return getPendingCloudMatchIdsList().includes(matchId);
  }

  public subscribeStatus(listener: SyncListener): () => void {
    this.statusListeners.add(listener);
    listener(this.currentStatus);
    return () => this.statusListeners.delete(listener);
  }

  public onRemoteMatchUpdate(listener: MatchUpdateListener): () => void {
    this.matchUpdateListeners.add(listener);
    return () => this.matchUpdateListeners.delete(listener);
  }

  public onRemoteMatchDetected(listener: RemoteMatchDetectedListener): () => void {
    this.remoteMatchDetectedListeners.add(listener);
    return () => this.remoteMatchDetectedListeners.delete(listener);
  }

  private notifyStatus(partial: Partial<SyncEngineStatus>) {
    this.currentStatus = { ...this.currentStatus, ...partial };
    this.statusListeners.forEach(fn => {
      try {
        fn(this.currentStatus);
      } catch (e) {
        console.error('Error in status listener:', e);
      }
    });
  }

  private isSpectatorUrlActive(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const p = new URLSearchParams(window.location.search);
      const mode = p.get('mode') || p.get('role');
      return Boolean(
        p.get('pair') ||
          p.get('code') ||
          p.get('match') ||
          p.get('matchId') ||
          p.get('id') ||
          mode === 'spectator' ||
          mode === 'monitor' ||
          mode === 'live'
      );
    } catch {
      return false;
    }
  }

  /**
   * Start the real-time background sync engine
   */
  public start(): void {
    if (this.isStarted) return;
    this.isStarted = true;

    const isSpectatorBoot = getDeviceRole() === 'spectator' || this.isSpectatorUrlActive();

    // 1. Setup SSE stream for instant real-time pushes
    this.connectSSE();

    // 2. Initial complete sync (skip full-DB scan for QR spectators who load only their target match)
    if (!isSpectatorBoot) {
      this.syncAll({ force: true });
    }

    // 3. Setup window lifecycle listeners
    window.addEventListener('online', () => {
      if (getDeviceRole() === 'spectator' && this.watchedMatchId) {
        this.checkWatchedMatchUpdate(this.watchedMatchId, { forceCloud: true });
      } else {
        this.syncAll({ force: true });
      }
      this.connectSSE();
    });

    window.addEventListener('focus', () => {
      if (getDeviceRole() === 'spectator') {
        if (this.watchedMatchId) {
          this.checkWatchedMatchUpdate(this.watchedMatchId, { forceCloud: true });
        }
        return;
      }
      this.syncAll({ force: false });
    });

    // 4. Polling fallback every 6 seconds when tab is open
    this.pollIntervalId = setInterval(() => {
      if (document.visibilityState === 'visible') {
        this.checkServerUpdates();
      }
    }, 6000);
  }

  /**
   * Connect to Server-Sent Events stream
   */
  private connectSSE(): void {
    if (typeof window === 'undefined' || !window.EventSource) return;

    try {
      if (this.sseEventSource) {
        this.sseEventSource.close();
      }

      this.sseEventSource = new EventSource('/api/sync/stream');

      this.sseEventSource.onopen = () => {
        this.notifyStatus({
          status: 'connected',
          engineMode: isFirestoreQuotaExceeded || this.firestoreQuotaExceeded ? 'server-only' : 'dual',
        });
        if (getDeviceRole() === 'spectator') {
          if (this.watchedMatchId) {
            this.checkWatchedMatchUpdate(this.watchedMatchId, { forceCloud: true });
          }
          return;
        }
        // Immediately catch up on any updates from tablet or other devices
        this.syncAll({ force: false });
      };

      this.sseEventSource.onmessage = (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (payload.type === 'match_updated' && payload.data) {
            this.handleRemoteMatchPush(payload.data);
          } else if (payload.type === 'active_match_updated' && payload.data) {
            this.handleRemoteMatchPush(payload.data);
          } else if (payload.type === 'match_deleted' && payload.data?.matchId) {
            addDeletedTombstone(payload.data.matchId);
            const remaining = getSavedGamesFromStorage().filter(g => g.id !== payload.data.matchId);
            saveGamesToStorage(remaining);
            this.notifyStatus({ lastSyncTime: new Date() });
          } else if (payload.type === 'team_updated' && payload.data) {
            this.handleRemoteTeamPush(payload.data);
          } else if (payload.type === 'team_deleted' && payload.data?.teamId) {
            addDeletedTeamTombstone(payload.data.teamId);
            const remaining = getRegisteredTeams().filter(t => t.id !== payload.data.teamId);
            saveRegisteredTeams(remaining);
            this.notifyStatus({ lastSyncTime: new Date() });
          } else if (payload.type === 'bulk_synced') {
            this.syncAll({ force: false });
          }
        } catch (err) {
          // Ignore parse errors or ping comments
        }
      };

      this.sseEventSource.onerror = () => {
        // SSE error, will reconnect automatically in background
      };
    } catch (err) {
      console.warn('Could not initialize SSE stream:', err);
    }
  }

  public setWatchedMatchId(id: string | null): void {
    this.watchedMatchId = id ? id.trim() : null;
    if (this.watchedMatchId) {
      this.checkWatchedMatchUpdate(this.watchedMatchId, { forceCloud: true });
    }
  }

  public getWatchedMatchId(): string | null {
    return this.watchedMatchId;
  }

  public notifyRealtimeMatchDelivery(matchId: string): void {
    if (!matchId) return;
    this.lastRealtimeDeliveryAt.set(matchId.trim().toLowerCase(), Date.now());
  }

  /**
   * Directly poll the tracked spectator match with dual Server + Cloud Firestore redundancy.
   * Always checks same-origin Express server (zero Firestore quota), and queries Cloud Firestore
   * on explicit refresh/mount or when the real-time onSnapshot stream hasn't delivered recently.
   */
  public async checkWatchedMatchUpdate(
    matchId?: string,
    options: { forceCloud?: boolean } = {}
  ): Promise<Game | null> {
    const targetId = matchId ? matchId.trim() : this.watchedMatchId;
    if (!targetId) return null;

    const fetchServerCandidate = async (): Promise<Game | null> => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);
        const res = await fetch(`/api/sync/match/${encodeURIComponent(targetId)}`, {
          signal: controller.signal,
          cache: 'no-store',
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          const data = await res.json();
          if (data.game) {
            const val = validateQRGameData(data.game, 'Watched Match Poll (Server)');
            if (val.isValid && val.game) return val.game;
          }
        }
      } catch {
        // Server network or offline
      }
      return null;
    };

    const lastRealtime = this.lastRealtimeDeliveryAt.get(targetId.toLowerCase()) || 0;
    const shouldQueryCloud = Boolean(options.forceCloud) || Date.now() - lastRealtime > 10000;

    const fetchCloudCandidate = async (): Promise<Game | null> => {
      if (!isFirebaseConfigured || !shouldQueryCloud) return null;
      try {
        const cloudGame = await fetchMatchFromCloud(targetId);
        if (cloudGame) {
          const val = validateQRGameData(cloudGame, 'Watched Match Poll (Cloud)');
          if (val.isValid && val.game) return val.game;
        }
      } catch {
        // Cloud offline or timeout
      }
      return null;
    };

    // Fetch Server & Cloud Firestore in parallel and pick strictly freshest state
    const [candidateServer, candidateCloud] = await Promise.all([
      fetchServerCandidate(),
      fetchCloudCandidate(),
    ]);

    let bestGame: Game | null = null;
    if (candidateServer && candidateCloud) {
      bestGame = resolveFreshestMatch(candidateServer, candidateCloud);
    } else {
      bestGame = candidateServer || candidateCloud;
    }

    if (bestGame) {
      this.handleRemoteMatchPush(bestGame);
      return bestGame;
    }
    return null;
  }

  /**
   * Fast check for server updates (with 4s timeout)
   */
  public async checkServerUpdates(): Promise<void> {
    if (this.isSyncing) return;
    try {
      const currentRole = getDeviceRole();
      const isSpectatorRole = currentRole === 'spectator';

      // 1. If following a match as spectator/monitor, actively fetch its live status
      if (this.watchedMatchId) {
        await this.checkWatchedMatchUpdate(this.watchedMatchId, { forceCloud: false });
      }

      // Spectators must NOT trigger full-database syncAll() scans every 6s
      if (isSpectatorRole) {
        return;
      }

      // Flush any pending cloud/offline mutations in background (recorder only)
      if (getOfflineQueue().length > 0 || getPendingCloudMatchIdsList().length > 0) {
        this.flushOfflineQueue().catch(() => {});
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('/api/sync/status', { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timeoutId);
      if (!res.ok) return;
      const data = await res.json();

      this.notifyStatus({
        status: 'connected',
        serverMatchesCount: data.matchesCount || 0,
        serverTeamsCount: data.teamsCount || 0,
        pendingOfflineCount: getOfflineQueue().length,
        pendingCloudCount: getPendingCloudMatchIdsList().length,
      });

      const localMatches = getSavedGamesFromStorage();
      const serverLastUpdate = Number(data.lastUpdate || 0);
      const hasNewServerRevision = serverLastUpdate > 0 && serverLastUpdate !== this.lastKnownServerUpdate;
      if (hasNewServerRevision || data.matchesCount !== localMatches.length) {
        this.lastKnownServerUpdate = serverLastUpdate;
        await this.syncAll({ force: false });
      }
    } catch {
      // Offline or timeout, safely ignored
    }
  }

  /**
   * Full bidirectional synchronization across Server and Firestore
   * Guarantees that local games are never dropped or deleted.
   */
  public async syncAll(options: { force?: boolean } = {}): Promise<{
    matches: Game[];
    teams: TeamProfile[];
    activeMatch: Game | null;
  }> {
    if (this.isSyncing && !options.force) {
      return {
        matches: getSavedGamesFromStorage(),
        teams: getRegisteredTeams(),
        activeMatch: null,
      };
    }

    this.isSyncing = true;
    this.notifyStatus({ status: 'syncing' });

    // Safety watchdog: ensure isSyncing is ALWAYS cleared after 10s max
    const watchdogTimer = setTimeout(() => {
      if (this.isSyncing) {
        console.warn('SyncAll watchdog timeout triggered (10s) - releasing lock');
        this.isSyncing = false;
        this.notifyStatus({ status: 'connected', lastSyncTime: new Date() });
      }
    }, 10000);

    try {
      const currentRole = getDeviceRole();
      const isObserverDevice = currentRole === 'spectator' || currentRole === 'monitor';

      // 1. Flush any pending offline queue items (recorder devices only)
      if (!isObserverDevice) {
        await this.flushOfflineQueue();
      }

      // 2. Fetch server database state (with 8s timeout)
      let serverMatches: Game[] = [];
      let serverTeams: TeamProfile[] = [];
      let serverActiveMatch: Game | null = null;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const serverRes = await fetch('/api/sync/all', { signal: controller.signal });
        clearTimeout(timeoutId);

        if (serverRes.ok) {
          const serverData = await serverRes.json();
          serverMatches = Array.isArray(serverData.matches) ? serverData.matches : [];
          serverTeams = Array.isArray(serverData.teams) ? serverData.teams : [];
          serverActiveMatch = serverData.activeMatch || null;

          // Propagate tombstones from server to local storage so other devices do not resurrect them!
          if (Array.isArray(serverData.deletedMatchIds)) {
            serverData.deletedMatchIds.forEach((id: string) => addDeletedTombstone(id));
          }
          if (Array.isArray(serverData.deletedTeamIds)) {
            serverData.deletedTeamIds.forEach((id: string) => addDeletedTeamTombstone(id));
          }
        }
      } catch (err) {
        console.warn('Server sync fetch error (offline or timeout):', err);
      }

      // 3. Always attempt Firestore reads (even if a previous write had a cooldown)
      let cloudMatches: Game[] = [];
      let cloudTeams: TeamProfile[] = [];

      if (isFirebaseConfigured) {
        try {
          const [fMatches, fTeams] = await Promise.all([
            fetchAllMatchesFromCloud(),
            fetchAllTeamsFromCloud(),
          ]);
          cloudMatches = fMatches;
          cloudTeams = fTeams;
          if (fMatches.length > 0 || fTeams.length > 0) {
            this.firestoreQuotaExceeded = false;
          }
        } catch (fErr: any) {
          const isQuota = fErr?.message?.includes('RESOURCE_EXHAUSTED') || fErr?.message?.includes('Quota exceeded');
          if (isQuota) {
            this.firestoreQuotaExceeded = true;
          }
          console.warn('Firestore sync note (using primary Server Sync):', fErr?.message || fErr);
        }
      }

      // 4. Merge all sources into local storage cleanly
      // Order of precedence: local storage + server DB + Firestore
      // ZERO-DATA-LOSS: every match that exists anywhere is preserved
      const allIncomingMatches = [...serverMatches, ...cloudMatches];
      const mergedMatches = mergeCloudMatches(allIncomingMatches);

      const allIncomingTeams = [...serverTeams, ...cloudTeams];
      const mergedTeams = mergeCloudTeams(allIncomingTeams);

      // Defensively back up the merged list in IndexedDB (avoids localStorage 5MB limit)
      void saveSafetyBackupAsync(mergedMatches);

      // Push missing or richer local matches/teams to Server & Firestore on forced sync (recorder devices only!)
      const isObserver = getDeviceRole() === 'spectator' || getDeviceRole() === 'monitor';
      if (options.force && !isObserver) {
        const currentLocalMatches = getSavedGamesFromStorage();
        const currentLocalTeams = getRegisteredTeams();
        const serverMatchMap = new Map(serverMatches.map(s => [s.id, s]));
        const serverTeamIds = new Set(serverTeams.map(t => t.id));
        const hasRicherOrMissingOnServer = currentLocalMatches.some(lm => {
          const sm = serverMatchMap.get(lm.id);
          if (!sm) return true;
          const lEvents = lm.events?.length || 0;
          const sEvents = sm.events?.length || 0;
          if (lEvents > sEvents) return true;
          if (lm.status === 'finished' && sm.status !== 'finished') return true;
          const lScore = (lm.homeScore || 0) + (lm.awayScore || 0);
          const sScore = (sm.homeScore || 0) + (sm.awayScore || 0);
          return lEvents === sEvents && lScore > sScore;
        });
        const hasMissingTeamsOnServer = currentLocalTeams.some(lt => !serverTeamIds.has(lt.id));

        if (hasRicherOrMissingOnServer || hasMissingTeamsOnServer) {
          this.pushBulkToServer(currentLocalMatches, currentLocalTeams).catch(() => {});
        }

        // Also ensure any finished local match missing or non-finished in Firestore gets pushed
        if (isFirebaseConfigured) {
          const cloudMatchMap = new Map(cloudMatches.map(c => [c.id, c]));
          const pendingForCloud = currentLocalMatches.filter(lm => {
            if (isDemoGame(lm)) return false;
            const cm = cloudMatchMap.get(lm.id);
            if (!cm) return lm.status === 'finished' || (lm.events?.length || 0) > 0;
            if (lm.status === 'finished' && cm.status !== 'finished') return true;
            const lEvents = lm.events?.length || 0;
            const cEvents = cm.events?.length || 0;
            if (lEvents > cEvents) return true;
            const lUpdated = lm.updatedAt ? new Date(lm.updatedAt).getTime() : 0;
            const cUpdated = cm.updatedAt ? new Date(cm.updatedAt).getTime() : 0;
            return lm.status === 'finished' && lUpdated > cUpdated + 2000;
          });

          if (pendingForCloud.length > 0) {
            pendingForCloud.forEach(m => markMatchCloudPending(m.id, true));
            syncBulkToCloud(pendingForCloud, currentLocalTeams, { bypassQuotaCooldown: true })
              .then(res => {
                (res.uploadedMatchIds || []).forEach(id => markMatchCloudPending(id, false));
                this.notifyStatus({ pendingCloudCount: getPendingCloudMatchIdsList().length });
              })
              .catch(() => {});
          }
        }
      }

      this.lastSyncTime = new Date();
      this.notifyStatus({
        status: 'connected',
        engineMode: isFirestoreQuotaExceeded || this.firestoreQuotaExceeded ? 'server-only' : 'dual',
        lastSyncTime: this.lastSyncTime,
        serverMatchesCount: Math.max(serverMatches.length, mergedMatches.length),
        serverTeamsCount: Math.max(serverTeams.length, mergedTeams.length),
        pendingOfflineCount: getOfflineQueue().length,
        pendingCloudCount: getPendingCloudMatchIdsList().length,
        activeRemoteMatch: serverActiveMatch,
      });

      return {
        matches: mergedMatches,
        teams: mergedTeams,
        activeMatch: serverActiveMatch,
      };
    } catch (err: any) {
      console.warn('Sync engine completed with local data fallback:', err);
      const localMatches = getSavedGamesFromStorage();
      const localTeams = getRegisteredTeams();
      this.lastSyncTime = new Date();
      this.notifyStatus({
        status: 'connected',
        engineMode: 'local',
        lastSyncTime: this.lastSyncTime,
        serverMatchesCount: localMatches.length,
        serverTeamsCount: localTeams.length,
        pendingOfflineCount: getOfflineQueue().length,
        activeRemoteMatch: null,
      });
      return {
        matches: localMatches,
        teams: localTeams,
        activeMatch: null,
      };
    } finally {
      clearTimeout(watchdogTimer);
      this.isSyncing = false;
    }
  }

  /**
   * Save and broadcast a match immediately to Server & Firestore
   */
  public saveAndSyncMatch(game: Game, options: { immediate?: boolean; skipLocalLibrarySave?: boolean } = {}): void {
    if (!game || !game.id || isDemoGame(game)) return;

    const stampedGame: Game = {
      ...game,
      updatedAt: game.updatedAt || new Date().toISOString(),
    };

    // 1. Immediately persist in memory cache (and defer heavy full-library disk write unless finished)
    if (!options.skipLocalLibrarySave) {
      const library = getSavedGamesFromStorage();
      const idx = library.findIndex(g => g.id === stampedGame.id);
      let updated: Game[];
      if (idx >= 0) {
        updated = [...library];
        updated[idx] = stampedGame;
      } else {
        updated = [stampedGame, ...library];
      }
      const isFinished = stampedGame.status === 'finished';
      saveGamesToStorage(updated, { defer: !isFinished, includeSafetyBackup: isFinished });
    }

    // Create structural fingerprint vs clock fingerprint
    const courtSignature = (stampedGame.players || []).filter(p => p.onCourt).map(p => p.id).sort().join(',');
    const latestEvObj = stampedGame.events?.[0];
    const latestEv = latestEvObj
      ? `${latestEvObj.id}:${latestEvObj.pointsAdded || 0}:${latestEvObj.assistedByPlayerId || ''}:${latestEvObj.shotLocation ? `${latestEvObj.shotLocation.x},${latestEvObj.shotLocation.y}` : ''}`
      : '';
    const awaySig = (stampedGame.awayPlayers || []).map(p => `${p.number}:${p.name}`).join(',');
    const shotPausedSig = !stampedGame.isClockRunning ? `_${stampedGame.shotClockSeconds ?? 24}` : '';
    const structuralSignature = `${stampedGame.id}_${stampedGame.homeScore}_${stampedGame.awayScore}_${stampedGame.events?.length || 0}_${stampedGame.currentQuarter}_${stampedGame.status}_${stampedGame.isClockRunning}_${stampedGame.homeQuarterFouls}_${stampedGame.awayQuarterFouls}_${stampedGame.homeTimeouts}_${stampedGame.awayTimeouts}_${stampedGame.homeTeamName}_${stampedGame.awayTeamName}_${courtSignature}_${latestEv}_${awaySig}${shotPausedSig}`;
    const dataHash = `${structuralSignature}_${Math.floor(stampedGame.currentSecondsRemaining || 0)}`;
    if (dataHash === this.lastSavedGameHash && !options.immediate) {
      return;
    }
    const prevStructural = this.lastSavedGameHash.split('_').slice(0, -1).join('_');
    const isStructuralUpdate = structuralSignature !== prevStructural;
    this.lastSavedGameHash = dataHash;

    // Keep local flag in sync with firebase.ts cooldown auto-expiry
    if (this.firestoreQuotaExceeded && !isFirestoreQuotaExceeded) {
      this.firestoreQuotaExceeded = false;
    }

    const executePush = async () => {
      let serverOk = false;
      let cloudOk = false;
      const now = Date.now();
      const isFinished = stampedGame.status === 'finished';
      const shouldBypassCooldown = isFinished || Boolean(options.immediate) || isStructuralUpdate;
      // Push to Firestore immediately on any structural event, pause, or finish;
      // throttle clock-only heartbeats while clock runs to every 9s (~70% Firestore quota savings),
      // while Express server still receives 2.5s live clock updates!
      const isClockOnlyFirestoreDue = now - this.lastFirestoreMatchPushAt >= 9000;
      const shouldPushFirestore = shouldBypassCooldown || isClockOnlyFirestoreDue;

      // 1. Post to Cloud Firestore (real-time cross-device sync)
      if (isFirebaseConfigured && shouldPushFirestore && (!this.firestoreQuotaExceeded || shouldBypassCooldown)) {
        try {
          cloudOk = await syncMatchToCloud(stampedGame, isFinished, {
            bypassQuotaCooldown: shouldBypassCooldown,
            timeoutMs: isFinished ? 12000 : 8000,
          });
          if (cloudOk) {
            this.lastFirestoreMatchPushAt = Date.now();
            this.firestoreQuotaExceeded = false;
            markMatchCloudPending(stampedGame.id, false);
          } else {
            this.firestoreQuotaExceeded = isFirestoreQuotaExceeded;
          }
        } catch (err: any) {
          if (err?.message?.includes('RESOURCE_EXHAUSTED') || err?.message?.includes('Quota exceeded')) {
            this.firestoreQuotaExceeded = true;
          }
        }
      }

      // 2. Post to autonomous server sync (always every 2.5s, zero Firestore quota)
      try {
        const res = await fetch('/api/sync/match', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ match: stampedGame }),
        });
        if (res.ok) {
          serverOk = true;
        }
      } catch {
        // Server unreachable, will queue
      }

      // CRITICAL: If Firestore failed while attempted (especially on finished/important updates),
      // keep it queued for Cloud retry even if local serverOk === true!
      const needsCloudRetry =
        isFirebaseConfigured &&
        shouldPushFirestore &&
        !cloudOk &&
        (isFinished || Boolean(options.immediate) || !serverOk);
      if (needsCloudRetry) {
        markMatchCloudPending(stampedGame.id, true);
        this.queueOfflineMutation('match', stampedGame.id, stampedGame, {
          pendingServer: !serverOk,
          pendingCloud: true,
        });
      } else if (!serverOk) {
        this.queueOfflineMutation('match', stampedGame.id, stampedGame, {
          pendingServer: true,
          pendingCloud: isFirebaseConfigured && shouldPushFirestore && !cloudOk,
        });
      }

      const pendingCloudCount = getPendingCloudMatchIdsList().length;
      if (serverOk || cloudOk) {
        this.notifyStatus({
          status: 'connected',
          engineMode:
            cloudOk || (!shouldPushFirestore && isFirebaseConfigured && !this.firestoreQuotaExceeded)
              ? 'dual'
              : 'server-only',
          lastSyncTime: new Date(),
          pendingOfflineCount: getOfflineQueue().length,
          pendingCloudCount,
          errorMessage:
            shouldPushFirestore && !cloudOk && isFinished
              ? lastFirestoreErrorMessage || 'Pendiente de subir a la nube'
              : undefined,
        });
      } else {
        this.notifyStatus({
          status: 'offline',
          pendingOfflineCount: getOfflineQueue().length,
          pendingCloudCount,
        });
      }
    };

    if (options.immediate || stampedGame.status === 'finished' || isStructuralUpdate) {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      executePush();
    } else {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(executePush, 300);
    }
  }

  /**
   * Immediately push a match to both Server and Firestore and await completion (used by QR modal & Acta import)
   */
  public async saveAndSyncMatchNow(game: Game): Promise<{ serverOk: boolean; cloudOk: boolean; errorMessage?: string }> {
    if (!game || !game.id || isDemoGame(game)) {
      return { serverOk: false, cloudOk: false };
    }

    const stampedGame: Game = {
      ...game,
      updatedAt: game.updatedAt || new Date().toISOString(),
    };

    // Persist locally first
    const library = getSavedGamesFromStorage();
    const idx = library.findIndex(g => g.id === stampedGame.id);
    const updated = idx >= 0
      ? library.map((g, i) => (i === idx ? stampedGame : g))
      : [stampedGame, ...library];
    saveGamesToStorage(updated);

    const pushCloud = async (): Promise<boolean> => {
      if (!isFirebaseConfigured) return false;
      try {
        resetFirestoreQuotaExceeded();
        this.firestoreQuotaExceeded = false;
        const ok = await syncMatchToCloud(stampedGame, stampedGame.status === 'finished', {
          bypassQuotaCooldown: true,
          timeoutMs: 12000,
        });
        if (ok) {
          this.lastFirestoreMatchPushAt = Date.now();
        }
        markMatchCloudPending(stampedGame.id, !ok);
        return ok;
      } catch (err: any) {
        if (err?.message?.includes('RESOURCE_EXHAUSTED') || err?.message?.includes('Quota exceeded')) {
          this.firestoreQuotaExceeded = true;
        }
        markMatchCloudPending(stampedGame.id, true);
        return false;
      }
    };

    const pushServer = async (): Promise<boolean> => {
      try {
        const res = await fetch('/api/sync/match', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ match: stampedGame }),
        });
        return res.ok;
      } catch {
        return false;
      }
    };

    const [cloudOk, serverOk] = await Promise.all([pushCloud(), pushServer()]);
    if (!cloudOk && isFirebaseConfigured) {
      this.queueOfflineMutation('match', stampedGame.id, stampedGame, {
        pendingServer: !serverOk,
        pendingCloud: true,
      });
    }
    const cloudErr = !cloudOk && isFirebaseConfigured ? (lastFirestoreErrorMessage || 'No se pudo confirmar subida a Firestore') : undefined;
    this.notifyStatus({
      status: serverOk || cloudOk ? 'connected' : 'offline',
      engineMode: cloudOk ? 'dual' : 'server-only',
      lastSyncTime: new Date(),
      pendingOfflineCount: getOfflineQueue().length,
      pendingCloudCount: getPendingCloudMatchIdsList().length,
      errorMessage: cloudErr,
    });
    return { serverOk, cloudOk, errorMessage: cloudErr };
  }

  /**
   * Save and sync a team profile
   */
  public async saveAndSyncTeam(team: TeamProfile): Promise<void> {
    if (!team || !team.id) return;

    // 1. Local update
    const currentTeams = getRegisteredTeams();
    const idx = currentTeams.findIndex(t => t.id === team.id);
    let updated: TeamProfile[];
    if (idx >= 0) {
      updated = [...currentTeams];
      updated[idx] = team;
    } else {
      updated = [...currentTeams, team];
    }
    saveRegisteredTeams(updated);

    // 2. Server push
    try {
      await fetch('/api/sync/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ team }),
      });

      if (isFirebaseConfigured && !this.firestoreQuotaExceeded) {
        syncTeamToCloud(team).catch(() => {});
      }
    } catch {
      this.queueOfflineMutation('team', team.id, team);
    }
  }

  /**
   * Delete match everywhere (local storage, tombstones, server DB and Firestore)
   */
  public async deleteMatch(gameId: string): Promise<void> {
    if (!gameId) return;
    addDeletedTombstone(gameId);
    const library = getSavedGamesFromStorage().filter(g => g.id !== gameId);
    saveGamesToStorage(library);

    // Delete from Firestore
    deleteMatchFromCloud(gameId).catch(() => {});

    // Delete from autonomous server DB
    try {
      await fetch(`/api/sync/match/${encodeURIComponent(gameId)}`, {
        method: 'DELETE',
      });
      await fetch('/api/sync/match/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchId: gameId }),
      });
    } catch {
      // offline
    }
  }

  /**
   * Delete team everywhere (local storage, tombstones, server DB and Firestore)
   */
  public async deleteTeam(teamId: string): Promise<void> {
    if (!teamId) return;
    deleteTeamProfile(teamId);
  }

  /**
   * Force full upload of all local matches and teams from this device to Server & Firestore Cloud
   * (Crucial when importing backup JSON or flusing tablet data to PC and cloud!)
   */
  public async pushAllLocalDataToServer(): Promise<{
    success: boolean;
    message: string;
    matchesCount: number;
    teamsCount: number;
  }> {
    const allMatches = getSavedGamesFromStorage();
    const allTeams = getRegisteredTeams();

    // 0. Safety backup: safeguard local state in IndexedDB (avoids 5MB localStorage limit)
    void saveSafetyBackupAsync(allMatches);
    try {
      localStorage.setItem('basketstats_teams_backup_safety', JSON.stringify(allTeams));
    } catch {}

    // 1. Push to Server API (with 8s timeout)
    try {
      await this.pushBulkToServer(allMatches, allTeams);
    } catch (sErr) {
      console.warn('Server bulk sync warning:', sErr);
    }

    // 2. Also push directly to Cloud Firestore (with bypassQuotaCooldown so finished matches & manual sync always try!)
    if (isFirebaseConfigured) {
      try {
        resetFirestoreQuotaExceeded();
        this.firestoreQuotaExceeded = false;
        const bulkRes = await syncBulkToCloud(allMatches, allTeams, { bypassQuotaCooldown: true });
        (bulkRes.uploadedMatchIds || []).forEach(id => markMatchCloudPending(id, false));
        const unuploaded = allMatches.filter(m => m && m.id && !bulkRes.uploadedMatchIds.includes(m.id));
        unuploaded.forEach(m => markMatchCloudPending(m.id, true));
        this.notifyStatus({
          engineMode: bulkRes.uploadedMatches > 0 ? 'dual' : 'server-only',
          pendingCloudCount: getPendingCloudMatchIdsList().length,
        });
      } catch (fErr) {
        console.warn('Firestore bulk sync notice:', fErr);
      }
    }

    return {
      success: true,
      message: `${allMatches.length} partidos y ${allTeams.length} equipos grabados en la nube y servidor central`,
      matchesCount: allMatches.length,
      teamsCount: allTeams.length,
    };
  }

  private async pushBulkToServer(matches: Game[], teams: TeamProfile[]): Promise<{ success: boolean; message: string }> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const res = await fetch('/api/sync/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matches, teams }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      this.notifyStatus({
        status: 'connected',
        lastSyncTime: new Date(),
        serverMatchesCount: data.matches?.length || matches.length,
      });

      return {
        success: true,
        message: data.message || `Sincronizados ${matches.length} partidos en el servidor`,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'Error al conectar con el servidor',
      };
    }
  }

  /**
   * Generate a 6-digit sync PIN code to immediately transfer match to PC or Mobile
   */
  public async generateTransferCode(game: Game): Promise<string> {
    try {
      const res = await fetch('/api/sync/create-transfer-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game }),
      });

      if (!res.ok) throw new Error('Error generando código');
      const data = await res.json();
      return data.code;
    } catch (err: any) {
      throw new Error(err.message || 'No se pudo generar código de transferencia');
    }
  }

  /**
   * Fetch match using 6-digit PIN code (cross-checked with Firestore and cross-origin suffix fallback)
   */
  public async fetchGameByTransferCode(code: string): Promise<Game> {
    const cleanCode = code.trim().toUpperCase();
    const alphaNum = cleanCode.replace(/[^A-Z0-9]/g, '');
    const numericOrSuffix = cleanCode.includes('-') ? cleanCode.split('-').pop() || alphaNum : alphaNum;

    try {
      const res = await fetch(`/api/sync/get-transfer-code/${encodeURIComponent(cleanCode)}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        const validation = validateQRGameData(data.game, `PIN Code: ${cleanCode}`);
        if (validation.isValid && validation.game) {
          let best = validation.game;
          if (isFirebaseConfigured && best.id) {
            try {
              const cloudGame = await fetchMatchFromCloud(best.id);
              if (cloudGame) {
                const cloudVal = validateQRGameData(cloudGame, `PIN Cloud Cross-Check: ${cleanCode}`);
                if (cloudVal.isValid && cloudVal.game) {
                  best = resolveFreshestMatch(best, cloudVal.game);
                }
              }
            } catch {}
          }
          return best;
        }
      }
    } catch {}

    // Cross-origin fallback (e.g. coach on ais-dev generated PIN, spectator/PC is on ais-pre):
    // 1. Check Cloud Firestore active_match pointer first (1 read)
    if (isFirebaseConfigured) {
      try {
        const activeMeta = await fetchActiveMatchMetadataFromCloud();
        if (activeMeta?.activeGameId) {
          const activeIdNorm = activeMeta.activeGameId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
          if (numericOrSuffix.length >= 3 && activeIdNorm.endsWith(numericOrSuffix)) {
            const activeCloud = await fetchMatchFromCloud(activeMeta.activeGameId);
            const val = validateQRGameData(activeCloud, `PIN Cloud Active: ${cleanCode}`);
            if (val.isValid && val.game) return val.game;
          }
        }
      } catch {}

      // 2. Direct match ID probe if user entered an ID, or search Cloud matches by ID suffix
      try {
        if (code.trim().length > 6) {
          const direct = await fetchMatchFromCloud(code.trim());
          const val = validateQRGameData(direct, `PIN Direct Cloud: ${code.trim()}`);
          if (val.isValid && val.game) return val.game;
        }
        if (numericOrSuffix.length >= 3) {
          const allCloud = await fetchAllMatchesFromCloud();
          const matched = allCloud.find(m => {
            const normId = (m.id || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
            return normId.endsWith(numericOrSuffix);
          });
          if (matched) {
            const val = validateQRGameData(matched, `PIN Suffix Cloud Match: ${cleanCode}`);
            if (val.isValid && val.game) return val.game;
          }
        }
      } catch {}
    }

    throw new Error('Código no encontrado o caducado. Comprueba el PIN o escanea el código QR.');
  }

  /**
   * Fetch match directly by match ID from server and Firestore in parallel (picks freshest)
   */
  public async fetchGameById(matchId: string): Promise<Game> {
    const cleanId = matchId.trim();

    const fetchServerById = async (): Promise<Game | null> => {
      try {
        const res = await fetch(`/api/sync/match/${encodeURIComponent(cleanId)}`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.game) {
            const validation = validateQRGameData(data.game, `FetchById Server: ${cleanId}`);
            if (validation.isValid && validation.game) return validation.game;
          }
        }
      } catch {}
      return null;
    };

    const fetchCloudById = async (): Promise<Game | null> => {
      if (!isFirebaseConfigured) return null;
      try {
        const cloudGame = await fetchMatchFromCloud(cleanId);
        if (cloudGame) {
          const validation = validateQRGameData(cloudGame, `FetchById Cloud: ${cleanId}`);
          if (validation.isValid && validation.game) return validation.game;
        }
      } catch {}
      return null;
    };

    const [serverGame, cloudGame] = await Promise.all([fetchServerById(), fetchCloudById()]);
    if (serverGame && cloudGame) {
      return resolveFreshestMatch(serverGame, cloudGame);
    }
    if (serverGame) return serverGame;
    if (cloudGame) return cloudGame;

    // 3. Try transfer code endpoint (exact match by code or match ID)
    try {
      const res = await fetch(`/api/sync/get-transfer-code/${encodeURIComponent(cleanId)}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.game) {
          const validation = validateQRGameData(data.game, `FetchById TransferCode: ${cleanId}`);
          if (validation.isValid && validation.game) return validation.game;
        }
      }
    } catch {}

    // 4. Fallback to local stored library
    const local = getSavedGamesFromStorage().find(
      g => g.id === cleanId || g.id?.toLowerCase() === cleanId.toLowerCase()
    );
    if (local) {
      const validation = validateQRGameData(local, `FetchById Local: ${cleanId}`);
      if (validation.isValid && validation.game) return validation.game;
    }

    throw new Error('Partido no encontrado');
  }

  /**
   * Fetch currently active live matches and codes broadcasting on LAN/Server
   */
  public async fetchLiveBroadcastMatches(): Promise<{
    activeMatch: Game | null;
    liveMatches: Game[];
    transferCodes: Record<string, { game: Game; createdAt: number }>;
  }> {
    try {
      const res = await fetch('/api/sync/live-matches');
      if (res.ok) {
        const data = await res.json();
        return {
          activeMatch: data.activeMatch ? (validateQRGameData(data.activeMatch, 'Active Match').game) : null,
          liveMatches: Array.isArray(data.liveMatches)
            ? data.liveMatches.map((m: any) => validateQRGameData(m, 'Live Match').game).filter(Boolean) as Game[]
            : [],
          transferCodes: data.transferCodes || {},
        };
      }
    } catch {}

    const fallbackActive = await this.fetchActiveMatch();
    return {
      activeMatch: fallbackActive,
      liveMatches: fallbackActive ? [fallbackActive] : [],
      transferCodes: {},
    };
  }

  /**
   * Fetch currently active live match from server
   */
  public async fetchActiveMatch(): Promise<Game | null> {
    try {
      const res = await fetch('/api/sync/active-match');
      if (res.ok) {
        const data = await res.json();
        if (data.activeMatch) {
          const validation = validateQRGameData(data.activeMatch, 'Fetch Active Match');
          if (validation.isValid && validation.game) return validation.game;
        }
      }
    } catch {}
    return null;
  }

  // Handling remote pushes from SSE or background polling
  private handleRemoteMatchPush(remoteMatch: Game) {
    if (!remoteMatch || isDemoGame(remoteMatch)) return;

    // Validate structure before merging into local library or firing update listeners
    const validation = validateQRGameData(remoteMatch, 'Remote Match Push');
    if (!validation.isValid || !validation.game) {
      console.warn('[syncEngine] Partido remoto descartado por fallo en validación de datos:', validation.errors);
      return;
    }

    const validatedGame = validation.game;

    // Merge into local library defensively
    try {
      mergeCloudMatches([validatedGame]);
    } catch (err) {
      console.warn('[syncEngine] Error al sincronizar con almacenamiento local (se propaga a la UI):', err);
    }

    // Notify match update listeners
    this.matchUpdateListeners.forEach(fn => {
      try {
        fn(validatedGame);
      } catch (e) {
        console.error('Error in match update listener:', e);
      }
    });

    // Check if it's a newer match that the user might want to load
    this.remoteMatchDetectedListeners.forEach(fn => {
      try {
        fn(validatedGame, true);
      } catch (e) {
        console.error('Error in remote match detected listener:', e);
      }
    });
  }

  private handleRemoteTeamPush(remoteTeam: TeamProfile) {
    if (!remoteTeam || !remoteTeam.id) return;
    mergeCloudTeams([remoteTeam]);
  }

  // Offline & Cloud retry queue helpers
  private queueOfflineMutation(
    type: 'match' | 'team',
    id: string,
    data: any,
    flags: { pendingServer?: boolean; pendingCloud?: boolean } = { pendingServer: true, pendingCloud: true }
  ) {
    const queue = getOfflineQueue();
    const existing = queue.find(item => item.type === type && item.id === id);
    const filtered = queue.filter(item => !(item.type === type && item.id === id));
    filtered.push({
      type,
      id,
      data,
      timestamp: Date.now(),
      pendingServer: flags.pendingServer ?? existing?.pendingServer ?? true,
      pendingCloud: flags.pendingCloud ?? existing?.pendingCloud ?? true,
    });
    saveOfflineQueue(filtered);
  }

  public async flushOfflineQueue(): Promise<void> {
    const queue = getOfflineQueue();
    const pendingCloudIds = getPendingCloudMatchIdsList();
    if (queue.length === 0 && pendingCloudIds.length === 0) return;

    const allSaved = getSavedGamesFromStorage();
    const savedMap = new Map(allSaved.map(g => [g.id, g]));

    const serverMatchesToSync: Game[] = [];
    const serverTeamsToSync: TeamProfile[] = [];
    const cloudMatchesToSyncMap = new Map<string, Game>();
    const cloudTeamsToSync: TeamProfile[] = [];

    queue.forEach(item => {
      if (item.type === 'match' && item.data) {
        const freshest = savedMap.get(item.id) || item.data;
        if (item.pendingServer !== false) serverMatchesToSync.push(freshest);
        if (item.pendingCloud !== false) cloudMatchesToSyncMap.set(item.id, freshest);
      }
      if (item.type === 'team' && item.data) {
        if (item.pendingServer !== false) serverTeamsToSync.push(item.data);
        if (item.pendingCloud !== false) cloudTeamsToSync.push(item.data);
      }
    });

    pendingCloudIds.forEach(id => {
      const m = savedMap.get(id);
      if (m && !cloudMatchesToSyncMap.has(id)) {
        cloudMatchesToSyncMap.set(id, m);
      }
    });

    let serverSucceeded = serverMatchesToSync.length === 0 && serverTeamsToSync.length === 0;
    if (!serverSucceeded) {
      try {
        const res = await fetch('/api/sync/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ matches: serverMatchesToSync, teams: serverTeamsToSync }),
        });
        if (res.ok) {
          serverSucceeded = true;
        }
      } catch {
        serverSucceeded = false;
      }
    }

    const cloudMatchesToSync = Array.from(cloudMatchesToSyncMap.values());
    const committedCloudIds = new Set<string>();
    let cloudTeamsCommitted = cloudTeamsToSync.length === 0;

    if (isFirebaseConfigured && (cloudMatchesToSync.length > 0 || cloudTeamsToSync.length > 0)) {
      try {
        const bulkRes = await syncBulkToCloud(cloudMatchesToSync, cloudTeamsToSync, { bypassQuotaCooldown: true });
        (bulkRes.uploadedMatchIds || []).forEach(id => {
          committedCloudIds.add(id);
          markMatchCloudPending(id, false);
        });
        cloudTeamsCommitted = bulkRes.uploadedTeams >= cloudTeamsToSync.length;
      } catch {
        // Keep pending for next retry
      }
    } else if (!isFirebaseConfigured) {
      cloudMatchesToSync.forEach(m => {
        committedCloudIds.add(m.id);
        markMatchCloudPending(m.id, false);
      });
      cloudTeamsCommitted = true;
    }

    // Retain only items that still have pending Server or pending Cloud sync
    const remainingQueue: QueuedMutation[] = [];
    queue.forEach(item => {
      const stillNeedsServer = item.pendingServer !== false && !serverSucceeded;
      const stillNeedsCloud =
        item.pendingCloud !== false &&
        isFirebaseConfigured &&
        (item.type === 'match' ? !committedCloudIds.has(item.id) : !cloudTeamsCommitted);

      if (stillNeedsServer || stillNeedsCloud) {
        remainingQueue.push({
          ...item,
          pendingServer: stillNeedsServer,
          pendingCloud: stillNeedsCloud,
        });
      }
    });

    saveOfflineQueue(remainingQueue);
    this.notifyStatus({
      pendingOfflineCount: remainingQueue.length,
      pendingCloudCount: getPendingCloudMatchIdsList().length,
    });
  }
}

export const syncEngine = new AutoSyncManager();
