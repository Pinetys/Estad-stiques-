import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Game, GameSettings, PlayEvent, Player, StatActionType, TeamProfile, PendingShot, BasketOriginType } from './types';
import {
  DEFAULT_ROSTER,
  DEFAULT_SETTINGS,
  ACTION_DEFINITIONS,
  POSITION_LABELS,
} from './data/defaultData';
import { calculatePlayerStats, formatGameTime, formatQuarterShort } from './utils/statsCalculator';
import { playSound, triggerHaptic } from './utils/soundHaptics';

// Components
import { ScoreHeader } from './components/ScoreHeader';
import { CourtFastTrack } from './components/CourtFastTrack';
import { InformativeMobileView } from './components/InformativeMobileView';
import { BoxScoreTable } from './components/BoxScoreTable';
import { ChartsAndStats } from './components/ChartsAndStats';
import { PlayByPlay } from './components/PlayByPlay';
import { SubstitutionModal, SubstitutionReturnContext } from './components/SubstitutionModal';
import { ShareExportModal } from './components/ShareExportModal';
import { TeamRosterModal } from './components/TeamRosterModal';
import { NewGameModal } from './components/NewGameModal';
import { AICoachReportModal } from './components/AICoachReportModal';
import { MatchLibraryModal } from './components/MatchLibraryModal';
import { CourtBenchMode } from './components/CourtBenchMode';
import { TeamSelectorModal } from './components/TeamSelectorModal';
import { CloudSyncBackupModal } from './components/CloudSyncBackupModal';
import { ShotChartModal } from './components/ShotChartModal';
import { OfficialMatchSheetModal } from './components/OfficialMatchSheetModal';
import { GeneralAccumulatedStatsView } from './components/GeneralAccumulatedStatsView';
import { TeamsHubView } from './components/TeamsHubView';
import { TeamStatsReportModal } from './components/TeamStatsReportModal';
import { AccessManagementModal } from './components/AccessManagementModal';
import { EmergencyRecoveryModal } from './components/EmergencyRecoveryModal';
import { TutorialModal } from './components/TutorialModal';
import { FoulResolutionModal, FoulModalData } from './components/FoulResolutionModal';
import { SubscribersModal } from './components/SubscribersModal';
import { AdminLiveMatchesModal } from './components/AdminLiveMatchesModal';
import { TacticalBoardModal } from './components/TacticalBoardModal';
import { LiveSpectatorQRModal } from './components/LiveSpectatorQRModal';
import { EditPlayEventModal } from './components/EditPlayEventModal';
import { PWAInstallModal } from './components/PWAInstallModal';
import { GameSettingsModal } from './components/GameSettingsModal';
import { useBatteryStatus } from './hooks/useBatteryStatus';
import { detectAndInitUserRole, isMasterAdmin, UserRole } from './utils/accessControl';
import {
  saveGameToLibrary,
  saveOrUpdateGameInLibrary,
  deleteGameFromLibrary,
  syncMatchesFromCloud,
  mergeCloudMatches,
  getSavedGamesFromStorage,
  saveGamesToStorage,
  recoverFinishedVaultMatchesToLibrary,
  resolveGameTeamAssignment,
  resolveFreshestMatch,
  upsertLibraryMatchSyncOnly,
  flushPendingLibraryStorageWrite,
  hydrateLibraryFromIndexedDB,
} from './utils/libraryUtils';
import { flushPendingVaultWrite, hydrateVaultFromIndexedDB } from './utils/vaultBackups';
import {
  sanitizeAndIsolateLibraryGames,
  ensureFivePlayersOnCourt,
  resolveOwningTeamForGame,
} from './utils/teamIsolation';
import {
  getRegisteredTeams,
  saveRegisteredTeams,
  getActiveTeamId,
  setActiveTeamId,
  upsertTeamProfile,
  deleteTeamProfile,
  syncTeamsFromCloud,
  mergeCloudTeams,
} from './utils/teamStorage';
import {
  isFirebaseConfigured,
  testFirebaseConnection,
  subscribeToMatches,
  subscribeToMatch,
  subscribeToTeams,
  subscribeToActiveMatchMetadata,
  syncMatchToCloud,
  updateActiveMatchMetadata,
  fetchMatchFromCloud,
  fetchAllMatchesFromCloud,
  ActiveMatchMetadata,
} from './lib/firebase';
import { syncEngine, SyncEngineStatus, validateQRGameData } from './lib/syncEngine';
import { useScreenWakeLock } from './utils/screenWakeLock';

// Icons
import {
  Users,
  Flame,
  BarChart3,
  PieChart,
  ListOrdered,
  Share2,
  Volume2,
  VolumeX,
  PlusCircle,
  Brain,
  Sparkles,
  Zap,
  ZapOff,
  Library,
  BookOpen,
  Shield,
  Cloud,
  MoreVertical,
  Activity,
  ArrowLeft,
  Play,
  X,
  AlertTriangle,
  HelpCircle,
  Crosshair,
  Crown,
  FolderKanban,
  FileText,
  Tv,
  Laptop,
  Radio,
  QrCode,
  Send,
  RefreshCw,
  Download,
  Battery,
  Settings,
  FileJson,
} from 'lucide-react';
import { DeviceRole, getDeviceRole, setDeviceRole as persistDeviceRole } from './utils/deviceRole';
import { SyncStatusBar } from './components/SyncStatusBar';
import { SyncPairingModal, SyncPairingTab } from './components/SyncPairingModal';
import { LiveMatchSpectatorView } from './components/LiveMatchSpectatorView';
import { NotificationBellButton } from './components/NotificationBellButton';
import { checkAndNotifyMatchAlerts } from './utils/notificationService';
import { PinetySyncToast } from './components/PinetySyncToast';
import { sendMatchToCoachPinety } from './utils/pinetySync';
import { CoachPinetyModal } from './components/CoachPinetyModal';

const STORAGE_KEY = 'basketstats_current_game_v3';
const CURRENT_GAME_BACKUP_KEY = 'basketstats_current_game_backup_v3';
const ACTIVE_TAB_KEY = 'basketstats_active_tab_v1';

function createInitialGame(targetTeam?: TeamProfile): Game {
  const registeredTeams = getRegisteredTeams();
  const activeId = getActiveTeamId();
  const teamToUse = targetTeam || registeredTeams.find(t => t.id === activeId) || registeredTeams[0];
  const initialRoster = teamToUse && teamToUse.roster && teamToUse.roster.length > 0 ? teamToUse.roster : DEFAULT_ROSTER;
  const isEscolaTeam = Boolean(teamToUse?.category?.toLowerCase().includes('escola') || teamToUse?.name?.toLowerCase().includes('escola'));
  const initialDuration = isEscolaTeam ? 8 : DEFAULT_SETTINGS.quarterDurationMinutes;
  const initialTotalQuarters = isEscolaTeam || initialDuration === 8 ? 6 : (DEFAULT_SETTINGS.totalQuarters || 4);

  return {
    id: `game-${Date.now()}`,
    teamId: teamToUse ? teamToUse.id : undefined,
    category: teamToUse?.category?.trim() || (isEscolaTeam ? 'Escola' : 'Senior Masculino'),
    title: 'Partido en Directo',
    date: new Date().toLocaleDateString('es-ES', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }),
    homeTeamName: teamToUse ? teamToUse.name : 'CB Triunfo',
    awayTeamName: 'Equipo Rival',
    homeTeamColor: teamToUse?.primaryColor || '#f97316',
    awayTeamColor: '#3b82f6',
    homeTeamLogo: teamToUse?.logo || '🏀',
    homeScore: 0,
    awayScore: 0,
    currentQuarter: 1,
    currentSecondsRemaining: initialDuration * 60,
    isClockRunning: false,
    homeTimeouts: 3,
    awayTimeouts: 3,
    homeQuarterFouls: 0,
    awayQuarterFouls: 0,
    status: 'setup',
    settings: {
      ...DEFAULT_SETTINGS,
      quarterDurationMinutes: initialDuration,
      totalQuarters: initialTotalQuarters,
    },
    players: initialRoster.map((p, idx) => ({
      ...p,
      starter: idx < 5,
      onCourt: idx < 5,
      minutesPlayedSeconds: 0,
      quarterSeconds: {},
      foulsCount: 0,
      isFouledOut: false,
    })),
    events: [],
    quarterScores: Array.from({ length: initialTotalQuarters }, (_, i) => ({
      quarter: i + 1,
      quarterLabel: formatQuarterShort(i + 1, initialTotalQuarters),
      home: 0,
      away: 0,
    })),
    updatedAt: new Date().toISOString(),
  };
}

function hasRecordedMatchActivity(g?: Game | null): boolean {
  if (!g || !g.id) return false;
  const initialSecs = (g.settings?.quarterDurationMinutes || 10) * 60;
  const anyMinutes = (g.players || []).some(p => (p.minutesPlayedSeconds || 0) > 0);
  return Boolean(
    g.status === 'finished' ||
    g.status === 'live' ||
    (g.events?.length || 0) > 0 ||
    (g.homeScore || 0) > 0 ||
    (g.awayScore || 0) > 0 ||
    (g.currentQuarter || 1) > 1 ||
    (typeof g.currentSecondsRemaining === 'number' && g.currentSecondsRemaining < initialSecs) ||
    anyMinutes ||
    (g.awayTeamName && g.awayTeamName !== 'Equipo Rival') ||
    (g.awayPlayers && g.awayPlayers.length > 0) ||
    Boolean(g.notes && g.notes.trim().length > 0)
  );
}

function hydrateSavedGame(parsed: any): Game | null {
  if (!parsed || typeof parsed !== 'object' || !parsed.id) return null;
  if (
    (parsed.awayTeamName || '').trim().toLowerCase().includes('cb rival') ||
    (parsed.awayTeamName || '').trim().toLowerCase().includes('cbrival')
  ) {
    parsed.awayTeamName = 'Equipo Rival';
  }
  const isEscolaMatch = Boolean(
    parsed.category?.toLowerCase()?.includes('escola') ||
    parsed.settings?.quarterDurationMinutes === 8
  );
  if (isEscolaMatch) {
    if (!parsed.settings) parsed.settings = { ...DEFAULT_SETTINGS };
    parsed.settings.quarterDurationMinutes = 8;
    parsed.settings.totalQuarters = 6;
    if (Array.isArray(parsed.quarterScores)) {
      while (parsed.quarterScores.length < 6) {
        const qNum = parsed.quarterScores.length + 1;
        parsed.quarterScores.push({
          quarter: qNum,
          quarterLabel: formatQuarterShort(qNum, 6),
          home: 0,
          away: 0,
        });
      }
    }
  }
  if (Array.isArray(parsed.players)) {
    const seenIds = new Set<string>();
    parsed.players = parsed.players
      .filter((p: Player, idx: number) => {
        const k = p.id || `p-${p.number}-${idx}`;
        if (seenIds.has(k)) return false;
        seenIds.add(k);
        return true;
      })
      .map((p: Player) => ({
        ...p,
        minutesPlayedSeconds: p.minutesPlayedSeconds || 0,
        quarterSeconds: p.quarterSeconds || {},
      }));
    parsed.players = ensureFivePlayersOnCourt(parsed.players, parsed.settings?.foulOutLimit || 5);
  }
  return {
    ...parsed,
    updatedAt: parsed.updatedAt || new Date().toISOString(),
  };
}

function hasSpectatorMatchDiff(a: Game, b: Game): boolean {
  if (
    a.homeScore !== b.homeScore ||
    a.awayScore !== b.awayScore ||
    a.currentQuarter !== b.currentQuarter ||
    a.status !== b.status ||
    Boolean(a.isClockRunning) !== Boolean(b.isClockRunning) ||
    Boolean(a.isShotClockRunning) !== Boolean(b.isShotClockRunning) ||
    (a.currentSecondsRemaining ?? 0) !== (b.currentSecondsRemaining ?? 0) ||
    (a.shotClockSeconds ?? 24) !== (b.shotClockSeconds ?? 24) ||
    (a.homeQuarterFouls ?? 0) !== (b.homeQuarterFouls ?? 0) ||
    (a.awayQuarterFouls ?? 0) !== (b.awayQuarterFouls ?? 0) ||
    (a.homeTimeouts ?? 0) !== (b.homeTimeouts ?? 0) ||
    (a.awayTimeouts ?? 0) !== (b.awayTimeouts ?? 0) ||
    (a.homeTeamName || '') !== (b.homeTeamName || '') ||
    (a.awayTeamName || '') !== (b.awayTeamName || '') ||
    (a.notes || '') !== (b.notes || '')
  ) {
    return true;
  }

  const aEvents = a.events || [];
  const bEvents = b.events || [];
  if (aEvents.length !== bEvents.length) return true;
  if (aEvents[0] && bEvents[0]) {
    if (
      aEvents[0].id !== bEvents[0].id ||
      aEvents[0].actionType !== bEvents[0].actionType ||
      (aEvents[0].pointsAdded || 0) !== (bEvents[0].pointsAdded || 0) ||
      (aEvents[0].assistedByPlayerId || '') !== (bEvents[0].assistedByPlayerId || '') ||
      (aEvents[0].shotLocation?.x ?? null) !== (bEvents[0].shotLocation?.x ?? null) ||
      (aEvents[0].shotLocation?.y ?? null) !== (bEvents[0].shotLocation?.y ?? null)
    ) {
      return true;
    }
  }

  const aPlayers = a.players || [];
  const bPlayers = b.players || [];
  if (aPlayers.length !== bPlayers.length) return true;
  for (let i = 0; i < aPlayers.length; i++) {
    const ap = aPlayers[i];
    const bp = bPlayers.find(p => p.id === ap.id) || bPlayers[i];
    if (
      !bp ||
      Boolean(ap.onCourt) !== Boolean(bp.onCourt) ||
      (ap.foulsCount || 0) !== (bp.foulsCount || 0) ||
      Boolean(ap.isFouledOut) !== Boolean(bp.isFouledOut) ||
      (ap.minutesPlayedSeconds || 0) !== (bp.minutesPlayedSeconds || 0)
    ) {
      return true;
    }
  }

  const aAway = a.awayPlayers || [];
  const bAway = b.awayPlayers || [];
  if (aAway.length !== bAway.length) return true;
  for (let i = 0; i < aAway.length; i++) {
    if (
      aAway[i].number !== bAway[i]?.number ||
      (aAway[i].name || '') !== (bAway[i]?.name || '') ||
      (aAway[i].foulsCount || 0) !== (bAway[i]?.foulsCount || 0)
    ) {
      return true;
    }
  }

  return false;
}

function shouldSpectatorAcceptUpdate(currentGame: Game, incomingGame: Game): boolean {
  if (!incomingGame || !incomingGame.id) return false;
  if (incomingGame.id.toLowerCase() !== (currentGame.id || '').toLowerCase()) {
    return true;
  }

  const isCurrentBlank = !hasRecordedMatchActivity(currentGame) && currentGame.status === 'setup';
  if (isCurrentBlank && hasRecordedMatchActivity(incomingGame)) {
    return true;
  }

  if (!hasSpectatorMatchDiff(currentGame, incomingGame)) {
    return false;
  }

  const remoteUpdated = incomingGame.updatedAt ? new Date(incomingGame.updatedAt).getTime() : 0;
  const localUpdated = currentGame.updatedAt ? new Date(currentGame.updatedAt).getTime() : 0;

  if (!remoteUpdated || !localUpdated || remoteUpdated >= localUpdated) {
    return true;
  }

  // Protect against minor cross-device clock skew when incoming state shows clear match progression
  const skewMs = localUpdated - remoteUpdated;
  const incomingEvents = incomingGame.events?.length || 0;
  const currentEvents = currentGame.events?.length || 0;
  const incomingTotal = (incomingGame.homeScore || 0) + (incomingGame.awayScore || 0);
  const currentTotal = (currentGame.homeScore || 0) + (currentGame.awayScore || 0);

  if (incomingGame.status === 'finished' && currentGame.status !== 'finished') {
    return true;
  }
  if (incomingEvents > currentEvents && (skewMs < 120000 || currentEvents === 0)) {
    return true;
  }
  if (incomingEvents === currentEvents && incomingTotal > currentTotal && skewMs < 120000) {
    return true;
  }

  return false;
}

export default function App() {
  const hadPersistedGameOnBootRef = useRef<boolean>(false);

  const [game, setGame] = useState<Game>(() => {
    try {
      const savedRaw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(CURRENT_GAME_BACKUP_KEY);
      if (savedRaw) {
        const parsed = hydrateSavedGame(JSON.parse(savedRaw));
        if (parsed) {
          hadPersistedGameOnBootRef.current = hasRecordedMatchActivity(parsed);
          // Pause running clock cleanly on unexpected page reload so time doesn't jump out of control
          parsed.isClockRunning = false;
          parsed.isShotClockRunning = false;
          // Cross-check with library safely without ever reverting local undos when local updatedAt is newer
          try {
            const libMatch = getSavedGamesFromStorage().find(g => g.id === parsed.id);
            if (libMatch) {
              const best = resolveFreshestMatch(parsed, libMatch);
              if (best === libMatch) {
                hadPersistedGameOnBootRef.current = true;
                return {
                  ...libMatch,
                  isClockRunning: false,
                  isShotClockRunning: false,
                  settings: {
                    ...libMatch.settings,
                    courtMode: Boolean(parsed.settings?.courtMode || libMatch.settings?.courtMode),
                  },
                };
              }
            }
          } catch {}
          return parsed;
        }
      }
      // Fallback: if primary storage was empty, recover any in-progress live match from library
      const liveInLibrary = getSavedGamesFromStorage().find(
        g =>
          g.status === 'live' &&
          ((g.events?.length || 0) > 0 ||
            (g.homeScore || 0) > 0 ||
            (g.awayScore || 0) > 0 ||
            (g.currentQuarter || 1) > 1 ||
            (g.players || []).some(p => (p.minutesPlayedSeconds || 0) > 0))
      );
      if (liveInLibrary) {
        hadPersistedGameOnBootRef.current = true;
        return { ...liveInLibrary, isClockRunning: false, isShotClockRunning: false };
      }
    } catch {
      // Fallback
    }
    return createInitialGame();
  });

  const [activeTab, setActiveTabState] = useState<'teams' | 'live' | 'stats' | 'charts' | 'playbyplay' | 'scout'>(() => {
    try {
      const storedTab = sessionStorage.getItem(ACTIVE_TAB_KEY) || localStorage.getItem(ACTIVE_TAB_KEY);
      if (storedTab && ['teams', 'live', 'stats', 'charts', 'playbyplay', 'scout'].includes(storedTab)) {
        return storedTab as any;
      }
      const savedRaw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(CURRENT_GAME_BACKUP_KEY);
      if (savedRaw) {
        const p = hydrateSavedGame(JSON.parse(savedRaw));
        if (p && p.status === 'live' && hasRecordedMatchActivity(p)) {
          return 'live';
        }
      }
    } catch {}
    return 'teams';
  });

  const setActiveTab = useCallback((tab: 'teams' | 'live' | 'stats' | 'charts' | 'playbyplay' | 'scout') => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem(ACTIVE_TAB_KEY, tab);
      localStorage.setItem(ACTIVE_TAB_KEY, tab);
    } catch {}
  }, []);
  const [statsSubMode, setStatsSubMode] = useState<'match' | 'accumulated'>('match');
  const [libraryGames, setLibraryGames] = useState<Game[]>(() => getSavedGamesFromStorage());
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [isSyncingWithPinety, setIsSyncingWithPinety] = useState(false);

  // Multi-Team Management
  const [teams, setTeams] = useState<TeamProfile[]>(() => getRegisteredTeams());
  const [activeTeamId, setActiveTeamIdState] = useState<string>(() => getActiveTeamId());
  const [showTeamModal, setShowTeamModal] = useState(false);
  const [showCloudBackupModal, setShowCloudBackupModal] = useState(false);
  const [showCoachPinetyModal, setShowCoachPinetyModal] = useState(false);
  const [pinetyModalGame, setPinetyModalGame] = useState<Game>(game);
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [showAccessModal, setShowAccessModal] = useState(false);
  const [showTutorialModal, setShowTutorialModal] = useState<boolean>(() => {
    try {
      const seen = localStorage.getItem('basketstats_has_seen_tutorial');
      return !seen;
    } catch {
      return false;
    }
  });
  const [currentUserRole, setCurrentUserRole] = useState<UserRole>(() => detectAndInitUserRole());
  const currentUser = {
    role: currentUserRole,
    isMasterAdmin: isMasterAdmin(currentUserRole),
  };
  const [isEditingFinishedGame, setIsEditingFinishedGame] = useState(false);

  // Device Role: 'recorder' (Anotador en pista) vs 'monitor' (Recepción / Live Board en PC) vs 'spectator' (Seguidor)
  const [deviceRole, setDeviceRoleState] = useState<DeviceRole>(() => {
    if (typeof window !== 'undefined') {
      try {
        const p = new URLSearchParams(window.location.search);
        const mode = p.get('mode') || p.get('role');
        if (
          mode === 'spectator' ||
          mode === 'monitor' ||
          mode === 'live' ||
          p.get('pair') ||
          p.get('code') ||
          p.get('match') ||
          p.get('matchId') ||
          p.get('id')
        ) {
          return 'spectator';
        }
      } catch {}
    }
    return getDeviceRole();
  });
  const deviceRoleRef = useRef<DeviceRole>(deviceRole);
  useEffect(() => {
    deviceRoleRef.current = deviceRole;
  }, [deviceRole]);
  const gameRef = useRef<Game>(game);
  gameRef.current = game;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [showSyncPairingModal, setShowSyncPairingModal] = useState<boolean>(false);
  const [syncPairingInitialTab, setSyncPairingInitialTab] = useState<SyncPairingTab>('emit');
  const openSyncPairingModal = (tab: SyncPairingTab = 'emit') => {
    setSyncPairingInitialTab(tab);
    setShowSyncPairingModal(true);
  };

  // Recover any previously closed/finished matches stranded only in the recovery vault
  // and keep libraryGames state synced in real time when any component saves or closes a game.
  useEffect(() => {
    let isCancelled = false;
    try {
      const recovered = recoverFinishedVaultMatchesToLibrary();
      const currentTeams = getRegisteredTeams();
      const { sanitized, changed } = sanitizeAndIsolateLibraryGames(recovered, currentTeams);
      if (changed) {
        saveGamesToStorage(sanitized);
      }
      setLibraryGames(sanitized);
    } catch {}

    // Hydrate full match history & vault snapshots from IndexedDB asynchronously on boot
    Promise.all([hydrateLibraryFromIndexedDB(), hydrateVaultFromIndexedDB()])
      .then(() => {
        if (isCancelled) return;
        const recovered = recoverFinishedVaultMatchesToLibrary();
        const currentTeams = getRegisteredTeams();
        const { sanitized, changed } = sanitizeAndIsolateLibraryGames(recovered, currentTeams);
        if (changed) {
          saveGamesToStorage(sanitized);
        }
        setLibraryGames(sanitized);
      })
      .catch(() => {});

    const handleLibraryUpdated = (e?: Event) => {
      const customEvent = e as CustomEvent<{ savedGame?: Game }> | undefined;
      const savedGame = customEvent?.detail?.savedGame;
      // Avoid forcing full App re-render with 80+ library array on every live basket while on court tab
      if (activeTabRef.current === 'live' && savedGame && savedGame.status !== 'finished') {
        return;
      }
      setLibraryGames(getSavedGamesFromStorage());
      setTeams(getRegisteredTeams());
    };
    window.addEventListener('basketstats-library-updated', handleLibraryUpdated);
    return () => {
      isCancelled = true;
      window.removeEventListener('basketstats-library-updated', handleLibraryUpdated);
    };
  }, []);

  useEffect(() => {
    const handleOpenPinetyModal = (e: any) => {
      const customGame = e?.detail?.game || gameRef.current;
      setPinetyModalGame(customGame);
      setShowCoachPinetyModal(true);
    };
    window.addEventListener('open-coach-pinety-modal', handleOpenPinetyModal);
    return () => window.removeEventListener('open-coach-pinety-modal', handleOpenPinetyModal);
  }, []);

  // Battery & Visual Refresh Rate Controller (100ms vs 1s)
  const batteryInfo = useBatteryStatus();
  const isBatterySaverActive = Boolean(
    game.settings.batterySaverRefreshRate ||
    (batteryInfo.isLowBattery && game.settings.lowBatteryAutoSaver !== false)
  );
  const clockRefreshIntervalMs = isBatterySaverActive ? 1000 : 100;

  const handleToggleBatterySaver = () => {
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);
    handleUpdateGame(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        batterySaverRefreshRate: !prev.settings.batterySaverRefreshRate,
      },
    }));
  };

  // Central High-Precision Monotonic Game Clock Engine
  // Locks to Date.now() real atomic time: never drifts, never freezes, and never slows down
  const clockSessionRef = useRef<{
    startRealTime: number;
    startMatchSeconds: number;
    startShotSeconds: number;
    lastRecordedMatchSeconds: number;
  } | null>(null);

  useEffect(() => {
    if (!game.isClockRunning || game.status !== 'live' || deviceRole === 'spectator' || deviceRole === 'monitor') {
      clockSessionRef.current = null;
      return;
    }

    // Initialize anchor to the current clock seconds
    clockSessionRef.current = {
      startRealTime: Date.now(),
      startMatchSeconds: game.currentSecondsRemaining,
      startShotSeconds: game.shotClockSeconds ?? 24,
      lastRecordedMatchSeconds: game.currentSecondsRemaining,
    };

    // Ultra-precise 100ms precision loop comparing against real atomic clock (Date.now())
    const intervalId = setInterval(() => {
      if (!clockSessionRef.current) return;

      const now = Date.now();
      const elapsedTotalSeconds = Math.max(0, Math.floor((now - clockSessionRef.current.startRealTime) / 1000));
      const expectedMatchSeconds = Math.max(0, clockSessionRef.current.startMatchSeconds - elapsedTotalSeconds);

      // Only dispatch state update when a new whole second has passed
      if (expectedMatchSeconds !== clockSessionRef.current.lastRecordedMatchSeconds) {
        const deltaSeconds = Math.max(1, clockSessionRef.current.lastRecordedMatchSeconds - expectedMatchSeconds);
        clockSessionRef.current.lastRecordedMatchSeconds = expectedMatchSeconds;

        setGame(prev => {
          if (!prev.isClockRunning) return prev;

          // Check if currentSecondsRemaining was manually changed externally (e.g. +10s / -10s or edit clock)
          const expectedPreviousSecs = expectedMatchSeconds + deltaSeconds;
          if (prev.currentSecondsRemaining !== expectedPreviousSecs) {
            // An external manual clock adjustment occurred!
            // Re-anchor to the new manual value smoothly so we NEVER freeze or lose seconds
            const newAnchor = prev.currentSecondsRemaining;
            if (clockSessionRef.current) {
              clockSessionRef.current.startRealTime = Date.now();
              clockSessionRef.current.startMatchSeconds = newAnchor;
              clockSessionRef.current.lastRecordedMatchSeconds = newAnchor;
            }
            return prev;
          }

          const isQuarterEnding = expectedMatchSeconds <= 0;
          if (isQuarterEnding && prev.currentSecondsRemaining > 0) {
            playSound('buzzer', prev.settings.soundEnabled);
            triggerHaptic('warning', prev.settings.vibrationEnabled);
          }

          const nextClockRunning = !isQuarterEnding;
          const currentQ = prev.currentQuarter;

          // Shot clock countdown strictly synchronized with real elapsed deltaSeconds
          const currentShotSecs = prev.shotClockSeconds ?? 24;
          const isShotActive = (prev.isShotClockRunning ?? true) && nextClockRunning;
          let nextShotSecs = currentShotSecs;
          let nextShotRunning = prev.isShotClockRunning ?? true;

          if (isShotActive && currentShotSecs > 0) {
            const rawShot = Math.max(0, currentShotSecs - deltaSeconds);
            if (rawShot <= 0 && currentShotSecs > 0) {
              nextShotSecs = 0;
              nextShotRunning = false;
              playSound('buzzer', prev.settings.soundEnabled);
              triggerHaptic('warning', prev.settings.vibrationEnabled);
            } else {
              nextShotSecs = rawShot;
            }
          } else if (!nextClockRunning) {
            nextShotRunning = false;
          }

          // Automatically increment minutes played and consecutive stint seconds for on-court players
          const updatedPlayers = prev.players.map(player => {
            if (player.onCourt) {
              const currentTotal = player.minutesPlayedSeconds || 0;
              const currentStint = player.currentStintSeconds ?? currentTotal;
              const currentQSeconds = (player.quarterSeconds && player.quarterSeconds[currentQ]) || 0;
              return {
                ...player,
                minutesPlayedSeconds: currentTotal + deltaSeconds,
                currentStintSeconds: currentStint + deltaSeconds,
                quarterSeconds: {
                  ...(player.quarterSeconds || {}),
                  [currentQ]: currentQSeconds + deltaSeconds,
                },
              };
            }
            return {
              ...player,
              currentStintSeconds: 0,
            };
          });

          return {
            ...prev,
            currentSecondsRemaining: expectedMatchSeconds,
            isClockRunning: nextClockRunning,
            shotClockSeconds: nextShotSecs,
            isShotClockRunning: nextClockRunning ? nextShotRunning : false,
            players: updatedPlayers,
            updatedAt: new Date().toISOString(),
          };
        });
      }
    }, clockRefreshIntervalMs);

    return () => {
      clearInterval(intervalId);
    };
  }, [game.isClockRunning, game.status, clockRefreshIntervalMs, deviceRole]);

  // Check and dispatch Service Worker push notifications for crucial live match events (clutch final 2 mins, overtime, etc.)
  useEffect(() => {
    checkAndNotifyMatchAlerts(game);
  }, [game.homeScore, game.awayScore, game.currentQuarter, game.status]);

  // Cloud & Autonomous Server Sync State (real-time sync between Tablet, Mobile and PC)
  const isRemoteSyncInProgressRef = useRef(false);
  const lastSyncedHashRef = useRef('');

  const [cloudSyncState, setCloudSyncState] = useState<{
    status: 'connected' | 'syncing' | 'offline' | 'error';
    lastSyncTime?: Date;
    errorMessage?: string;
  }>({
    status: 'syncing',
  });
  const [activeCloudMatchNotice, setActiveCloudMatchNotice] = useState<ActiveMatchMetadata | null>(null);
  const [watchedMatchId, setWatchedMatchIdState] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const p = new URLSearchParams(window.location.search);
      return p.get('match') || p.get('matchId') || p.get('id') || null;
    } catch {
      return null;
    }
  });
  const [isSpectatorConnecting, setIsSpectatorConnecting] = useState<boolean>(() => {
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
  });
  const [spectatorConnectionError, setSpectatorConnectionError] = useState<string | null>(null);

  const handleExitSpectator = useCallback(() => {
    setWatchedMatchIdState(null);
    syncEngine.setWatchedMatchId(null);
    deviceRoleRef.current = 'recorder';
    setDeviceRoleState('recorder');
    persistDeviceRole('recorder');
    setSpectatorConnectionError(null);
    setIsSpectatorConnecting(false);
    try {
      const url = new URL(window.location.href);
      ['mode', 'role', 'pair', 'code', 'match', 'matchId', 'id', 'preview'].forEach(k => {
        url.searchParams.delete(k);
      });
      const nextSearch = url.searchParams.toString();
      window.history.replaceState({}, '', `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`);
    } catch {}
    setActiveTab('teams');
    syncEngine.syncAll({ force: false }).catch(() => {});
  }, [setActiveTab]);

  const handleConnectSpectator = useCallback(async (pairCode?: string | null, matchId?: string | null) => {
    setIsSpectatorConnecting(true);
    setSpectatorConnectionError(null);

    const normalizedPair = pairCode?.trim() || null;
    const normalizedMatchId = matchId?.trim() || null;
    const isExplicitTarget = Boolean(normalizedPair || normalizedMatchId);

    if (normalizedMatchId) {
      setWatchedMatchIdState(normalizedMatchId);
      syncEngine.setWatchedMatchId(normalizedMatchId);
    }

    const applyLoadedGame = (candidate: any, source: string): boolean => {
      if (!candidate) return false;
      const validation = validateQRGameData(candidate, `QR Loader (${source})`);
      if (!validation.isValid || !validation.game) {
        console.error(`[App] ❌ Fallo al validar partido desde QR (${source}):`, validation.errors);
        setSpectatorConnectionError(`Datos del partido incompletos o corruptos: ${validation.errors.join('; ')}`);
        return false;
      }

      const validGame = validation.game;
      syncEngine.notifyRealtimeMatchDelivery(validGame.id);

      // Protect current local game if user was recording another match
      setGame(prev => {
        if (prev && prev.id && prev.id !== validGame.id && (prev.events.length > 0 || prev.homeScore > 0 || prev.awayScore > 0)) {
          console.info(`[App] Resguardando partido previo en biblioteca local: ${prev.id}`);
          saveGameToLibrary(prev);
        }
        return validGame;
      });

      // Persist loaded game locally only (spectator devices must never write back to cloud/server)
      let isPreviewTab = false;
      try {
        isPreviewTab = new URLSearchParams(window.location.search).get('preview') === '1';
      } catch {}
      if (!isPreviewTab) {
        upsertLibraryMatchSyncOnly(validGame);
        setLibraryGames(getSavedGamesFromStorage());
      }

      // Set reactive + syncEngine watched match ID for real-time single-document tracking
      setWatchedMatchIdState(validGame.id);
      syncEngine.setWatchedMatchId(validGame.id);

      isRemoteSyncInProgressRef.current = true;
      deviceRoleRef.current = 'spectator';
      setDeviceRoleState('spectator');
      if (!isPreviewTab) {
        persistDeviceRole('spectator');
      }
      setActiveTab('live');
      setIsSpectatorConnecting(false);
      return true;
    };

    // When QR provides both PIN and matchId (or either), query remote sources cleanly (fetchGameById already races server + Firestore)
    const candidates: Game[] = [];
    const collectValid = (raw: any, label: string) => {
      if (!raw) return;
      const val = validateQRGameData(raw, label);
      if (val.isValid && val.game) {
        candidates.push(val.game);
      }
    };

    await Promise.all([
      normalizedPair
        ? syncEngine.fetchGameByTransferCode(normalizedPair).then(g => collectValid(g, `PIN: ${normalizedPair}`)).catch(() => {})
        : Promise.resolve(),
      normalizedMatchId
        ? syncEngine.fetchGameById(normalizedMatchId).then(g => collectValid(g, `ID: ${normalizedMatchId}`)).catch(() => {})
        : Promise.resolve(),
    ]);

    if (candidates.length > 0) {
      let freshest = candidates[0];
      for (let i = 1; i < candidates.length; i++) {
        freshest = resolveFreshestMatch(freshest, candidates[i]);
      }
      if (applyLoadedGame(freshest, 'Freshest Remote Source')) return;
    }

    // 4. Try from local library
    if (normalizedMatchId) {
      const cleanMatchId = normalizedMatchId.toLowerCase();
      const local = getSavedGamesFromStorage().find(
        m => m.id?.toLowerCase() === cleanMatchId || (m as any).gameId?.toLowerCase() === cleanMatchId
      );
      if (local && applyLoadedGame(local, `Local Storage: ${normalizedMatchId}`)) return;
    }

    // If user requested a specific PIN or matchId and none of steps 1-4 matched, fail cleanly
    if (isExplicitTarget) {
      setIsSpectatorConnecting(false);
      setSpectatorConnectionError('No se encontró el partido solicitado. Verifica el PIN o el enlace.');
      return;
    }

    // 5. No explicit target: auto-discover active match from server or Cloud Firestore
    try {
      const activeMatch = await syncEngine.fetchActiveMatch();
      if (applyLoadedGame(activeMatch, 'Server Active Match')) return;
    } catch {}

    try {
      const cloudMatches = await fetchAllMatchesFromCloud();
      const live =
        cloudMatches.find(m => m.status === 'live') ||
        cloudMatches.find(m => (m.events?.length || 0) > 0 || (m.homeScore || 0) > 0 || (m.awayScore || 0) > 0) ||
        cloudMatches[0];
      if (applyLoadedGame(live, 'Firestore Live Match')) return;
    } catch {}

    // 6. Local fallback if live/active game exists on this device
    const localCandidate = getSavedGamesFromStorage().find(
      m => m.status === 'live' && ((m.events?.length || 0) > 0 || (m.homeScore || 0) > 0 || (m.awayScore || 0) > 0)
    );
    if (localCandidate && applyLoadedGame(localCandidate, 'Local Active Match')) return;

    setIsSpectatorConnecting(false);
    setSpectatorConnectionError('No se pudo encontrar ningún partido en directo. Introduce un código PIN o verifica la conexión.');
  }, [setActiveTab]);

  // Initialize and run the Unified Sync Engine (SSE streaming + server sync + firestore fallback)
  useEffect(() => {
    // 1. Start engine
    syncEngine.start();

    let isBootSpectator = false;

    // Check URL parameters for instant pairing or monitor mode
    try {
      const params = new URLSearchParams(window.location.search);
      const pairCode = params.get('pair') || params.get('code');
      const matchId = params.get('match') || params.get('matchId') || params.get('id');
      const urlMode = params.get('mode') || params.get('role');
      const isPreview = params.get('preview') === '1';
      const storedRole = deviceRoleRef.current || getDeviceRole();

      isBootSpectator = Boolean(
        urlMode === 'spectator' ||
          urlMode === 'monitor' ||
          urlMode === 'live' ||
          pairCode ||
          matchId ||
          storedRole === 'spectator' ||
          storedRole === 'monitor'
      );

      if (urlMode === 'spectator' || urlMode === 'monitor' || urlMode === 'live' || pairCode || matchId) {
        deviceRoleRef.current = 'spectator';
        setDeviceRoleState('spectator');
        if (!isPreview) {
          persistDeviceRole('spectator');
        }
      }

      if (isBootSpectator) {
        handleConnectSpectator(pairCode, matchId);
      }
    } catch (e) {
      console.warn('URL pair check error:', e);
    }

    // 2. Subscribe to sync status
    const unsubStatus = syncEngine.subscribeStatus(st => {
      setCloudSyncState({
        status: st.status,
        lastSyncTime: st.lastSyncTime || undefined,
        errorMessage: st.errorMessage,
      });
    });

    // 3. Listen to remote match real-time events (from tablet to phone/PC)
    const unsubMatchUpdate = syncEngine.onRemoteMatchUpdate(remoteGame => {
      const validation = validateQRGameData(remoteGame, 'Remote Push in App');
      if (!validation.isValid || !validation.game) {
        console.warn('[App] Evento de actualización remota descartado por validación:', validation.errors);
        return;
      }
      const validRemote = validation.game;
      setLibraryGames(getSavedGamesFromStorage());

      setGame(currentGame => {
        const currentRole = deviceRoleRef.current || getDeviceRole();
        const watchedId = syncEngine.getWatchedMatchId();
        const isWatchedMatch = Boolean(watchedId && (watchedId === validRemote.id || watchedId.toLowerCase() === validRemote.id?.toLowerCase()));
        const isMatch =
          validRemote.id === currentGame.id ||
          validRemote.id?.toLowerCase() === currentGame.id?.toLowerCase() ||
          (validRemote as any).gameId === currentGame.id ||
          ((currentRole === 'spectator' || currentRole === 'monitor') && isWatchedMatch);

        if (isMatch) {
          const remoteUpdated = validRemote.updatedAt ? new Date(validRemote.updatedAt).getTime() : 0;
          const localUpdated = currentGame.updatedAt ? new Date(currentGame.updatedAt).getTime() : 0;
          const remoteEventsCount = validRemote.events?.length || 0;
          const localEventsCount = currentGame.events?.length || 0;
          const hasScoreDiff = validRemote.homeScore !== currentGame.homeScore || validRemote.awayScore !== currentGame.awayScore;
          const hasQuarterDiff = validRemote.currentQuarter !== currentGame.currentQuarter;
          const hasStatusDiff = validRemote.status !== currentGame.status;
          const hasClockDiff = Math.abs((validRemote.currentSecondsRemaining ?? 0) - (currentGame.currentSecondsRemaining ?? 0)) > 1 || validRemote.isClockRunning !== currentGame.isClockRunning;
          const hasFoulsDiff = validRemote.homeQuarterFouls !== currentGame.homeQuarterFouls || validRemote.awayQuarterFouls !== currentGame.awayQuarterFouls;

          // On recorder device, local live match state is authoritative:
          // Never overwrite with stale or equal cloud/server snapshots!
          if (currentRole === 'recorder') {
            if (localEventsCount > remoteEventsCount) {
              return currentGame;
            }
            const localScore = (currentGame.homeScore || 0) + (currentGame.awayScore || 0);
            const remoteScore = (validRemote.homeScore || 0) + (validRemote.awayScore || 0);
            const shouldAcceptOnRecorder =
              (remoteEventsCount > localEventsCount && remoteUpdated > localUpdated) ||
              (validRemote.status === 'finished' && currentGame.status !== 'finished' && remoteEventsCount >= localEventsCount && (!localUpdated || remoteUpdated >= localUpdated)) ||
              (localEventsCount === 0 && localScore === 0 && currentGame.status === 'setup' && remoteEventsCount > 0);
            if (!shouldAcceptOnRecorder) {
              return currentGame;
            }
            isRemoteSyncInProgressRef.current = true;
            return {
              ...validRemote,
              settings: {
                ...validRemote.settings,
                courtMode: Boolean(currentGame.settings?.courtMode || validRemote.settings?.courtMode),
              },
            };
          }

          // Spectators, monitors and watched devices: accept via clock-skew-resilient diff check
          if (currentRole === 'spectator' || currentRole === 'monitor' || isWatchedMatch) {
            syncEngine.notifyRealtimeMatchDelivery(validRemote.id);
            if (currentRole === 'spectator' || currentRole === 'monitor') {
              setIsSpectatorConnecting(false);
              setSpectatorConnectionError(null);
              setWatchedMatchIdState(prevId => prevId || validRemote.id);
            }
            if (!shouldSpectatorAcceptUpdate(currentGame, validRemote)) {
              return currentGame;
            }
            isRemoteSyncInProgressRef.current = true;
            return validRemote;
          }

          if (
            remoteEventsCount > localEventsCount ||
            hasScoreDiff ||
            hasQuarterDiff ||
            hasStatusDiff ||
            hasClockDiff ||
            hasFoulsDiff ||
            remoteUpdated >= localUpdated ||
            localEventsCount === 0
          ) {
            isRemoteSyncInProgressRef.current = true;
            return validRemote;
          }
        }
        return currentGame;
      });
    });

    // 4. Listen to newly detected remote match sessions (recorder devices only)
    const unsubMatchDetected = !isBootSpectator
      ? syncEngine.onRemoteMatchDetected((remoteGame) => {
          setLibraryGames(getSavedGamesFromStorage());

          // Only auto-load a detected remote match if this device had NO persisted/configured game in progress
          setGame(currentGame => {
            const isBlankPlaceholder =
              !hadPersistedGameOnBootRef.current &&
              currentGame.events.length === 0 &&
              currentGame.homeScore === 0 &&
              currentGame.awayScore === 0 &&
              !currentGame.isClockRunning &&
              currentGame.status === 'setup' &&
              (currentGame.awayTeamName === 'Equipo Rival' || !currentGame.awayTeamName);

            if (isBlankPlaceholder && (remoteGame.events?.length > 0 || remoteGame.homeScore > 0 || remoteGame.awayScore > 0)) {
              isRemoteSyncInProgressRef.current = true;
              return remoteGame;
            }
            return currentGame;
          });

          // Show notice banner if it's a different game with active content
          setGame(currentGame => {
            if (remoteGame.id !== currentGame.id && (remoteGame.events?.length > 0 || remoteGame.status === 'live')) {
              setActiveCloudMatchNotice({
                activeGameId: remoteGame.id,
                homeTeamName: remoteGame.homeTeamName || 'Local',
                awayTeamName: remoteGame.awayTeamName || 'Visitante',
                homeScore: remoteGame.homeScore || 0,
                awayScore: remoteGame.awayScore || 0,
                currentQuarter: remoteGame.currentQuarter || 1,
                currentSecondsRemaining: remoteGame.currentSecondsRemaining || 600,
                status: remoteGame.status,
                updatedAt: remoteGame.updatedAt || new Date().toISOString(),
              });
            }
            return currentGame;
          });
        })
      : () => {};

    // 5. Cloud Firestore live subscription (recorder/coach devices only; spectators use single-doc subscribeToMatch)
    const unsubFirestoreMatches = !isBootSpectator
      ? subscribeToMatches(firestoreMatches => {
          if (firestoreMatches && firestoreMatches.length > 0) {
            mergeCloudMatches(firestoreMatches);
            setLibraryGames(getSavedGamesFromStorage());

            setGame(currentGame => {
              const currentRole = deviceRoleRef.current || getDeviceRole();
              const watchedId = syncEngine.getWatchedMatchId();
              const matchInCloud = firestoreMatches.find(
                m => m.id === currentGame.id ||
                     m.id?.toLowerCase() === currentGame.id?.toLowerCase() ||
                     (watchedId && (m.id === watchedId || m.id?.toLowerCase() === watchedId.toLowerCase()))
              );

              if (matchInCloud) {
                const remoteUpdated = matchInCloud.updatedAt ? new Date(matchInCloud.updatedAt).getTime() : 0;
                const localUpdated = currentGame.updatedAt ? new Date(currentGame.updatedAt).getTime() : 0;
                const remoteEventsCount = matchInCloud.events?.length || 0;
                const localEventsCount = currentGame.events?.length || 0;
                const hasScoreDiff = matchInCloud.homeScore !== currentGame.homeScore || matchInCloud.awayScore !== currentGame.awayScore;
                const hasQuarterDiff = matchInCloud.currentQuarter !== currentGame.currentQuarter;
                const hasStatusDiff = matchInCloud.status !== currentGame.status;
                const hasClockDiff = Math.abs((matchInCloud.currentSecondsRemaining ?? 0) - (currentGame.currentSecondsRemaining ?? 0)) > 1 || matchInCloud.isClockRunning !== currentGame.isClockRunning;
                const hasFoulsDiff = matchInCloud.homeQuarterFouls !== currentGame.homeQuarterFouls || matchInCloud.awayQuarterFouls !== currentGame.awayQuarterFouls;

                // On recorder device, NEVER downgrade or revert local active match on clock/tie/stale Firestore snapshots!
                if (currentRole === 'recorder') {
                  if (localEventsCount > remoteEventsCount) {
                    return currentGame;
                  }
                  const localScore = (currentGame.homeScore || 0) + (currentGame.awayScore || 0);
                  const shouldAcceptOnRecorder =
                    (remoteEventsCount > localEventsCount && remoteUpdated > localUpdated) ||
                    (matchInCloud.status === 'finished' && currentGame.status !== 'finished' && remoteEventsCount >= localEventsCount && (!localUpdated || remoteUpdated >= localUpdated)) ||
                    (localEventsCount === 0 && localScore === 0 && currentGame.status === 'setup' && remoteEventsCount > 0);
                  if (!shouldAcceptOnRecorder) {
                    return currentGame;
                  }
                  isRemoteSyncInProgressRef.current = true;
                  return {
                    ...matchInCloud,
                    settings: {
                      ...matchInCloud.settings,
                      courtMode: Boolean(currentGame.settings?.courtMode || matchInCloud.settings?.courtMode),
                    },
                  };
                }

                if (currentRole === 'spectator' || currentRole === 'monitor') {
                  if (!shouldSpectatorAcceptUpdate(currentGame, matchInCloud)) {
                    return currentGame;
                  }
                  isRemoteSyncInProgressRef.current = true;
                  return matchInCloud;
                }

                if (
                  remoteEventsCount > localEventsCount ||
                  hasScoreDiff ||
                  hasQuarterDiff ||
                  hasStatusDiff ||
                  hasClockDiff ||
                  hasFoulsDiff ||
                  remoteUpdated >= localUpdated ||
                  localEventsCount === 0
                ) {
                  isRemoteSyncInProgressRef.current = true;
                  return matchInCloud;
                }
              }
              return currentGame;
            });
          }
        })
      : () => {};

    // 6. Cloud Firestore active match metadata subscription (coach/recorder banner only)
    const unsubActiveMeta = !isBootSpectator
      ? subscribeToActiveMatchMetadata(meta => {
          if (meta && meta.activeGameId) {
            setActiveCloudMatchNotice(meta);
          }
        })
      : () => {};

    // Initial full sync fetch (skip on QR spectators so they never load or swap unrelated matches)
    if (!isBootSpectator) {
      syncEngine.syncAll({ force: true }).then(res => {
        const currentTeams = res.teams.length > 0 ? res.teams : getRegisteredTeams();
        if (res.teams.length > 0) setTeams(res.teams);

        if (res.matches.length > 0) {
          // Merge cloud/server matches into local storage so they are persisted on tablet
          const merged = mergeCloudMatches(res.matches);
          const { sanitized } = sanitizeAndIsolateLibraryGames(merged, currentTeams);
          saveGamesToStorage(sanitized);
          setLibraryGames(sanitized);

          setGame(currentGame => {
            const watchedId = syncEngine.getWatchedMatchId();
            if (watchedId && currentGame.id === watchedId) {
              return currentGame;
            }
            if (deviceRoleRef.current === 'spectator' || deviceRoleRef.current === 'monitor') {
              return currentGame;
            }

            // If this device had an active persisted match in STORAGE_KEY, NEVER swap it to a different match!
            // Only upgrade THIS SAME match ID if cloud/server has strictly fresher/more complete state.
            if (hadPersistedGameOnBootRef.current) {
              const sameIdUpdate = sanitized.find(m => m.id === currentGame.id);
              if (sameIdUpdate) {
                const best = resolveFreshestMatch(currentGame, sameIdUpdate);
                if (best === sameIdUpdate) {
                  isRemoteSyncInProgressRef.current = true;
                  return {
                    ...sameIdUpdate,
                    isClockRunning: false,
                    isShotClockRunning: false,
                    settings: {
                      ...sameIdUpdate.settings,
                      courtMode: Boolean(currentGame.settings?.courtMode || sameIdUpdate.settings?.courtMode),
                    },
                  };
                }
              }
              return currentGame;
            }

            const isBlankBoot =
              (currentGame.events?.length === 0 || !currentGame.events) &&
              (currentGame.homeScore || 0) === 0 &&
              (currentGame.awayScore || 0) === 0 &&
              !currentGame.isClockRunning &&
              (currentGame.awayTeamName === 'Equipo Rival' || !currentGame.awayTeamName);

            if (isBlankBoot) {
              const candidate =
                (res.activeMatch && (res.activeMatch.events?.length > 0 || res.activeMatch.homeScore > 0 || res.activeMatch.awayScore > 0) ? res.activeMatch : null) ||
                sanitized.find(m => m.status === 'live' && (m.events?.length > 0 || m.homeScore > 0)) ||
                sanitized.find(m => m.events && m.events.length > 0);
              if (candidate) {
                isRemoteSyncInProgressRef.current = true;
                if (candidate.teamId) {
                  setActiveTeamId(candidate.teamId);
                  setActiveTeamIdState(candidate.teamId);
                }
                return candidate;
              }
            }
            return currentGame;
          });
        } else {
          // Sanitize any previously contaminated matches in storage
          const currentMatches = getSavedGamesFromStorage();
          if (currentMatches.length > 0 && currentTeams.length > 0) {
            const { sanitized, changed } = sanitizeAndIsolateLibraryGames(currentMatches, currentTeams);
            if (changed) {
              saveGamesToStorage(sanitized);
            }
            setLibraryGames(sanitized);
          }
        }
      }).catch(() => {});
    }

    return () => {
      unsubStatus();
      unsubMatchUpdate();
      unsubMatchDetected();
      unsubFirestoreMatches();
      unsubActiveMeta();
    };
  }, []);

  // Dedicated single-document Firestore real-time subscription when in spectator/monitor mode
  // Guarantees sub-second live updates across cross-origin domains (ais-dev <-> ais-pre)
  const watchedSpectatorGameId = (deviceRole === 'spectator' || deviceRole === 'monitor')
    ? (watchedMatchId || syncEngine.getWatchedMatchId() || game.id)
    : null;

  useEffect(() => {
    if (!watchedSpectatorGameId || (deviceRole !== 'spectator' && deviceRole !== 'monitor')) {
      return;
    }

    const unsubDoc = subscribeToMatch(watchedSpectatorGameId, cloudDoc => {
      if (!cloudDoc) return;
      const val = validateQRGameData(cloudDoc, 'SingleDoc Spectator Snapshot');
      if (!val.isValid || !val.game) return;
      const validCloud = val.game;

      syncEngine.notifyRealtimeMatchDelivery(validCloud.id);
      setIsSpectatorConnecting(false);
      setSpectatorConnectionError(null);

      let isPreviewTab = false;
      try {
        isPreviewTab = new URLSearchParams(window.location.search).get('preview') === '1';
      } catch {}
      if (!isPreviewTab) {
        upsertLibraryMatchSyncOnly(validCloud);
        setLibraryGames(getSavedGamesFromStorage());
      }

      setGame(currentGame => {
        if (!shouldSpectatorAcceptUpdate(currentGame, validCloud)) {
          return currentGame;
        }
        isRemoteSyncInProgressRef.current = true;
        return validCloud;
      });
    });

    return () => {
      unsubDoc();
    };
  }, [watchedSpectatorGameId, deviceRole]);

  const handleForceSyncCloud = async () => {
    setCloudSyncState(prev => ({ ...prev, status: 'syncing' }));

    const watchdog = setTimeout(() => {
      setCloudSyncState(prev => ({ ...prev, status: 'connected', lastSyncTime: new Date() }));
    }, 10000);

    try {
      // 1. Flush any pending cloud/offline mutations first
      await syncEngine.flushOfflineQueue();
      // 2. Push any local matches to server & Firestore
      await syncEngine.pushAllLocalDataToServer();
      // 3. Full bidirectional sync
      const res = await syncEngine.syncAll({ force: true });
      if (res.teams && res.teams.length > 0) setTeams(res.teams);
      if (res.matches && res.matches.length > 0) setLibraryGames(res.matches);

      // 4. Sync current game
      if (game && game.id && (game.status === 'live' || game.status === 'finished' || game.events.length > 0)) {
        await syncEngine.saveAndSyncMatchNow(game);
      }

      const pendingCount = syncEngine.getPendingCloudMatchIds().size;
      setCloudSyncState({
        status: pendingCount > 0 ? 'error' : 'connected',
        lastSyncTime: new Date(),
        errorMessage: pendingCount > 0 ? `${pendingCount} partido(s) pendientes de confirmar subida a Firestore` : undefined,
      });
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
    } catch (err: any) {
      setCloudSyncState({
        status: 'connected',
        lastSyncTime: new Date(),
        errorMessage: err?.message,
      });
    } finally {
      clearTimeout(watchdog);
    }
  };

  const persistGameSnapshotLocally = (target: Game) => {
    try {
      const serialized = JSON.stringify(target);
      localStorage.setItem(STORAGE_KEY, serialized);
      localStorage.setItem(CURRENT_GAME_BACKUP_KEY, serialized);
    } catch {}
  };

  const handleLoadCloudGame = async (gameId: string) => {
    playSound('click', game.settings.soundEnabled);
    const allSaved = getSavedGamesFromStorage();
    let target = allSaved.find(g => g.id === gameId);
    if (!target) {
      const synced = await syncMatchesFromCloud();
      target = synced.find(g => g.id === gameId);
    }
    if (target) {
      isRemoteSyncInProgressRef.current = true;
      syncEngine.setWatchedMatchId(target.id);
      if (target.teamId) {
        setActiveTeamId(target.teamId);
        setActiveTeamIdState(target.teamId);
      }
      const nextTarget: Game = {
        ...target,
        players: ensureFivePlayersOnCourt(target.players, target.settings?.foulOutLimit || 5),
        updatedAt: target.updatedAt || new Date().toISOString(),
        settings: {
          ...target.settings,
          courtMode: game.settings?.courtMode || Boolean(target.settings?.courtMode),
        },
      };
      saveGameToLibrary(nextTarget);
      persistGameSnapshotLocally(nextTarget);
      setGame(nextTarget);
      setSelectedPlayerId(nextTarget.players.find(p => p.onCourt)?.id || nextTarget.players[0]?.id || null);
      setActiveTab('live');
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('heavy', game.settings.vibrationEnabled);
    }
  };

  const handleDeleteMatchEverywhere = (deletedId: string) => {
    deleteGameFromLibrary(deletedId);
    syncEngine.deleteMatch(deletedId).catch(() => {});
    setLibraryGames(getSavedGamesFromStorage());
    if (deletedId === game.id) {
      const freshGame = createInitialGame();
      persistGameSnapshotLocally(freshGame);
      setGame(freshGame);
    }
  };

  // Modals
  const [showSubModal, setShowSubModal] = useState(false);
  const [subModalReturnContext, setSubModalReturnContext] = useState<SubstitutionReturnContext>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showRosterModal, setShowRosterModal] = useState(false);
  const [showNewGameModal, setShowNewGameModal] = useState(false);
  const [pendingNewGameTeamId, setPendingNewGameTeamId] = useState<string | null>(null);
  const [showAICoachModal, setShowAICoachModal] = useState(false);
  const [showLibraryModal, setShowLibraryModal] = useState(false);
  const [showMobileHeaderMenu, setShowMobileHeaderMenu] = useState(false);
  const [showShotChart, setShowShotChart] = useState(false);
  const [pendingShotPlacement, setPendingShotPlacement] = useState<PendingShot | null>(null);
  const [showOfficialSheet, setShowOfficialSheet] = useState(false);
  const [showTeamStatsReportModal, setShowTeamStatsReportModal] = useState(false);
  const [reportTargetTeamId, setReportTargetTeamId] = useState<string | undefined>(undefined);
  const [foulResolutionData, setFoulResolutionData] = useState<FoulModalData | null>(null);
  const [showSubscribersModal, setShowSubscribersModal] = useState(false);
  const [showLiveMatchesModal, setShowLiveMatchesModal] = useState(false);
  const [showTacticalBoardModal, setShowTacticalBoardModal] = useState(false);
  const [tacticalBoardTeam, setTacticalBoardTeam] = useState<TeamProfile | null>(null);
  const [showSpectatorQRModal, setShowSpectatorQRModal] = useState(false);
  const [editingPlayEvent, setEditingPlayEvent] = useState<PlayEvent | null>(null);
  const [showPWAInstallModal, setShowPWAInstallModal] = useState(false);
  const [showGameSettingsModal, setShowGameSettingsModal] = useState(false);

  const handleOpenSubstitutionModal = (returnContext?: 'free_throws' | 'timeout') => {
    setSubModalReturnContext(returnContext ?? (foulResolutionData ? 'free_throws' : null));
    setShowSubModal(true);
  };

  const handleRecordFreeThrowFromFoul = ({
    isOpponent,
    playerId,
    made,
  }: {
    isOpponent: boolean;
    playerId?: string;
    made: boolean;
  }) => {
    if (isOpponent) {
      if (made) {
        handleLogOpponentAction('OPP_1P');
      }
    } else if (playerId) {
      handleLogPlayerAction(playerId, made ? 'FTM' : 'FTA');
    }
  };

  const handleResumeClockFromFoul = () => {
    setGame(prev => ({
      ...prev,
      isClockRunning: true,
      shotClockSeconds: 24,
      isShotClockRunning: true,
      status: prev.status === 'setup' ? 'live' : prev.status,
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleOpenTeamStatsReport = (team: TeamProfile) => {
    setReportTargetTeamId(team.id);
    setLibraryGames(getSavedGamesFromStorage());
    setShowTeamStatsReportModal(true);
  };

  // High-Efficiency Persistence: immediate on structural match events, throttled to 4s during free-running clock
  const lastStructuralSignatureRef = useRef<string>('');
  const lastClockCloudBroadcastRef = useRef<number>(0);
  const lastLocalStatePersistRef = useRef<number>(0);

  // Guarantee instant synchronous save + library flush + sendBeacon when refreshing, closing tab, minimizing, or switching apps
  useEffect(() => {
    const handleEmergencySave = () => {
      try {
        const latestGame = gameRef.current;
        const snapshot = JSON.stringify(latestGame);
        localStorage.setItem(STORAGE_KEY, snapshot);
        localStorage.setItem(CURRENT_GAME_BACKUP_KEY, snapshot);
        const currentRole = deviceRoleRef.current || deviceRole;
        const hasActivity = hasRecordedMatchActivity(latestGame);
        if (hasActivity && currentRole === 'recorder') {
          upsertLibraryMatchSyncOnly(latestGame);
        }
        flushPendingLibraryStorageWrite();
        flushPendingVaultWrite();
        if (currentRole === 'recorder' && hasActivity && typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ match: latestGame })], { type: 'application/json' });
          navigator.sendBeacon('/api/sync/match', blob);
        }
      } catch {}
    };
    const handleVisibilitySave = () => {
      if (document.visibilityState === 'hidden') {
        handleEmergencySave();
      } else {
        try {
          const snapshot = JSON.stringify(gameRef.current);
          localStorage.setItem(STORAGE_KEY, snapshot);
          localStorage.setItem(CURRENT_GAME_BACKUP_KEY, snapshot);
        } catch {}
      }
    };
    window.addEventListener('beforeunload', handleEmergencySave);
    window.addEventListener('pagehide', handleEmergencySave);
    document.addEventListener('visibilitychange', handleVisibilitySave);
    return () => {
      window.removeEventListener('beforeunload', handleEmergencySave);
      window.removeEventListener('pagehide', handleEmergencySave);
      document.removeEventListener('visibilitychange', handleVisibilitySave);
    };
  }, [deviceRole]);

  useEffect(() => {
    try {
      const now = Date.now();
      const currentRole = deviceRoleRef.current || deviceRole;
      const isObserverRole = currentRole === 'spectator' || currentRole === 'monitor';
      const hasPersistableMatchData = hasRecordedMatchActivity(game);

      // Spectators/monitors are pure observers: NEVER push back to cloud/server, even when receiving remote updates!
      if (isObserverRole) {
        isRemoteSyncInProgressRef.current = false;
        let isPreviewTab = false;
        try {
          isPreviewTab = new URLSearchParams(window.location.search).get('preview') === '1';
        } catch {}
        if (!isPreviewTab && hasPersistableMatchData) {
          upsertLibraryMatchSyncOnly(game);
          setLibraryGames(getSavedGamesFromStorage());
        }
        return;
      }

      // Structural fingerprint: baskets, fouls, events, assists, shot location, rival roster,
      // quarter changes, timeouts, substitutions, clock stop/start, paused clock & minutes, courtMode, names
      const courtSignature = (game.players || []).filter(p => p.onCourt).map(p => p.id).sort().join(',');
      const lastEvent = game.events?.[0];
      const lastEventId = lastEvent?.id || '';
      const lastEventDetail = lastEvent
        ? `${lastEvent.actionType}:${lastEvent.pointsAdded || 0}:${lastEvent.assistedByPlayerId || ''}:${lastEvent.shotLocation ? `${lastEvent.shotLocation.x},${lastEvent.shotLocation.y}` : ''}`
        : '';
      const awayPlayersSig = (game.awayPlayers || []).map(p => `${p.id}:${p.number}:${p.name}`).join(',');
      const pausedClockAndMinsSig = !game.isClockRunning
        ? `${game.currentSecondsRemaining}_${game.shotClockSeconds ?? 24}_${(game.players || []).reduce((s, p) => s + (p.minutesPlayedSeconds || 0), 0)}`
        : 'running';
      const currentSignature = `${game.id}_${game.homeScore}_${game.awayScore}_${game.events?.length || 0}_${game.currentQuarter}_${game.homeQuarterFouls}_${game.awayQuarterFouls}_${game.homeTimeouts}_${game.awayTimeouts}_${game.status}_${game.isClockRunning}_${Boolean(game.settings?.courtMode)}_${game.homeTeamName}_${game.awayTeamName}_${game.notes || ''}_${courtSignature}_${lastEventId}_${lastEventDetail}_${awayPlayersSig}_${pausedClockAndMinsSig}`;
      const hasStructuralChange = currentSignature !== lastStructuralSignatureRef.current;

      // 1. Persist active match state to STORAGE_KEY immediately on structural edits/pause/finish,
      // and throttle pure 1s clock ticks to every 4s (beforeunload/visibilitychange already flushes immediately on exit)
      const shouldPersistActiveNow =
        hasStructuralChange ||
        !game.isClockRunning ||
        game.status === 'finished' ||
        now - lastLocalStatePersistRef.current >= 4000;

      if (shouldPersistActiveNow) {
        lastLocalStatePersistRef.current = now;
        const serialized = JSON.stringify(game);
        localStorage.setItem(STORAGE_KEY, serialized);
        if (hasStructuralChange || !game.isClockRunning || game.status === 'finished') {
          localStorage.setItem(CURRENT_GAME_BACKUP_KEY, serialized);
        }
      }

      if (isRemoteSyncInProgressRef.current) {
        isRemoteSyncInProgressRef.current = false;
        if (hasPersistableMatchData) {
          upsertLibraryMatchSyncOnly(game);
          setLibraryGames(getSavedGamesFromStorage());
        }
        return;
      }

      // Responsive clock sync for spectator/table screens (2.5s)
      const isPeriodicClockBroadcastDue = game.isClockRunning && (now - lastClockCloudBroadcastRef.current > 2500);

      if (hasStructuralChange) {
        lastStructuralSignatureRef.current = currentSignature;
        lastClockCloudBroadcastRef.current = now;

        if (hasPersistableMatchData) {
          saveGameToLibrary(game);
          if (activeTabRef.current !== 'live' || game.status === 'finished') {
            setLibraryGames(getSavedGamesFromStorage());
          }
        } else if (game.status === 'live' || game.isClockRunning || (game.awayTeamName && game.awayTeamName !== 'Equipo Rival')) {
          syncEngine.saveAndSyncMatch(game, { immediate: true });
        }
      } else if (isPeriodicClockBroadcastDue) {
        lastClockCloudBroadcastRef.current = now;
        // Broadcast lightweight single-match state to spectators/cloud without rewriting full 80+ match library every 2.5s
        syncEngine.saveAndSyncMatch(game, { immediate: false, skipLocalLibrarySave: true });
      }
    } catch {
      // Storage quota or private mode
    }
  }, [game]);

  // Auto-Sync on Match Finish:
  // Every time match status changes to 'finished' from 'live' or 'setup', if auto-sync is enabled,
  // trigger an immediate background push of the match state to Firestore and autonomous Server.
  const prevGameStatusRef = useRef<string>(game.status);
  const lastAutoSyncedFinishedGameIdRef = useRef<string | null>(null);

  useEffect(() => {
    const prevStatus = prevGameStatusRef.current;
    prevGameStatusRef.current = game.status;

    if ((prevStatus === 'live' || prevStatus === 'setup') && game.status === 'finished') {
      const isAutoSyncEnabled = localStorage.getItem('basketstats_auto_sync_on_finish') !== 'false';
      if (isAutoSyncEnabled) {
        if (lastAutoSyncedFinishedGameIdRef.current === game.id) {
          return;
        }
        lastAutoSyncedFinishedGameIdRef.current = game.id;

        const finalizedMatch: Game = resolveGameTeamAssignment({
          ...game,
          status: 'finished',
          updatedAt: game.updatedAt || new Date().toISOString(),
        });

        console.log('[AutoSync] Partido finalizado detectado ("live" -> "finished"). Sincronizando con Firestore y la nube...', finalizedMatch.id);

        // 1. Guardar de forma permanente en la biblioteca local y actualizar el equipo
        // (saveOrUpdateGameInLibrary ya invoca syncEngine.saveAndSyncMatch con immediate: true y Coach Pinety)
        saveOrUpdateGameInLibrary(finalizedMatch);
        setLibraryGames(getSavedGamesFromStorage());
      }
    } else if (game.status === 'live') {
      // Si se reanuda el partido, permitir que el siguiente cierre vuelva a auto-sincronizar
      lastAutoSyncedFinishedGameIdRef.current = null;
    }
  }, [game.status, game]);

  // Auto-enforce exactly 5 players on court for match integrity
  useEffect(() => {
    if (!game.players || game.players.length < 5) return;
    const count = game.players.filter(p => p.onCourt).length;
    if (count !== 5) {
      setGame(prev => {
        const curCount = (prev.players || []).filter(p => p.onCourt).length;
        if (curCount === 5) return prev;
        return {
          ...prev,
          players: ensureFivePlayersOnCourt(prev.players, prev.settings?.foulOutLimit || 5),
          updatedAt: new Date().toISOString(),
        };
      });
    }
  }, [game.players, game.settings?.foulOutLimit]);

  // Handle Team Switch
  const handleSelectTeam = (teamId: string, explicitTeam?: TeamProfile) => {
    const targetTeam = explicitTeam || teams.find(t => t.id === teamId);
    if (!targetTeam) return;

    setActiveTeamId(teamId);
    setActiveTeamIdState(teamId);

    if (game.teamId !== targetTeam.id && hasRecordedMatchActivity(game)) {
      const pausedPrev: Game = { ...game, isClockRunning: false, isShotClockRunning: false };
      saveOrUpdateGameInLibrary(pausedPrev);
      setLibraryGames(getSavedGamesFromStorage());
    }

    setGame(prev => {
      // If previous game already belongs to this team, update branding and category
      if (prev.teamId === targetTeam.id) {
        return {
          ...prev,
          category: targetTeam.category || prev.category,
          homeTeamName: targetTeam.name,
          homeTeamLogo: targetTeam.logo,
          homeTeamColor: targetTeam.primaryColor || prev.homeTeamColor,
          updatedAt: new Date().toISOString(),
        };
      }

      // Initialize a clean, strictly isolated match for targetTeam
      return createInitialGame(targetTeam);
    });
  };

  // Handle Save / Update Team
  const handleSaveTeam = (updatedTeam: TeamProfile) => {
    const newTeams = upsertTeamProfile(updatedTeam);
    setTeams(newTeams);
    handleSelectTeam(updatedTeam.id, updatedTeam);
  };

  // Handle Delete Team
  const handleDeleteTeam = (teamId: string) => {
    const remaining = deleteTeamProfile(teamId);
    syncEngine.deleteTeam(teamId).catch(() => {});
    setTeams(remaining);
    if (activeTeamId === teamId) {
      if (remaining.length > 0) {
        handleSelectTeam(remaining[0].id, remaining[0]);
      } else {
        setActiveTeamId('');
      }
    }
  };

  // Clear selected player if they leave the court
  useEffect(() => {
    if (selectedPlayerId && !game.players.some(p => p.id === selectedPlayerId && p.onCourt)) {
      setSelectedPlayerId(null);
    }
  }, [game.players, selectedPlayerId]);

  // Update Game Helper (always stamps updatedAt so local edits win over stale cloud snapshots)
  const handleUpdateGame = (updater: (prev: Game) => Game) => {
    setGame(prev => {
      const next = updater(prev);
      if (next === prev) return prev;
      return {
        ...next,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Log an Action by a Player
  const handleLogPlayerAction = (
    playerId: string,
    actionType: StatActionType,
    assistedByPlayerId?: string
  ) => {
    // When match is finished and not in edit mode, registration is locked
    if (game.status === 'finished' && !isEditingFinishedGame) {
      triggerHaptic('medium', game.settings.vibrationEnabled);
      return;
    }

    const actionDef = ACTION_DEFINITIONS[actionType];
    const pointsToAdd = actionDef ? actionDef.points : 0;
    const isFoul = actionDef?.category === 'fouls';
    const isOreb = actionType === 'OREB';
    const isDreb = actionType === 'DREB';

    if (isFoul) {
      const targetPlayer = game.players.find(p => p.id === playerId);
      setTimeout(() => {
        setFoulResolutionData({
          isOpponentFoul: false,
          player: targetPlayer,
          foulType: actionType as any,
        });
      }, 100);
    }

    setGame(prev => {
      const player = prev.players.find(p => p.id === playerId);
      if (!player) return prev;

      const newHomeScore = prev.homeScore + pointsToAdd;
      const newQuarterFouls = isFoul ? prev.homeQuarterFouls + 1 : prev.homeQuarterFouls;

      // Auto-pause clock on fouls in FIBA stop-clock mode or on any foul event
      const shouldAutoPause = isFoul;

      // Auto-reset shot clock on fouls, made baskets (pointsToAdd > 0), or rebounds
      let nextShotClock = prev.shotClockSeconds;
      let nextShotClockRunning = prev.isShotClockRunning;

      if (isFoul) {
        // Reset to 24s and pause until play resumes on foul
        nextShotClock = 24;
        nextShotClockRunning = false;
      } else if (pointsToAdd > 0) {
        // Canasta convertida: reinicio automático a 24 segundos y listo para contar
        nextShotClock = 24;
        nextShotClockRunning = true;
      } else if (isOreb && prev.settings.autoResetShotClockOnOreb !== false) {
        nextShotClock = 14;
        nextShotClockRunning = true;
      } else if (isDreb) {
        nextShotClock = 24;
        nextShotClockRunning = true;
      }

      const assistant = assistedByPlayerId
        ? prev.players.find(p => p.id === assistedByPlayerId)
        : undefined;

      const newEvent: PlayEvent = {
        id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        gameId: prev.id,
        timestamp: Date.now(),
        quarter: prev.currentQuarter,
        gameSeconds: prev.currentSecondsRemaining,
        gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
        playerId: player.id,
        playerName: player.name,
        playerNumber: player.number,
        actionType,
        actionLabel: actionDef?.label || actionType,
        pointsAdded: pointsToAdd,
        assistedByPlayerId: assistant?.id,
        assistedByPlayerName: assistant?.name,
        assistedByPlayerNumber: assistant?.number,
        isOpponentAction: false,
        playersOnCourtIds: prev.players.filter(p => p.onCourt).map(p => p.id),
        scoreSnapshot: {
          home: newHomeScore,
          away: prev.awayScore,
        },
      };

      // Recalculate fouls & foul-out status for player
      const updatedPlayers = prev.players.map(p => {
        if (p.id === playerId && isFoul) {
          const nextFouls = p.foulsCount + 1;
          return {
            ...p,
            foulsCount: nextFouls,
            isFouledOut: nextFouls >= prev.settings.foulOutLimit,
          };
        }
        return p;
      });

      // Update quarter breakdown scores
      const updatedQuarterScores = prev.quarterScores.map(qs => {
        if (qs.quarter === prev.currentQuarter) {
          return {
            ...qs,
            home: qs.home + pointsToAdd,
          };
        }
        return qs;
      });

      return {
        ...prev,
        status: prev.status === 'setup' ? 'live' : prev.status,
        isClockRunning: shouldAutoPause ? false : prev.isClockRunning,
        shotClockSeconds: nextShotClock !== undefined ? nextShotClock : prev.shotClockSeconds,
        isShotClockRunning: nextShotClockRunning !== undefined ? nextShotClockRunning : prev.isShotClockRunning,
        homeScore: newHomeScore,
        homeQuarterFouls: newQuarterFouls,
        players: updatedPlayers,
        events: [newEvent, ...prev.events],
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Attach Assist to the Most Recent Scoring Event
  const handleAttachAssistToLastEvent = (assistantId: string) => {
    if (game.status === 'finished' && !isEditingFinishedGame) return;
    setGame(prev => {
      if (prev.events.length === 0) return prev;
      const lastEvent = prev.events[0];
      const assistant = prev.players.find(p => p.id === assistantId);

      if (!assistant || lastEvent.isOpponentAction || lastEvent.pointsAdded === 0) {
        return prev;
      }

      const updatedLastEvent: PlayEvent = {
        ...lastEvent,
        assistedByPlayerId: assistant.id,
        assistedByPlayerName: assistant.name,
        assistedByPlayerNumber: assistant.number,
      };

      return {
        ...prev,
        events: [updatedLastEvent, ...prev.events.slice(1)],
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Direct manual score adjustment (+1, +2, +3, -1) synced with player stats
  const handleAdjustScore = (team: 'home' | 'away', delta: number, customPlayerId?: string) => {
    // When match is finished and not in edit mode, registration is locked
    if (game.status === 'finished' && !isEditingFinishedGame) {
      triggerHaptic('medium', game.settings.vibrationEnabled);
      return;
    }

    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);

    setGame(prev => {
      const nowIso = new Date().toISOString();
      const nextStatus = prev.status === 'setup' ? 'live' : prev.status;

      if (team === 'home') {
        const targetPlayerId =
          customPlayerId ||
          selectedPlayerId ||
          prev.players.find(p => p.onCourt)?.id ||
          prev.players[0]?.id;

        const targetPlayer = prev.players.find(p => p.id === targetPlayerId);

        if (delta > 0 && targetPlayer) {
          // Direct addition: Log action for that player so stats and score match 100%
          const actionType: StatActionType = delta === 1 ? 'FTM' : delta === 2 ? '2PM' : '3PM';
          const actionDef = ACTION_DEFINITIONS[actionType];
          const newHome = prev.homeScore + delta;

          const newEvent: PlayEvent = {
            id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            gameId: prev.id,
            timestamp: Date.now(),
            quarter: prev.currentQuarter,
            gameSeconds: prev.currentSecondsRemaining,
            gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
            playerId: targetPlayer.id,
            playerName: targetPlayer.name,
            playerNumber: targetPlayer.number,
            actionType,
            actionLabel: `${actionDef.label} (Ajuste Marcador)`,
            pointsAdded: delta,
            isOpponentAction: false,
            playersOnCourtIds: prev.players.filter(p => p.onCourt).map(p => p.id),
            scoreSnapshot: {
              home: newHome,
              away: prev.awayScore,
            },
          };

          const updatedQuarterScores = prev.quarterScores.map(qs => {
            if (qs.quarter === prev.currentQuarter) {
              return { ...qs, home: qs.home + delta };
            }
            return qs;
          });

          return {
            ...prev,
            status: nextStatus,
            shotClockSeconds: 24,
            isShotClockRunning: true,
            homeScore: newHome,
            events: [newEvent, ...prev.events],
            quarterScores: updatedQuarterScores,
            updatedAt: nowIso,
          };
        } else if (delta < 0) {
          if (prev.homeScore <= 0) return prev;
          const pointsToRemove = Math.min(prev.homeScore, Math.abs(delta));
          const newHome = Math.max(0, prev.homeScore - pointsToRemove);
          let remainingEvents = [...prev.events];
          let affectedQuarter = prev.currentQuarter;

          // Prefer an exact point match (e.g. FTM for -1) on targetPlayer, then any home exact match, then any home scoring event
          let eventIndex = remainingEvents.findIndex(
            e => !e.isOpponentAction && (targetPlayerId ? e.playerId === targetPlayerId : true) && e.pointsAdded === pointsToRemove
          );
          if (eventIndex === -1 && targetPlayerId) {
            eventIndex = remainingEvents.findIndex(
              e => !e.isOpponentAction && e.playerId === targetPlayerId && e.pointsAdded > 0
            );
          }
          if (eventIndex === -1) {
            eventIndex = remainingEvents.findIndex(
              e => !e.isOpponentAction && e.pointsAdded === pointsToRemove
            );
          }
          if (eventIndex === -1) {
            eventIndex = remainingEvents.findIndex(
              e => !e.isOpponentAction && e.pointsAdded > 0
            );
          }

          if (eventIndex !== -1) {
            const targetEv = remainingEvents[eventIndex];
            affectedQuarter = targetEv.quarter;
            if (targetEv.pointsAdded <= pointsToRemove) {
              remainingEvents.splice(eventIndex, 1);
            } else {
              // Downgrade 3PM->2PM or 2PM->FTM (or 3PM->FTM if delta=-2) so player stats stay 100% synced with scoreboard!
              const newPts = targetEv.pointsAdded - pointsToRemove;
              const newActionType: StatActionType = newPts === 2 ? '2PM' : 'FTM';
              const newLabel = ACTION_DEFINITIONS[newActionType]?.label || newActionType;
              remainingEvents[eventIndex] = {
                ...targetEv,
                actionType: newActionType,
                actionLabel: `${newLabel} (Ajuste -${pointsToRemove})`,
                pointsAdded: newPts,
                scoreSnapshot: {
                  home: Math.max(0, (targetEv.scoreSnapshot?.home ?? prev.homeScore) - pointsToRemove),
                  away: targetEv.scoreSnapshot?.away ?? prev.awayScore,
                },
              };
            }
          }

          const updatedQuarterScores = prev.quarterScores.map(qs => {
            if (qs.quarter === affectedQuarter) {
              return { ...qs, home: Math.max(0, qs.home - pointsToRemove) };
            }
            return qs;
          });

          return {
            ...prev,
            homeScore: newHome,
            events: remainingEvents,
            quarterScores: updatedQuarterScores,
            updatedAt: nowIso,
          };
        } else {
          // General adjustment (+ without target player fallback)
          const newHome = Math.max(0, prev.homeScore + delta);
          const updatedQuarterScores = prev.quarterScores.map(qs => {
            if (qs.quarter === prev.currentQuarter) {
              return { ...qs, home: Math.max(0, qs.home + delta) };
            }
            return qs;
          });
          return {
            ...prev,
            status: nextStatus,
            shotClockSeconds: delta > 0 ? 24 : prev.shotClockSeconds,
            isShotClockRunning: delta > 0 ? true : prev.isShotClockRunning,
            homeScore: newHome,
            quarterScores: updatedQuarterScores,
            updatedAt: nowIso,
          };
        }
      } else {
        // Away adjustment
        let remainingEvents = [...prev.events];
        if (delta > 0) {
          const newAway = Math.max(0, prev.awayScore + delta);
          const updatedQuarterScores = prev.quarterScores.map(qs => {
            if (qs.quarter === prev.currentQuarter) {
              return { ...qs, away: Math.max(0, qs.away + delta) };
            }
            return qs;
          });
          const actionType = delta === 1 ? 'OPP_1P' : delta === 2 ? 'OPP_2P' : 'OPP_3P';
          const newEvent: PlayEvent = {
            id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            gameId: prev.id,
            timestamp: Date.now(),
            quarter: prev.currentQuarter,
            gameSeconds: prev.currentSecondsRemaining,
            gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
            actionType,
            actionLabel: `+${delta} Rival (Ajuste)`,
            pointsAdded: delta,
            isOpponentAction: true,
            playersOnCourtIds: prev.players.filter(p => p.onCourt).map(p => p.id),
            scoreSnapshot: { home: prev.homeScore, away: newAway },
          };
          remainingEvents = [newEvent, ...remainingEvents];
          return {
            ...prev,
            status: nextStatus,
            shotClockSeconds: 24,
            isShotClockRunning: true,
            awayScore: newAway,
            events: remainingEvents,
            quarterScores: updatedQuarterScores,
            updatedAt: nowIso,
          };
        } else if (delta < 0) {
          if (prev.awayScore <= 0) return prev;
          const pointsToRemove = Math.min(prev.awayScore, Math.abs(delta));
          const newAway = Math.max(0, prev.awayScore - pointsToRemove);
          let affectedQuarter = prev.currentQuarter;

          let oppIdx = remainingEvents.findIndex(e => e.isOpponentAction && e.pointsAdded === pointsToRemove);
          if (oppIdx === -1) {
            oppIdx = remainingEvents.findIndex(e => e.isOpponentAction && e.pointsAdded > 0);
          }

          if (oppIdx !== -1) {
            const targetEv = remainingEvents[oppIdx];
            affectedQuarter = targetEv.quarter;
            if (targetEv.pointsAdded <= pointsToRemove) {
              remainingEvents.splice(oppIdx, 1);
            } else {
              const newPts = targetEv.pointsAdded - pointsToRemove;
              const newActionType: StatActionType = newPts === 2 ? 'OPP_2P' : 'OPP_1P';
              const dorsalSuffix = targetEv.opponentPlayerNumber !== undefined ? ` (#${targetEv.opponentPlayerNumber})` : '';
              remainingEvents[oppIdx] = {
                ...targetEv,
                actionType: newActionType,
                actionLabel: `+${newPts} Rival${dorsalSuffix} (Ajuste -${pointsToRemove})`,
                pointsAdded: newPts,
                scoreSnapshot: {
                  home: targetEv.scoreSnapshot?.home ?? prev.homeScore,
                  away: Math.max(0, (targetEv.scoreSnapshot?.away ?? prev.awayScore) - pointsToRemove),
                },
              };
            }
          }

          const updatedQuarterScores = prev.quarterScores.map(qs => {
            if (qs.quarter === affectedQuarter) {
              return { ...qs, away: Math.max(0, qs.away - pointsToRemove) };
            }
            return qs;
          });

          return {
            ...prev,
            awayScore: newAway,
            events: remainingEvents,
            quarterScores: updatedQuarterScores,
            updatedAt: nowIso,
          };
        }
        return prev;
      }
    });
  };

  // Log Opponent Action (Quick Score or Foul)
  const handleLogOpponentAction = (
    actionType: 'OPP_1P' | 'OPP_2P' | 'OPP_3P' | 'OPP_FOUL',
    opponentPlayerNumber?: number,
    skipModal?: boolean
  ) => {
    // When match is finished and not in edit mode, registration is locked
    if (game.status === 'finished' && !isEditingFinishedGame) {
      triggerHaptic('medium', game.settings.vibrationEnabled);
      return;
    }

    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);

    let pointsToAdd = 0;
    let isFoul = false;
    let label = 'Acción Rival';

    const dorsalSuffix = opponentPlayerNumber !== undefined ? ` (#${opponentPlayerNumber})` : '';

    if (actionType === 'OPP_1P') {
      pointsToAdd = 1;
      label = `+1 TL Rival${dorsalSuffix}`;
    } else if (actionType === 'OPP_2P') {
      pointsToAdd = 2;
      label = `+2 Canasta Rival${dorsalSuffix}`;
    } else if (actionType === 'OPP_3P') {
      pointsToAdd = 3;
      label = `+3 Triple Rival${dorsalSuffix}`;
    } else if (actionType === 'OPP_FOUL') {
      isFoul = true;
      label = `Falta Rival${dorsalSuffix}`;
      if (!skipModal) {
        setTimeout(() => {
          setFoulResolutionData({
            isOpponentFoul: true,
            foulType: 'OPP_FOUL',
          });
        }, 100);
      }
    }

    setGame(prev => {
      const newAwayScore = prev.awayScore + pointsToAdd;
      const newAwayQuarterFouls = isFoul ? prev.awayQuarterFouls + 1 : prev.awayQuarterFouls;
      const onCourtIds = prev.players.filter(p => p.onCourt).map(p => p.id);

      const newEvent: PlayEvent = {
        id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        gameId: prev.id,
        timestamp: Date.now(),
        quarter: prev.currentQuarter,
        gameSeconds: prev.currentSecondsRemaining,
        gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
        actionType,
        actionLabel: label,
        pointsAdded: pointsToAdd,
        isOpponentAction: true,
        opponentPlayerNumber,
        playersOnCourtIds: onCourtIds,
        scoreSnapshot: {
          home: prev.homeScore,
          away: newAwayScore,
        },
      };

      // Auto-pause clock on fouls
      const shouldAutoPause = isFoul;

      const updatedQuarterScores = prev.quarterScores.map(qs => {
        if (qs.quarter === prev.currentQuarter) {
          return {
            ...qs,
            away: qs.away + pointsToAdd,
          };
        }
        return qs;
      });

      // Auto-reset shot clock on opponent foul or opponent scored basket
      let nextShotClock = prev.shotClockSeconds;
      let nextShotClockRunning = prev.isShotClockRunning;

      if (isFoul) {
        nextShotClock = 24;
        nextShotClockRunning = false;
      } else if (pointsToAdd > 0) {
        // Canasta rival: reinicio automático a 24 segundos y listo para contar
        nextShotClock = 24;
        nextShotClockRunning = true;
      }

      return {
        ...prev,
        status: prev.status === 'setup' ? 'live' : prev.status,
        isClockRunning: shouldAutoPause ? false : prev.isClockRunning,
        shotClockSeconds: nextShotClock,
        isShotClockRunning: nextShotClockRunning,
        awayScore: newAwayScore,
        awayQuarterFouls: newAwayQuarterFouls,
        events: [newEvent, ...prev.events],
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Open interactive shot chart for basket scoring
  const handleOpenShotChartForBasket = (shot: PendingShot) => {
    setPendingShotPlacement(shot);
    setShowShotChart(true);
  };

  // Skip placing on court and log basket immediately
  const handleSkipShotLocation = () => {
    if (pendingShotPlacement) {
      if (pendingShotPlacement.isOpponentShot) {
        handleLogOpponentAction(
          pendingShotPlacement.actionType as any,
          pendingShotPlacement.playerNumber || undefined
        );
      } else {
        handleLogPlayerAction(pendingShotPlacement.playerId, pendingShotPlacement.actionType as StatActionType);
      }
      setPendingShotPlacement(null);
      setShowShotChart(false);
    }
  };

  // Log Shot with Exact Court Coordinates (Shot Chart Visual Logging)
  const handleLogShotWithLocation = (
    playerId: string,
    actionType: StatActionType,
    location: {
      x: number;
      y: number;
      zone: 'paint' | 'mid' | 'corner3_left' | 'corner3_right' | 'top3';
      made: boolean;
      points: number;
    },
    assistedByPlayerId?: string,
    basketOrigin?: BasketOriginType
  ) => {
    const isOpponent = playerId === 'opponent' || pendingShotPlacement?.isOpponentShot;
    const actionDef = ACTION_DEFINITIONS[actionType];
    const pointsToAdd = location.made ? location.points : 0;

    setGame(prev => {
      const onCourtIds = prev.players.filter(p => p.onCourt).map(p => p.id);

      if (isOpponent) {
        const isThree = actionType === 'OPP_3P' || location.points === 3;
        const newAwayScore = prev.awayScore + pointsToAdd;
        const oppNumber = pendingShotPlacement?.playerNumber;
        const oppSuffix = oppNumber ? ` (#${oppNumber})` : '';

        const newEvent: PlayEvent = {
          id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          gameId: prev.id,
          timestamp: Date.now(),
          quarter: prev.currentQuarter,
          gameSeconds: prev.currentSecondsRemaining,
          gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
          actionType: (isThree ? 'OPP_3P' : 'OPP_2P') as StatActionType,
          actionLabel: isThree ? `+3 Triple Rival${oppSuffix}` : `+2 Canasta Rival${oppSuffix}`,
          pointsAdded: pointsToAdd,
          isOpponentAction: true,
          opponentPlayerNumber: oppNumber,
          basketOrigin: basketOrigin || 'jugada',
          playersOnCourtIds: onCourtIds,
          shotLocation: location,
          scoreSnapshot: {
            home: prev.homeScore,
            away: newAwayScore,
          },
        };

        const updatedQuarterScores = prev.quarterScores.map(qs => {
          if (qs.quarter === prev.currentQuarter) {
            return {
              ...qs,
              away: qs.away + pointsToAdd,
            };
          }
          return qs;
        });

        const isMadeBasket = pointsToAdd > 0;
        return {
          ...prev,
          status: prev.status === 'setup' ? 'live' : prev.status,
          shotClockSeconds: isMadeBasket ? 24 : prev.shotClockSeconds,
          isShotClockRunning: isMadeBasket ? true : prev.isShotClockRunning,
          awayScore: newAwayScore,
          events: [newEvent, ...prev.events],
          quarterScores: updatedQuarterScores,
          updatedAt: new Date().toISOString(),
        };
      }

      const player = prev.players.find(p => p.id === playerId);
      if (!player) return prev;

      const newHomeScore = prev.homeScore + pointsToAdd;
      const assistant = assistedByPlayerId
        ? prev.players.find(p => p.id === assistedByPlayerId)
        : undefined;

      const newEvent: PlayEvent = {
        id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        gameId: prev.id,
        timestamp: Date.now(),
        quarter: prev.currentQuarter,
        gameSeconds: prev.currentSecondsRemaining,
        gameTimeFormatted: formatGameTime(prev.currentSecondsRemaining),
        playerId: player.id,
        playerName: player.name,
        playerNumber: player.number,
        actionType,
        actionLabel: actionDef?.label || actionType,
        pointsAdded: pointsToAdd,
        assistedByPlayerId: assistant?.id,
        assistedByPlayerName: assistant?.name,
        assistedByPlayerNumber: assistant?.number,
        isOpponentAction: false,
        basketOrigin: basketOrigin || 'jugada',
        playersOnCourtIds: onCourtIds,
        shotLocation: location,
        scoreSnapshot: {
          home: newHomeScore,
          away: prev.awayScore,
        },
      };

      const updatedQuarterScores = prev.quarterScores.map(qs => {
        if (qs.quarter === prev.currentQuarter) {
          return {
            ...qs,
            home: qs.home + pointsToAdd,
          };
        }
        return qs;
      });

      const isHomeMadeBasket = pointsToAdd > 0;
      return {
        ...prev,
        status: prev.status === 'setup' ? 'live' : prev.status,
        shotClockSeconds: isHomeMadeBasket ? 24 : prev.shotClockSeconds,
        isShotClockRunning: isHomeMadeBasket ? true : prev.isShotClockRunning,
        homeScore: newHomeScore,
        events: [newEvent, ...prev.events],
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });

    setPendingShotPlacement(null);
    setShowShotChart(false);
  };

  // Undo Last Action (Fully reverses score, player fouls, and quarter score)
  const handleUndoLastAction = () => {
    if (game.events.length === 0) return;

    const lastEvent = game.events[0];
    const remainingEvents = game.events.slice(1);

    setGame(prev => {
      let newHomeScore = prev.homeScore;
      let newAwayScore = prev.awayScore;
      let newHomeQuarterFouls = prev.homeQuarterFouls;
      let newAwayQuarterFouls = prev.awayQuarterFouls;

      if (lastEvent.isOpponentAction) {
        newAwayScore = Math.max(0, newAwayScore - lastEvent.pointsAdded);
        if (lastEvent.actionType === 'OPP_FOUL' && lastEvent.quarter === prev.currentQuarter) {
          newAwayQuarterFouls = Math.max(0, newAwayQuarterFouls - 1);
        }
      } else {
        newHomeScore = Math.max(0, newHomeScore - lastEvent.pointsAdded);
        const actionDef = ACTION_DEFINITIONS[lastEvent.actionType];
        if (actionDef?.category === 'fouls' && lastEvent.quarter === prev.currentQuarter) {
          newHomeQuarterFouls = Math.max(0, newHomeQuarterFouls - 1);
        }
      }

      // Recalculate quarter score
      const updatedQuarterScores = prev.quarterScores.map(qs => {
        if (qs.quarter === lastEvent.quarter) {
          return {
            ...qs,
            home: lastEvent.isOpponentAction ? qs.home : Math.max(0, qs.home - lastEvent.pointsAdded),
            away: lastEvent.isOpponentAction ? Math.max(0, qs.away - lastEvent.pointsAdded) : qs.away,
          };
        }
        return qs;
      });

      // Recalculate player fouls
      const updatedPlayers = prev.players.map(p => {
        if (p.id === lastEvent.playerId) {
          const actionDef = ACTION_DEFINITIONS[lastEvent.actionType];
          if (actionDef?.category === 'fouls') {
            const nextFouls = Math.max(0, p.foulsCount - 1);
            return {
              ...p,
              foulsCount: nextFouls,
              isFouledOut: nextFouls >= prev.settings.foulOutLimit,
            };
          }
        }
        return p;
      });

      return {
        ...prev,
        homeScore: newHomeScore,
        awayScore: newAwayScore,
        homeQuarterFouls: newHomeQuarterFouls,
        awayQuarterFouls: newAwayQuarterFouls,
        players: updatedPlayers,
        events: remainingEvents,
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Delete Specific Event from Play-by-Play or Fast Track
  const handleDeleteEvent = (eventId: string) => {
    const eventToDelete = game.events.find(e => e.id === eventId);
    if (!eventToDelete) return;

    setGame(prev => {
      const remainingEvents = prev.events.filter(e => e.id !== eventId);

      let newHomeScore = prev.homeScore;
      let newAwayScore = prev.awayScore;
      let newHomeQuarterFouls = prev.homeQuarterFouls;
      let newAwayQuarterFouls = prev.awayQuarterFouls;

      if (eventToDelete.isOpponentAction) {
        newAwayScore = Math.max(0, newAwayScore - eventToDelete.pointsAdded);
        if (eventToDelete.actionType === 'OPP_FOUL' && eventToDelete.quarter === prev.currentQuarter) {
          newAwayQuarterFouls = Math.max(0, newAwayQuarterFouls - 1);
        }
      } else {
        newHomeScore = Math.max(0, newHomeScore - eventToDelete.pointsAdded);
        const actionDef = ACTION_DEFINITIONS[eventToDelete.actionType];
        if (actionDef?.category === 'fouls' && eventToDelete.quarter === prev.currentQuarter) {
          newHomeQuarterFouls = Math.max(0, newHomeQuarterFouls - 1);
        }
      }

      // Recalculate quarter scores
      const updatedQuarterScores = prev.quarterScores.map(qs => {
        if (qs.quarter === eventToDelete.quarter) {
          return {
            ...qs,
            home: eventToDelete.isOpponentAction ? qs.home : Math.max(0, qs.home - eventToDelete.pointsAdded),
            away: eventToDelete.isOpponentAction ? Math.max(0, qs.away - eventToDelete.pointsAdded) : qs.away,
          };
        }
        return qs;
      });

      // Recalculate player fouls
      const updatedPlayers = prev.players.map(p => {
        if (p.id === eventToDelete.playerId) {
          const actionDef = ACTION_DEFINITIONS[eventToDelete.actionType];
          if (actionDef?.category === 'fouls') {
            const nextFouls = Math.max(0, p.foulsCount - 1);
            return {
              ...p,
              foulsCount: nextFouls,
              isFouledOut: nextFouls >= prev.settings.foulOutLimit,
            };
          }
        }
        return p;
      });

      return {
        ...prev,
        homeScore: newHomeScore,
        awayScore: newAwayScore,
        homeQuarterFouls: newHomeQuarterFouls,
        awayQuarterFouls: newAwayQuarterFouls,
        players: updatedPlayers,
        events: remainingEvents,
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Edit Specific Event from Play-by-Play, Fast Track, or History Modal
  const handleEditEvent = (updatedEvent: PlayEvent) => {
    setGame(prev => {
      const oldEvent = prev.events.find(e => e.id === updatedEvent.id);
      if (!oldEvent) return prev;

      const newEvents = prev.events.map(e => (e.id === updatedEvent.id ? updatedEvent : e));

      // 1. Calculate Score Deltas
      const oldHomePts = oldEvent.isOpponentAction ? 0 : (oldEvent.pointsAdded || 0);
      const newHomePts = updatedEvent.isOpponentAction ? 0 : (updatedEvent.pointsAdded || 0);
      const homeDelta = newHomePts - oldHomePts;
      const newHomeScore = Math.max(0, prev.homeScore + homeDelta);

      const oldAwayPts = oldEvent.isOpponentAction ? (oldEvent.pointsAdded || 0) : 0;
      const newAwayPts = updatedEvent.isOpponentAction ? (updatedEvent.pointsAdded || 0) : 0;
      const awayDelta = newAwayPts - oldAwayPts;
      const newAwayScore = Math.max(0, prev.awayScore + awayDelta);

      // 2. Quarter Team Fouls adjustment (if in current quarter)
      let newHomeQuarterFouls = prev.homeQuarterFouls;
      let newAwayQuarterFouls = prev.awayQuarterFouls;

      const oldDef = ACTION_DEFINITIONS[oldEvent.actionType];
      const newDef = ACTION_DEFINITIONS[updatedEvent.actionType];
      const oldWasHomeFoul = !oldEvent.isOpponentAction && oldDef?.category === 'fouls';
      const oldWasAwayFoul = oldEvent.isOpponentAction && oldEvent.actionType === 'OPP_FOUL';
      const newIsHomeFoul = !updatedEvent.isOpponentAction && newDef?.category === 'fouls';
      const newIsAwayFoul = updatedEvent.isOpponentAction && updatedEvent.actionType === 'OPP_FOUL';

      if (oldEvent.quarter === prev.currentQuarter) {
        if (oldWasHomeFoul) newHomeQuarterFouls = Math.max(0, newHomeQuarterFouls - 1);
        if (oldWasAwayFoul) newAwayQuarterFouls = Math.max(0, newAwayQuarterFouls - 1);
      }
      if (updatedEvent.quarter === prev.currentQuarter) {
        if (newIsHomeFoul) newHomeQuarterFouls = newHomeQuarterFouls + 1;
        if (newIsAwayFoul) newAwayQuarterFouls = newAwayQuarterFouls + 1;
      }

      // 3. Quarter Breakdown Scores
      const updatedQuarterScores = prev.quarterScores.map(qs => {
        let h = qs.home;
        let a = qs.away;
        if (qs.quarter === oldEvent.quarter) {
          if (oldEvent.isOpponentAction) {
            a = Math.max(0, a - (oldEvent.pointsAdded || 0));
          } else {
            h = Math.max(0, h - (oldEvent.pointsAdded || 0));
          }
        }
        if (qs.quarter === updatedEvent.quarter) {
          if (updatedEvent.isOpponentAction) {
            a = a + (updatedEvent.pointsAdded || 0);
          } else {
            h = h + (updatedEvent.pointsAdded || 0);
          }
        }
        return { ...qs, home: h, away: a };
      });

      // 4. Recalculate player fouls & foul-out status accurately from all events
      const updatedPlayers = prev.players.map(p => {
        const totalFouls = newEvents.filter(
          e => !e.isOpponentAction && e.playerId === p.id && ACTION_DEFINITIONS[e.actionType]?.category === 'fouls'
        ).length;
        const foulLimit = prev.settings?.foulOutLimit || 5;
        return {
          ...p,
          foulsCount: totalFouls,
          isFouledOut: totalFouls >= foulLimit,
        };
      });

      const validatedPlayers = ensureFivePlayersOnCourt(updatedPlayers, prev.settings?.foulOutLimit || 5);

      return {
        ...prev,
        homeScore: newHomeScore,
        awayScore: newAwayScore,
        homeQuarterFouls: newHomeQuarterFouls,
        awayQuarterFouls: newAwayQuarterFouls,
        players: validatedPlayers,
        events: newEvents,
        quarterScores: updatedQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Perform Player Substitution
  const handlePerformSubstitution = (playerOutId: string, playerInId: string) => {
    setGame(prev => {
      const updated = prev.players.map(p => {
        if (playerOutId && p.id === playerOutId) return { ...p, onCourt: false, currentStintSeconds: 0 };
        if (playerInId && p.id === playerInId) return { ...p, onCourt: true, currentStintSeconds: 0 };
        return p;
      });
      return {
        ...prev,
        players: ensureFivePlayersOnCourt(updated, prev.settings?.foulOutLimit || 5),
        updatedAt: new Date().toISOString(),
      };
    });
    if (playerInId) {
      setSelectedPlayerId(playerInId);
    }
  };

  // Perform Multiple Player Substitutions simultaneously
  const handlePerformMultipleSubstitutions = (subs: Array<{ playerOutId: string; playerInId: string }>) => {
    if (!subs || subs.length === 0) return;
    setGame(prev => {
      const outSet = new Set(subs.map(s => s.playerOutId).filter(Boolean));
      const inSet = new Set(subs.map(s => s.playerInId).filter(Boolean));
      const updated = prev.players.map(p => {
        if (outSet.has(p.id)) return { ...p, onCourt: false, currentStintSeconds: 0 };
        if (inSet.has(p.id)) return { ...p, onCourt: true, currentStintSeconds: 0 };
        return p;
      });
      return {
        ...prev,
        players: ensureFivePlayersOnCourt(updated, prev.settings?.foulOutLimit || 5),
        updatedAt: new Date().toISOString(),
      };
    });
    const lastInId = subs[subs.length - 1]?.playerInId;
    if (lastInId) {
      setSelectedPlayerId(lastInId);
    }
  };

  // Advance Quarter
  const handleNextQuarter = () => {
    playSound('buzzer', game.settings.soundEnabled);
    triggerHaptic('medium', game.settings.vibrationEnabled);

    setGame(prev => {
      const nextQ = prev.currentQuarter + 1;
      const totalQ = (prev.category?.toLowerCase().includes('escola') || prev.settings.quarterDurationMinutes === 8)
        ? 6
        : (prev.settings.totalQuarters || 4);
      const existingQuarterScores = [...prev.quarterScores];

      if (!existingQuarterScores.some(q => q.quarter === nextQ)) {
        existingQuarterScores.push({
          quarter: nextQ,
          quarterLabel: formatQuarterShort(nextQ, totalQ),
          home: 0,
          away: 0,
        });
      }

      return {
        ...prev,
        currentQuarter: nextQ,
        currentSecondsRemaining: prev.settings.quarterDurationMinutes * 60,
        shotClockSeconds: 24,
        isShotClockRunning: false,
        isClockRunning: false,
        homeQuarterFouls: 0,
        awayQuarterFouls: 0,
        homeTimeouts: 3,
        awayTimeouts: 3,
        quarterScores: existingQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Select Any Quarter (Forward or Backward)
  const handleSelectQuarter = (targetQuarter: number) => {
    playSound('buzzer', game.settings.soundEnabled);
    triggerHaptic('medium', game.settings.vibrationEnabled);

    setGame(prev => {
      const totalQ = (prev.category?.toLowerCase().includes('escola') || prev.settings.quarterDurationMinutes === 8)
        ? 6
        : (prev.settings.totalQuarters || 4);
      const existingQuarterScores = [...prev.quarterScores];

      if (!existingQuarterScores.some(q => q.quarter === targetQuarter)) {
        existingQuarterScores.push({
          quarter: targetQuarter,
          quarterLabel: formatQuarterShort(targetQuarter, totalQ),
          home: 0,
          away: 0,
        });
      }

      existingQuarterScores.sort((a, b) => a.quarter - b.quarter);

      // Recalculate fouls in target quarter
      const homeFoulsInQ = prev.events.filter(
        e => e.quarter === targetQuarter && !e.isOpponentAction && ACTION_DEFINITIONS[e.actionType]?.category === 'fouls'
      ).length;

      const awayFoulsInQ = prev.events.filter(
        e => e.quarter === targetQuarter && e.isOpponentAction && e.actionType === 'OPP_FOUL'
      ).length;

      return {
        ...prev,
        currentQuarter: targetQuarter,
        currentSecondsRemaining: prev.settings.quarterDurationMinutes * 60,
        shotClockSeconds: 24,
        isShotClockRunning: false,
        isClockRunning: false,
        homeQuarterFouls: homeFoulsInQ,
        awayQuarterFouls: awayFoulsInQ,
        quarterScores: existingQuarterScores,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Start New Game
  const handleStartNewGame = (newConfig: {
    homeTeamName: string;
    awayTeamName: string;
    category?: string;
    homeTeamLogo?: string;
    awayTeamLogo?: string;
    homeTeamColor?: string;
    awayTeamColor?: string;
    homeTeamId?: string;
    selectedRoster?: Player[];
    settings: GameSettings;
  }) => {
    // Save outgoing game only if it has recorded activity or was explicitly started
    if (hasRecordedMatchActivity(game)) {
      const pausedPrev: Game = { ...game, isClockRunning: false, isShotClockRunning: false };
      saveGameToLibrary(pausedPrev);
    }
    setPendingNewGameTeamId(null);

    // Prepare fresh roster from selected recorded team or matched registered team
    let initialPlayers: Player[];
    let foundTeam = newConfig.homeTeamId ? teams.find(t => t.id === newConfig.homeTeamId) : undefined;

    if (newConfig.selectedRoster && newConfig.selectedRoster.length > 0) {
      initialPlayers = newConfig.selectedRoster.map(p => ({
        ...p,
        foulsCount: 0,
        isFouledOut: false,
        minutesPlayedSeconds: 0,
        quarterSeconds: {},
      }));
    } else if (foundTeam && foundTeam.roster.length > 0) {
      initialPlayers = foundTeam.roster.map(p => ({
        ...p,
        foulsCount: 0,
        isFouledOut: false,
        minutesPlayedSeconds: 0,
        quarterSeconds: {},
      }));
    } else {
      initialPlayers = game.players.map(p => ({ ...p, foulsCount: 0, isFouledOut: false, minutesPlayedSeconds: 0, quarterSeconds: {} }));
    }

    if (!foundTeam) {
      foundTeam = resolveOwningTeamForGame(
        {
          id: 'new-game-probe',
          homeTeamName: newConfig.homeTeamName,
          category: newConfig.category,
          players: initialPlayers,
          events: [],
        } as Game,
        teams,
        activeTeamId
      );
    }

    const resolvedTeamId = newConfig.homeTeamId || foundTeam?.id;

    if (resolvedTeamId) {
      setActiveTeamId(resolvedTeamId);
      setActiveTeamIdState(resolvedTeamId);
    }

    const resolvedCategory = newConfig.category?.trim() || foundTeam?.category?.trim() || game.category?.trim() || 'Senior Masculino';

    const freshGame: Game = {
      id: `game-${Date.now()}`,
      teamId: resolvedTeamId,
      category: resolvedCategory,
      title: 'Partido en Directo',
      date: new Date().toLocaleDateString('es-ES', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }),
      homeTeamName: newConfig.homeTeamName,
      awayTeamName: newConfig.awayTeamName,
      homeTeamLogo: newConfig.homeTeamLogo,
      awayTeamLogo: newConfig.awayTeamLogo,
      homeTeamColor: newConfig.homeTeamColor || '#f97316',
      awayTeamColor: newConfig.awayTeamColor || '#3b82f6',
      homeScore: 0,
      awayScore: 0,
      currentQuarter: 1,
      currentSecondsRemaining: newConfig.settings.quarterDurationMinutes * 60,
      isClockRunning: false,
      homeTimeouts: 3,
      awayTimeouts: 3,
      homeQuarterFouls: 0,
      awayQuarterFouls: 0,
      status: 'live',
      settings: {
        ...newConfig.settings,
        totalQuarters: (Boolean(resolvedCategory?.toLowerCase().includes('escola')) || newConfig.settings.quarterDurationMinutes === 8)
          ? 6
          : (newConfig.settings.totalQuarters || 4),
      },
      players: initialPlayers,
      events: [],
      quarterScores: Array.from(
        {
          length: (Boolean(resolvedCategory?.toLowerCase().includes('escola')) || newConfig.settings.quarterDurationMinutes === 8)
            ? 6
            : (newConfig.settings.totalQuarters || 4),
        },
        (_, i) => {
          const tQ = (Boolean(resolvedCategory?.toLowerCase().includes('escola')) || newConfig.settings.quarterDurationMinutes === 8)
            ? 6
            : (newConfig.settings.totalQuarters || 4);
          return {
            quarter: i + 1,
            quarterLabel: formatQuarterShort(i + 1, tQ),
            home: 0,
            away: 0,
          };
        }
      ),
      updatedAt: new Date().toISOString(),
    };

    try {
      const serialized = JSON.stringify(freshGame);
      localStorage.setItem(STORAGE_KEY, serialized);
      localStorage.setItem(CURRENT_GAME_BACKUP_KEY, serialized);
    } catch {}
    hadPersistedGameOnBootRef.current = true;
    setGame(freshGame);
    saveGameToLibrary(freshGame);
    setActiveTab('live');
  };

  // Toggle Modo Pista (Battery Saver & Muted Mode)
  const toggleCourtMode = () => {
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);
    const isExitingCourtMode = Boolean(game.settings.courtMode);
    const hasMatchContent = hasRecordedMatchActivity(game);

    if (hasMatchContent) {
      saveOrUpdateGameInLibrary(game);
      setLibraryGames(getSavedGamesFromStorage());
      syncEngine.saveAndSyncMatch(game, { immediate: true });
    }

    setGame(prev => {
      const next: Game = {
        ...prev,
        updatedAt: new Date().toISOString(),
        settings: {
          ...prev.settings,
          courtMode: !prev.settings.courtMode,
        },
      };
      persistGameSnapshotLocally(next);
      return next;
    });

    if (isExitingCourtMode && (game.status === 'finished' || activeTab === 'teams')) {
      setActiveTab('live');
    }
  };

  // Unified match loader: saves outgoing unfinished match, resolves freshest snapshot of target match, pauses clocks, and syncs
  const loadAndActivateMatch = (loadedGame: Game, opts?: { stampUpdatedAt?: boolean }) => {
    if (game.id && game.id !== loadedGame.id && hasRecordedMatchActivity(game)) {
      const pausedOutgoing: Game = { ...game, isClockRunning: false, isShotClockRunning: false };
      saveOrUpdateGameInLibrary(pausedOutgoing);
    }

    const fromStorage = getSavedGamesFromStorage().find(g => g.id === loadedGame.id);
    const sameActive = game.id === loadedGame.id ? game : null;
    let freshest = resolveFreshestMatch(loadedGame, fromStorage);
    if (sameActive) {
      freshest = resolveFreshestMatch(freshest, sameActive);
    }

    if (freshest.teamId) {
      setActiveTeamId(freshest.teamId);
      setActiveTeamIdState(freshest.teamId);
    }
    setTeams(getRegisteredTeams());
    hadPersistedGameOnBootRef.current = true;

    setGame(prev => {
      const nextGame: Game = {
        ...freshest,
        isClockRunning: false,
        isShotClockRunning: false,
        players: ensureFivePlayersOnCourt(freshest.players, freshest.settings?.foulOutLimit || 5),
        updatedAt: opts?.stampUpdatedAt ? new Date().toISOString() : (freshest.updatedAt || new Date().toISOString()),
        settings: {
          ...freshest.settings,
          courtMode: prev.settings?.courtMode || Boolean(freshest.settings?.courtMode),
        },
      };
      persistGameSnapshotLocally(nextGame);
      saveGameToLibrary(nextGame);
      if ((deviceRoleRef.current || deviceRole) === 'recorder') {
        syncEngine.saveAndSyncMatch(nextGame, { immediate: true });
      }
      return nextGame;
    });
    setSelectedPlayerId(freshest.players.find(p => p.onCourt)?.id || freshest.players[0]?.id || null);
    setLibraryGames(getSavedGamesFromStorage());
    setActiveTab('live');
  };

  const recentEvent = game.events.length > 0 ? game.events[0] : null;
  const isCourtMode = Boolean(game.settings.courtMode);

  // Screen Wake Lock (Anti-bloqueo móvil en pista y registro en directo)
  useScreenWakeLock((isCourtMode || activeTab === 'live') && game.settings.keepScreenAwake !== false);

  // Dedicated Spectator Live View for other devices connected via QR code
  // Only shows live result, scoreboard and proposed player stats with zero menu access
  if (deviceRole === 'spectator' || deviceRole === 'monitor') {
    return (
      <LiveMatchSpectatorView
        game={game}
        isConnecting={isSpectatorConnecting}
        connectionError={spectatorConnectionError}
        onExitSpectator={handleExitSpectator}
        onRetry={() => {
          const params = new URLSearchParams(window.location.search);
          const pairCode = params.get('pair') || params.get('code');
          const matchId = params.get('match') || params.get('matchId') || params.get('id');
          handleConnectSpectator(pairCode, matchId);
        }}
        onConnectCode={(code) => {
          handleConnectSpectator(code, null);
        }}
        onRefresh={async () => {
          const targetId = watchedMatchId || game.id;
          if (targetId) {
            await syncEngine.checkWatchedMatchUpdate(targetId, { forceCloud: true });
          }
        }}
      />
    );
  }

  return (
    <div className={`${isCourtMode ? 'h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#070c1e] text-slate-100' : 'h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#090f23] text-slate-100'} flex flex-col selection:bg-orange-500 selection:text-white w-full max-w-full relative`}>
      {/* 1. If Court Mode is Active: Show Ultra-Clean Bench Tactile Console */}
      {isCourtMode ? (
        <CourtBenchMode
          game={game}
          onUpdateGame={handleUpdateGame}
          onLogPlayerAction={handleLogPlayerAction}
          onAttachAssist={handleAttachAssistToLastEvent}
          onUndoLastAction={handleUndoLastAction}
          onDeleteEvent={handleDeleteEvent}
          onEditEvent={setEditingPlayEvent}
          onOpenSubstitutionModal={handleOpenSubstitutionModal}
          onOpenRosterModal={() => setShowRosterModal(true)}
          onPerformSubstitution={handlePerformSubstitution}
          selectedPlayerId={selectedPlayerId}
          onSelectPlayer={setSelectedPlayerId}
          recentEvent={recentEvent}
          onToggleCourtMode={toggleCourtMode}
          onLogOpponentAction={handleLogOpponentAction}
          onOpenShotChart={() => {
            setPendingShotPlacement(null);
            setShowShotChart(true);
          }}
          onOpenOfficialSheet={() => setShowOfficialSheet(true)}
          onOpenShotChartForBasket={handleOpenShotChartForBasket}
          onOpenFoulResolutionModal={setFoulResolutionData}
          onOpenTutorial={() => setShowTutorialModal(true)}
          onOpenCloudSync={() => openSyncPairingModal('emit')}
          onOpenTacticalBoard={() => setShowTacticalBoardModal(true)}
          onOpenSpectatorQR={() => setShowSpectatorQRModal(true)}
          onOpenNewGameModal={() => setShowNewGameModal(true)}
          onOpenPWAInstall={() => setShowPWAInstallModal(true)}
          onOpenSettings={() => setShowGameSettingsModal(true)}
          onToggleBatterySaver={handleToggleBatterySaver}
          onGoToTeams={() => {
            const hasMatchContent = hasRecordedMatchActivity(game);
            if (hasMatchContent) {
              const resolved = resolveGameTeamAssignment({
                ...game,
                isClockRunning: false,
                isShotClockRunning: false,
              });
              saveOrUpdateGameInLibrary(resolved);
              syncEngine.saveAndSyncMatch(resolved, { immediate: true });
            }
            setGame(prev => {
              const next: Game = {
                ...prev,
                isClockRunning: false,
                isShotClockRunning: false,
                updatedAt: new Date().toISOString(),
                settings: {
                  ...prev.settings,
                  courtMode: false,
                },
              };
              persistGameSnapshotLocally(next);
              return next;
            });
            setLibraryGames(getSavedGamesFromStorage());
            setTeams(getRegisteredTeams());
            setActiveTab('teams');
          }}
        />
      ) : (
        <>
          {/* Clean, Simple & Unified Navigation Header */}
          <header className="h-14 bg-gradient-to-r from-[#0c1633] via-[#101b3d] to-[#0c1633] border-b border-blue-900/60 shadow-lg flex items-center justify-between px-3 sm:px-5 shrink-0 sticky top-0 z-40 w-full">
            {/* Left: Brand + Active Team/Category */}
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  if (hasRecordedMatchActivity(game)) {
                    saveOrUpdateGameInLibrary(game);
                  }
                  setLibraryGames(getSavedGamesFromStorage());
                  setTeams(getRegisteredTeams());
                  setActiveTab('teams');
                }}
                className="flex items-center gap-1.5 hover:opacity-90 transition shrink-0"
                title="Ir a Equipos"
              >
                <div className="w-7 h-7 rounded-lg bg-orange-600/20 border border-orange-500/40 flex items-center justify-center text-orange-400">
                  <Shield className="w-3.5 h-3.5" />
                </div>
                <span className="text-sm sm:text-base font-black tracking-tight text-white uppercase hidden xs:inline">
                  BasketStats <span className="text-orange-500 font-mono text-xs">PRO</span>
                </span>
              </button>

              {/* Active Team / Category Selector Chip */}
              <button
                id="open-teams-modal-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setShowTeamModal(true);
                }}
                className="flex items-center gap-1.5 bg-[#091129] hover:bg-[#132047] px-2 py-1 rounded-lg border border-blue-900/60 hover:border-orange-500/60 text-xs font-mono transition shadow-sm min-w-0"
                title="Cambiar de equipo o categoría"
              >
                <span className="w-2 h-2 rounded-full bg-orange-500 shrink-0" />
                <span className="text-white font-bold truncate max-w-[85px] xs:max-w-[110px] sm:max-w-[140px]">
                  {teams.find(t => t.id === activeTeamId)?.name || game.homeTeamName}
                </span>
                {teams.find(t => t.id === activeTeamId)?.category && (
                  <span className="text-[10px] text-orange-400 font-normal hidden sm:inline truncate max-w-[90px]">
                    • {teams.find(t => t.id === activeTeamId)?.category}
                  </span>
                )}
                <span className="text-[9px] text-gray-400">▼</span>
              </button>
            </div>

            {/* Center / Navigation Tabs */}
            <nav className="flex items-center gap-1 font-mono text-xs font-bold">
              <button
                id="nav-tab-teams"
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  if (hasRecordedMatchActivity(game)) {
                    saveOrUpdateGameInLibrary(game);
                    setLibraryGames(getSavedGamesFromStorage());
                  }
                  setActiveTab('teams');
                }}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition flex items-center gap-1 ${
                  activeTab === 'teams'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-gray-300 hover:text-white hover:bg-neutral-800'
                }`}
              >
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Equipos</span>
              </button>

              <button
                id="nav-tab-match"
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setActiveTab('live');
                }}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition flex items-center gap-1 ${
                  activeTab === 'live' || activeTab === 'charts' || activeTab === 'playbyplay'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-gray-300 hover:text-white hover:bg-neutral-800'
                }`}
              >
                <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                <span className="hidden sm:inline">Partido</span>
              </button>

              <button
                id="nav-tab-stats"
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setActiveTab('stats');
                  setStatsSubMode('accumulated');
                  setLibraryGames(getSavedGamesFromStorage());
                }}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition flex items-center gap-1 ${
                  activeTab === 'stats'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-gray-300 hover:text-white hover:bg-neutral-800'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Estadísticas</span>
              </button>

              <button
                id="nav-tab-library"
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setShowLibraryModal(true);
                }}
                className="px-2.5 sm:px-3 py-1.5 rounded-lg text-gray-300 hover:text-white hover:bg-neutral-800 transition flex items-center gap-1"
              >
                <Library className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="hidden sm:inline">Biblioteca</span>
              </button>

              {(currentUser.isMasterAdmin || currentUser.role === 'admin') && (
                <button
                  id="nav-tab-live-matches"
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    setShowLiveMatchesModal(true);
                  }}
                  className="px-2 sm:px-2.5 py-1.5 rounded-lg text-red-300 hover:text-white bg-red-950/40 hover:bg-red-900/60 border border-red-500/40 transition flex items-center gap-1.5 font-bold shadow-xs"
                  title="Supervisar partidos en directo tomados por las diferentes mesas"
                >
                  <Tv className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-ping" />
                    <span className="hidden md:inline">En Directo</span>
                  </span>
                </button>
              )}
            </nav>

            {/* Right: Cloud Sync Traffic Light, Pairing QR, Court Mode Button & Quick Actions Menu */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Traffic Light Semáforo de Sincronización */}
              <SyncStatusBar
                deviceRole={deviceRole}
                onOpenSyncModal={() => openSyncPairingModal('emit')}
              />

              {/* Botón rápido Vincular Tablet / Mesa por PIN o Red */}
              <button
                type="button"
                id="header-quick-pair-btn"
                onClick={() => openSyncPairingModal('emit')}
                className="hidden sm:flex px-2 py-1.5 rounded-lg bg-[#0E224A] hover:bg-[#16356E] text-cyan-300 border border-cyan-500/50 text-xs font-mono font-bold items-center gap-1 transition active:scale-95 shadow-sm"
                title="Vincular Tablet con la Mesa de Control u Ordenador mediante Código PIN o Red Local"
              >
                <Radio className="w-3.5 h-3.5 text-cyan-400" />
                <span className="text-[11px]">Vincular Mesa</span>
              </button>

              {/* Multi-Device Access Management Button */}
              <button
                id="access-control-btn"
                onClick={() => setShowAccessModal(true)}
                className={`px-2 py-1.5 rounded-lg border text-xs font-mono font-bold flex items-center gap-1.5 transition active:scale-95 shrink-0 ${
                  currentUserRole === 'admin'
                    ? 'bg-amber-950/60 border-amber-500/60 text-amber-300 hover:bg-amber-900/80'
                    : 'bg-blue-950/60 border-blue-500/60 text-blue-300 hover:bg-blue-900/80'
                }`}
                title="Gestión de Acceso a otros dispositivos (PIN y roles: Administrador o Mesa)"
              >
                <Shield className="w-3.5 h-3.5" />
                <span className="hidden sm:inline text-[11px]">
                  {currentUserRole === 'admin' ? 'Admin' : 'Mesa'}
                </span>
              </button>

              {/* Botón Enviar a Coach Pinety */}
              <button
                type="button"
                id="header-pinety-sync-btn"
                onClick={async () => {
                  playSound('click', game.settings.soundEnabled);
                  triggerHaptic('medium', game.settings.vibrationEnabled);
                  setIsSyncingWithPinety(true);
                  await sendMatchToCoachPinety(game, { force: true });
                  setIsSyncingWithPinety(false);
                  setPinetyModalGame(game);
                  setShowCoachPinetyModal(true);
                }}
                disabled={isSyncingWithPinety}
                className="hidden sm:flex px-2 sm:px-2.5 py-1.5 rounded-lg bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/60 text-emerald-300 hover:text-white text-xs font-mono font-bold items-center gap-1.5 transition active:scale-95 shadow-sm shrink-0"
                title="Sincronizar y transferir este partido a Coach Pinety (Nube, QR o JSON)"
              >
                {isSyncingWithPinety ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-300" />
                ) : (
                  <Send className="w-3.5 h-3.5 text-emerald-400" />
                )}
                <span className="hidden md:inline text-[11px]">Coach Pinety</span>
              </button>

              <button
                id="install-pwa-header-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  triggerHaptic('medium', game.settings.vibrationEnabled);
                  setShowPWAInstallModal(true);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-orange-600 via-amber-600 to-orange-500 hover:from-orange-500 hover:to-amber-500 text-slate-950 text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition active:scale-95 shadow-md shadow-orange-950/40 shrink-0 border border-amber-300/80"
                title="Descargar e instalar BasketStats en la tablet (icono en pantalla de inicio)"
              >
                <Download className="w-3.5 h-3.5 text-slate-950 stroke-[2.5] shrink-0" />
                <span className="text-[11px] font-black hidden sm:inline">Instalar App</span>
                <span className="text-[11px] font-black sm:hidden">Instalar</span>
              </button>

              <button
                id="toggle-court-mode-btn"
                onClick={toggleCourtMode}
                className="px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black text-xs font-black uppercase tracking-wider flex items-center gap-1 transition active:scale-95 shadow-md shrink-0"
                title="Entrar a Modo Pista para anotar rápido en banquillo"
              >
                <Zap className="w-3.5 h-3.5 fill-black shrink-0" />
                <span className="text-[11px] font-black">Pista</span>
              </button>

              {/* Menu Dropdown Toggle */}
              <div className="relative">
                <button
                  id="quick-menu-btn"
                  onClick={() => setShowMobileHeaderMenu(!showMobileHeaderMenu)}
                  className="p-1.5 rounded-lg bg-[#16356e] hover:bg-[#1e458e] text-amber-300 border border-[#203a70] flex items-center justify-center transition shadow"
                  title="Opciones y herramientas"
                >
                  <MoreVertical className="w-4 h-4 text-amber-300" />
                </button>

                {showMobileHeaderMenu && (
                  <>
                    <div
                      className="fixed inset-0 z-40 bg-[#060f22]/85 transition-opacity"
                      onClick={() => setShowMobileHeaderMenu(false)}
                    />
                    <div className="absolute right-0 top-full mt-2 w-72 sm:w-80 bg-[#0d1633] border border-blue-800/80 rounded-2xl shadow-2xl p-2.5 z-50 flex flex-col gap-2 animate-in fade-in slide-in-from-top-2 duration-200 max-h-[calc(100dvh-7.5rem)] overflow-y-auto">
                      {/* Prominent Accessible Close Header */}
                      <div className="flex items-center justify-between px-2 py-1 pb-2 border-b border-blue-900/60">
                        <div className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                          <span className="text-xs font-black uppercase tracking-wider text-slate-100 font-mono">
                            Menú de Opciones
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowMobileHeaderMenu(false)}
                          aria-label="Cerrar menú"
                          className="px-2.5 py-1 rounded-lg bg-blue-950/80 hover:bg-blue-900 active:bg-blue-800 text-slate-200 hover:text-white border border-blue-700/60 flex items-center gap-1.5 text-xs font-bold transition shadow-sm"
                        >
                          <X className="w-4 h-4 text-orange-400" />
                          <span>Cerrar</span>
                        </button>
                      </div>

                      {/* CATEGORÍA 1: ACCIONES DE PARTIDO */}
                      <div className="space-y-1">
                        <div className="px-2 text-[10px] font-mono font-bold uppercase tracking-wider text-orange-400/90 flex items-center gap-1.5">
                          <Play className="w-3 h-3 fill-orange-400" />
                          <span>Acciones de Partido</span>
                        </div>
                        <div className="grid grid-cols-1 gap-0.5">
                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowNewGameModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-orange-400 text-xs font-bold text-left transition"
                          >
                            <PlusCircle className="w-4 h-4 text-orange-500 shrink-0" />
                            <span>Nuevo Partido</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowShareModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Share2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>Compartir Acta Oficial</span>
                          </button>

                          <button
                            onClick={async () => {
                              setShowMobileHeaderMenu(false);
                              playSound('click', game.settings.soundEnabled);
                              triggerHaptic('medium', game.settings.vibrationEnabled);
                              setIsSyncingWithPinety(true);
                              await sendMatchToCoachPinety(game, { force: true });
                              setIsSyncingWithPinety(false);
                              setPinetyModalGame(game);
                              setShowCoachPinetyModal(true);
                            }}
                            disabled={isSyncingWithPinety}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/80 border border-emerald-500/50 text-emerald-300 text-xs font-bold text-left transition"
                          >
                            {isSyncingWithPinety ? (
                              <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
                            ) : (
                              <Send className="w-4 h-4 text-emerald-400 shrink-0" />
                            )}
                            <span>Enviar a Coach Pinety</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowShotChart(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Crosshair className="w-4 h-4 text-orange-400 shrink-0" />
                            <span>Carta de Tiro Interactiva</span>
                          </button>

                          <button
                            id="menu-tactical-board-btn"
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowTacticalBoardModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-amber-300 text-xs font-bold text-left transition"
                          >
                            <span className="text-sm shrink-0">📋</span>
                            <span>Pizarra Táctica (Entrenador)</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              toggleCourtMode();
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Zap className="w-4 h-4 text-amber-400 shrink-0" />
                            <span>Modo Pista y Banquillo</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowAICoachModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Brain className="w-4 h-4 text-purple-400 shrink-0" />
                            <span>Scout Táctico con IA</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowRecoveryModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-rose-300 text-xs font-semibold text-left transition"
                          >
                            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                            <span>Recuperar Partido (Brafa / Bóveda)</span>
                          </button>
                        </div>
                      </div>

                      {/* SEPARADOR VISUAL */}
                      <div className="h-px bg-gray-800 my-0.5" />

                      {/* CATEGORÍA 2: GESTIÓN DE EQUIPO */}
                      <div className="space-y-1">
                        <div className="px-2 text-[10px] font-mono font-bold uppercase tracking-wider text-blue-400/90 flex items-center gap-1.5">
                          <Users className="w-3 h-3 text-blue-400" />
                          <span>Gestión de Equipo</span>
                        </div>
                        <div className="grid grid-cols-1 gap-0.5">
                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowRosterModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Users className="w-4 h-4 text-blue-400 shrink-0" />
                            <span>Gestionar Plantilla</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              if (hasRecordedMatchActivity(game)) {
                                saveOrUpdateGameInLibrary(game);
                                setLibraryGames(getSavedGamesFromStorage());
                              }
                              setActiveTab('teams');
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <FolderKanban className="w-4 h-4 text-indigo-400 shrink-0" />
                            <span>Directorio de Equipos</span>
                          </button>

                          {/* Subscriptores y Clientes (Exclusivo Perfil Master con isMasterAdmin) */}
                          {currentUser.isMasterAdmin && (
                            <button
                              id="menu-subscribers-btn"
                              onClick={() => {
                                setShowMobileHeaderMenu(false);
                                setShowSubscribersModal(true);
                              }}
                              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-amber-950/40 bg-amber-950/20 border border-amber-500/30 text-amber-200 text-xs font-bold text-left transition"
                            >
                              <div className="flex items-center gap-2.5">
                                <Crown className="w-4 h-4 text-amber-400 shrink-0" />
                                <span>Subscriptores y Licencias</span>
                              </div>
                              <span className="text-[9px] font-mono font-bold bg-amber-500 text-black px-1.5 py-0.5 rounded shadow-xs">
                                MASTER
                              </span>
                            </button>
                          )}

                          {/* Partidos en Directo de Mesas (Exclusivo Admin / Master) */}
                          {(currentUser.isMasterAdmin || currentUser.role === 'admin') && (
                            <button
                              id="menu-live-matches-btn"
                              onClick={() => {
                                setShowMobileHeaderMenu(false);
                                setShowLiveMatchesModal(true);
                              }}
                              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-red-950/50 bg-red-950/25 border border-red-500/40 text-red-200 text-xs font-bold text-left transition"
                            >
                              <div className="flex items-center gap-2.5">
                                <Tv className="w-4 h-4 text-red-400 shrink-0" />
                                <span>Partidos en Directo (Mesas)</span>
                              </div>
                              <span className="text-[9px] font-mono font-bold bg-red-600 text-white px-1.5 py-0.5 rounded shadow-xs flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                EN VIVO
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* SEPARADOR VISUAL */}
                      <div className="h-px bg-gray-800 my-0.5" />

                      {/* CATEGORÍA 3: SINCRONIZACIÓN Y AJUSTES */}
                      <div className="space-y-1">
                        <div className="px-2 text-[10px] font-mono font-bold uppercase tracking-wider text-cyan-400/90 flex items-center gap-1.5">
                          <Cloud className="w-3 h-3 text-cyan-400" />
                          <span>Sincronización y Ajustes</span>
                        </div>
                        <div className="grid grid-cols-1 gap-0.5">
                          <button
                            id="menu-pwa-install-btn"
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowPWAInstallModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-orange-950/50 hover:bg-orange-900/70 border border-orange-500/60 text-orange-200 text-xs font-bold text-left transition shadow-xs"
                          >
                            <Download className="w-4 h-4 text-orange-400 shrink-0" />
                            <div>
                              <div className="font-bold text-white flex items-center gap-1.5">
                                <span>Descargar en la Tablet</span>
                                <span className="bg-orange-500 text-slate-950 text-[9px] font-black px-1.5 py-0.2 rounded-full">PWA</span>
                              </div>
                              <div className="text-[10px] text-orange-300 font-normal">Crear icono en la pantalla de inicio</div>
                            </div>
                          </button>

                          <button
                            id="menu-spectator-qr-btn"
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowSpectatorQRModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-cyan-300 text-xs font-bold text-left transition"
                          >
                            <QrCode className="w-4 h-4 text-cyan-400 animate-pulse shrink-0" />
                            <span>QR Seguidores en Vivo (Afición)</span>
                          </button>

                          <button
                            id="menu-sync-pairing-btn"
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              openSyncPairingModal('emit');
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-cyan-300 text-xs font-bold text-left transition"
                          >
                            <Radio className="w-4 h-4 text-cyan-400 shrink-0" />
                            <span>Vincular Tablet ↔ Mesa (PIN)</span>
                          </button>

                          <button
                            id="menu-sync-import-json-btn"
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              openSyncPairingModal('import');
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-emerald-300 text-xs font-bold text-left transition"
                          >
                            <FileJson className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>Importar JSON (Partido / Backup)</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowCloudBackupModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Cloud className="w-4 h-4 text-cyan-400 shrink-0" />
                            <span>Sincronización en la Nube</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowAccessModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <Shield className="w-4 h-4 text-cyan-400 shrink-0" />
                            <span>Acceso Otros Dispositivos (PIN)</span>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowGameSettingsModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-amber-300 text-xs font-bold text-left transition"
                          >
                            <Settings className="w-4 h-4 text-amber-400 shrink-0" />
                            <div className="flex-1">
                              <div className="flex items-center justify-between">
                                <span>Ajustes y Ahorro Batería</span>
                                <span className={`text-[9px] font-mono font-bold px-1.5 py-0.2 rounded ${
                                  isBatterySaverActive ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
                                }`}>
                                  {isBatterySaverActive ? '1s' : '100ms'}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 font-normal">Tasa de refresco y energía</div>
                            </div>
                          </button>

                          <button
                            onClick={() => {
                              setShowMobileHeaderMenu(false);
                              setShowTutorialModal(true);
                            }}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <HelpCircle className="w-4 h-4 text-cyan-400 shrink-0" />
                            <span>Tutorial y Guía de Uso</span>
                          </button>

                          <button
                            onClick={() => {
                              setGame(prev => ({
                                ...prev,
                                updatedAt: new Date().toISOString(),
                                settings: {
                                  ...prev.settings,
                                  soundEnabled: !prev.settings.soundEnabled,
                                },
                              }));
                            }}
                            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-neutral-800 text-gray-200 text-xs font-semibold text-left transition"
                          >
                            <div className="flex items-center gap-2.5">
                              {game.settings.soundEnabled ? (
                                <Volume2 className="w-4 h-4 text-orange-400 shrink-0" />
                              ) : (
                                <VolumeX className="w-4 h-4 text-gray-500 shrink-0" />
                              )}
                              <span>Audio y Silbato</span>
                            </div>
                            <span className="text-[10px] font-mono text-gray-400 font-bold">
                              {game.settings.soundEnabled ? 'ON' : 'OFF'}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </header>

          {/* Scrollable Main Content Container */}
          <div className="flex-1 min-h-0 h-full overflow-y-auto overscroll-contain flex flex-col bg-[#090f23]">
          {/* Active Cloud Match Alert Banner (e.g. tablet is recording match) */}
          {activeCloudMatchNotice && activeCloudMatchNotice.activeGameId !== game.id && (
            <div className="bg-gradient-to-r from-blue-950 via-[#131A29] to-blue-950 border-b border-blue-500/50 px-3 sm:px-6 py-2 flex items-center justify-between gap-3 text-xs text-blue-200 sticky top-0 z-30 shadow-lg animate-in slide-in-from-top duration-300 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-2.5 w-2.5 relative shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-blue-500" />
                </span>
                <span className="truncate">
                  <strong className="text-white font-bold">
                    {activeCloudMatchNotice.status === 'live' ? 'Partido en directo en Tablet:' : 'Partido en la nube:'}
                  </strong>{' '}
                  {activeCloudMatchNotice.homeTeamName} {activeCloudMatchNotice.homeScore} - {activeCloudMatchNotice.awayScore} {activeCloudMatchNotice.awayTeamName}{' '}
                  <span className="text-blue-400 font-mono font-bold">(Q{activeCloudMatchNotice.currentQuarter} • {formatGameTime(activeCloudMatchNotice.currentSecondsRemaining)})</span>
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleLoadCloudGame(activeCloudMatchNotice.activeGameId)}
                  className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold transition flex items-center gap-1.5 shadow active:scale-95"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>Cargar en este equipo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveCloudMatchNotice(null)}
                  className="text-gray-400 hover:text-white p-1"
                  title="Descartar aviso"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Main Scoreboard Header (only when in match) */}
          {activeTab !== 'teams' && (
            <ScoreHeader
              game={game}
              onUpdateGame={handleUpdateGame}
              onAdjustScore={handleAdjustScore}
              onLogOpponentAction={handleLogOpponentAction}
              onNextQuarter={handleNextQuarter}
              onSelectQuarter={handleSelectQuarter}
              selectedPlayerId={selectedPlayerId}
              onSelectPlayer={setSelectedPlayerId}
              onOpenShotChart={() => setShowShotChart(true)}
              onOpenOfficialSheet={() => setShowOfficialSheet(true)}
              isEditingFinishedGame={isEditingFinishedGame}
              onToggleEditFinishedGame={() => setIsEditingFinishedGame(prev => !prev)}
              deviceRole={deviceRole}
              onOpenSyncModal={() => openSyncPairingModal('emit')}
              onOpenNewGameModal={() => setShowNewGameModal(true)}
              onOpenPWAInstall={() => setShowPWAInstallModal(true)}
              onOpenSettings={() => setShowGameSettingsModal(true)}
              onToggleBatterySaver={handleToggleBatterySaver}
            />
          )}

          {/* Match In-Screen Sub-Navigation when inside a game */}
          {activeTab !== 'teams' && activeTab !== 'stats' && activeTab !== 'scout' && (
            <div className="bg-gradient-to-r from-[#0c1633] via-[#0f1b3d] to-[#0c1633] border-b border-blue-900/60 px-3 sm:px-6 py-1.5 shrink-0 sticky top-0 z-30 shadow-sm">
              <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 overflow-x-auto scrollbar-none">
                <div className="flex items-center gap-1 font-mono text-xs font-bold">
                  <button
                    onClick={() => setActiveTab('live')}
                    className={`px-3 py-1 rounded-lg transition flex items-center gap-1 uppercase ${
                      activeTab === 'live'
                        ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md shadow-orange-500/20 font-black'
                        : 'text-slate-300 hover:text-white hover:bg-blue-900/40'
                    }`}
                  >
                    <Flame className="w-3 h-3 text-orange-400" />
                    <span>Mesa Directo</span>
                  </button>

                  <button
                    onClick={() => setActiveTab('charts')}
                    className={`px-3 py-1 rounded-lg transition flex items-center gap-1 uppercase ${
                      activeTab === 'charts'
                        ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md shadow-orange-500/20 font-black'
                        : 'text-slate-300 hover:text-white hover:bg-blue-900/40'
                    }`}
                  >
                    <PieChart className="w-3 h-3 text-sky-400" />
                    <span>Tiros</span>
                  </button>

                  <button
                    onClick={() => setActiveTab('playbyplay')}
                    className={`px-3 py-1 rounded-lg transition flex items-center gap-1 uppercase ${
                      activeTab === 'playbyplay'
                        ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md shadow-orange-500/20 font-black'
                        : 'text-slate-300 hover:text-white hover:bg-blue-900/40'
                    }`}
                  >
                    <ListOrdered className="w-3 h-3 text-indigo-400" />
                    <span>Jugadas</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    id="subnav-spectator-qr-btn"
                    onClick={() => setShowSpectatorQRModal(true)}
                    className="px-2.5 py-1 rounded-lg bg-cyan-950/80 hover:bg-cyan-900 text-cyan-300 border border-cyan-500/60 transition flex items-center gap-1 text-xs font-bold uppercase shadow-sm"
                    title="Ver código QR para que los seguidores y aficionados sigan el partido en directo"
                  >
                    <QrCode className="w-3.5 h-3.5 text-cyan-400 animate-pulse" />
                    <span>QR Seguidores</span>
                  </button>

                  <button
                    id="subnav-tactical-board-btn"
                    onClick={() => setShowTacticalBoardModal(true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-950/80 hover:bg-amber-900 text-amber-300 border border-amber-600/60 transition flex items-center gap-1 text-xs font-bold uppercase shadow-sm"
                    title="Abrir pizarra táctica de entrenador"
                  >
                    <span className="text-xs">📋</span>
                    <span>Pizarra</span>
                  </button>

                  <button
                    onClick={() => setShowOfficialSheet(true)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 border border-emerald-600/60 transition flex items-center gap-1 text-xs font-bold uppercase shadow-sm"
                    title="Ver acta oficial del partido"
                  >
                    <Share2 className="w-3 h-3 text-emerald-400" />
                    <span>Acta</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Active Tab View Content */}
          <main className="flex-1 bg-[#090f23] pb-10">
            {/* Teams Hub: Primary Entry Point of the App */}
            {activeTab === 'teams' && (
              <TeamsHubView
                teams={teams}
                activeTeamId={activeTeamId}
                currentGame={game}
                libraryGames={libraryGames}
                activeCloudMatch={activeCloudMatchNotice}
                onLoadCloudGame={handleLoadCloudGame}
                cloudSyncStatus={cloudSyncState}
                onForceCloudSync={handleForceSyncCloud}
                onSelectTeam={id => handleSelectTeam(id)}
                onSaveTeam={handleSaveTeam}
                onDeleteTeam={handleDeleteTeam}
                onDeleteGame={handleDeleteMatchEverywhere}
                onMatchesUpdated={(updatedMatches, updatedTeams) => {
                  setLibraryGames(updatedMatches);
                  if (updatedTeams && updatedTeams.length > 0) setTeams(updatedTeams);
                }}
                onCreateMatchForTeam={team => {
                  setPendingNewGameTeamId(team.id);
                  setShowNewGameModal(true);
                }}
                onResumeGame={() => setActiveTab('live')}
                onLoadGame={loadedGame => loadAndActivateMatch(loadedGame)}
                onOpenCourtMode={toggleCourtMode}
                onOpenRosterModal={team => {
                  handleSelectTeam(team.id, team);
                  setShowRosterModal(true);
                }}
                onOpenStatsForCategory={(cat, teamId) => {
                  if (teamId) {
                    handleSelectTeam(teamId);
                  }
                  setActiveTab('stats');
                  setLibraryGames(getSavedGamesFromStorage());
                }}
                onOpenTeamStatsReport={handleOpenTeamStatsReport}
                onOpenTacticalBoard={team => {
                  if (team) {
                    handleSelectTeam(team.id, team);
                    setTacticalBoardTeam(team);
                  } else {
                    setTacticalBoardTeam(null);
                  }
                  setShowTacticalBoardModal(true);
                }}
                onOpenLibrary={() => setShowLibraryModal(true)}
                onOpenCloudBackup={() => setShowCloudBackupModal(true)}
                onOpenTeamEditor={team => {
                  if (team) {
                    handleSelectTeam(team.id, team);
                  }
                  setShowTeamModal(true);
                }}
                onOpenTutorial={() => setShowTutorialModal(true)}
                soundEnabled={game.settings.soundEnabled}
              />
            )}

            {activeTab === 'live' && (
              <InformativeMobileView
                game={game}
                onToggleCourtMode={toggleCourtMode}
                onOpenSubstitutionModal={() => handleOpenSubstitutionModal()}
                onOpenRosterModal={() => setShowRosterModal(true)}
                onUpdateGame={handleUpdateGame}
                onOpenTacticalBoard={() => setShowTacticalBoardModal(true)}
                onOpenSpectatorQR={() => setShowSpectatorQRModal(true)}
              />
            )}

            {activeTab === 'stats' && (
              <GeneralAccumulatedStatsView
                games={libraryGames.length > 0 ? libraryGames : [game]}
                recordedTeams={teams}
                activeTeamId={activeTeamId}
                onSelectTeam={handleSelectTeam}
                currentGame={game}
                soundEnabled={game.settings.soundEnabled}
              />
            )}

            {activeTab === 'charts' && <ChartsAndStats game={game} />}

            {activeTab === 'playbyplay' && (
              <PlayByPlay
                game={game}
                onDeleteEvent={handleDeleteEvent}
                onEditEvent={setEditingPlayEvent}
              />
            )}

            {activeTab === 'scout' && (
              <div className="p-3 sm:p-6 max-w-4xl mx-auto pb-24">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="p-2 rounded bg-orange-600/20 border border-orange-500/40 text-orange-400">
                      <Brain className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-base sm:text-lg font-bold text-gray-100 uppercase tracking-wide">
                        Scouting & Entrenador Táctico IA
                      </h2>
                      <p className="text-xs text-gray-400">
                        Análisis profesional en tiempo real para el cuerpo técnico
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setShowLibraryModal(true)}
                      className="px-3 py-1.5 bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-700/60 rounded text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 shadow"
                    >
                      <Library className="w-3.5 h-3.5 text-indigo-400" />
                      <span>Biblioteca & Temporada IA</span>
                    </button>
                    <button
                      onClick={() => setShowAICoachModal(true)}
                      className="px-3 py-1.5 bg-orange-600 hover:bg-orange-500 text-white rounded text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 shadow"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Asistente de Partido</span>
                    </button>
                  </div>
                </div>

                {/* In-tab AI & Library trigger cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    onClick={() => setShowAICoachModal(true)}
                    className="bg-[#0e224a] hover:bg-[#132a58] border-2 border-amber-500/50 rounded-2xl p-6 text-center space-y-2.5 transition shadow-xl flex flex-col justify-between"
                  >
                    <div className="w-12 h-12 rounded-full bg-amber-500/20 border border-amber-500/50 text-amber-400 flex items-center justify-center mx-auto">
                      <Brain className="w-6 h-6 animate-pulse" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-white uppercase tracking-wide">
                        Informe del Partido Actual
                      </h3>
                      <p className="text-xs text-slate-300 mt-1 line-clamp-3">
                        Desglose táctico de quintetos, balance ofensivo/defensivo y rotaciones para este partido.
                      </p>
                    </div>
                    <div className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 font-black uppercase tracking-wider px-4 py-2 rounded-xl text-xs shadow-lg mt-2">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Analizar Partido</span>
                    </div>
                  </button>

                  <button
                    onClick={() => setShowLibraryModal(true)}
                    className="bg-[#0e224a] hover:bg-[#132a58] border-2 border-indigo-400/50 rounded-2xl p-6 text-center space-y-2.5 transition shadow-xl flex flex-col justify-between"
                  >
                    <div className="w-12 h-12 rounded-full bg-indigo-500/20 border border-indigo-400/50 text-indigo-300 flex items-center justify-center mx-auto">
                      <Library className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-white uppercase tracking-wide">
                        Biblioteca y Plan de Temporada IA
                      </h3>
                      <p className="text-xs text-slate-300 mt-1 line-clamp-3">
                        Estadísticas acumuladas de todos los partidos jugados y generación de plan semanal de entrenamiento con IA.
                      </p>
                    </div>
                    <div className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-indigo-500 to-blue-600 text-white font-bold uppercase tracking-wider px-4 py-2 rounded-xl text-xs shadow-lg mt-2">
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Ver Historial & Plan IA</span>
                    </div>
                  </button>

                  <button
                    id="scout-open-tactical-board-btn"
                    onClick={() => setShowTacticalBoardModal(true)}
                    className="sm:col-span-2 bg-[#0e224a] hover:bg-[#132a58] border-2 border-emerald-500/50 rounded-2xl p-4 sm:p-5 text-center space-y-2 transition shadow-xl flex flex-col sm:flex-row items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3.5 text-left">
                      <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-500/50 text-emerald-400 flex items-center justify-center shrink-0 shadow-sm">
                        <span className="text-xl">📋</span>
                      </div>
                      <div>
                        <h3 className="font-bold text-sm text-white uppercase tracking-wide flex items-center gap-2">
                          <span>Pizarra Táctica Digital</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                            CANVAS API
                          </span>
                        </h3>
                        <p className="text-xs text-slate-300 mt-0.5">
                          Dibuja sistemas ofensivos y defensivos con flechas, bloqueos, pases y fichas de jugadores sobre la cancha de baloncesto.
                        </p>
                      </div>
                    </div>
                    <div className="inline-flex items-center justify-center gap-1.5 bg-gradient-to-r from-emerald-500 to-teal-600 text-slate-950 font-black uppercase tracking-wider px-4 py-2 rounded-xl text-xs shadow-lg shrink-0">
                      <span>Dibujar Jugada</span>
                    </div>
                  </button>
                </div>
              </div>
            )}
          </main>
          </div>

          {/* High Density Mobile Bottom Navigation Bar (5 Primary Tabs) */}
          <div className="shrink-0 z-40 bg-[#0e224a] border-t-2 border-[#D4AF37] pb-safe shadow-2xl w-full">
            <div className="max-w-xl mx-auto grid grid-cols-5 px-1 py-1 gap-1">
              {/* Teams Hub Tab (Primary Entry Point) */}
              <button
                id="tab-teams-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  if (hasRecordedMatchActivity(game)) {
                    saveOrUpdateGameInLibrary(game);
                  }
                  setLibraryGames(getSavedGamesFromStorage());
                  setTeams(getRegisteredTeams());
                  setActiveTab('teams');
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
                  activeTab === 'teams'
                    ? 'bg-[#16356e] text-amber-300 border border-[#D4AF37] font-bold shadow-md'
                    : 'text-slate-300 hover:text-white hover:bg-[#16356e]/50'
                }`}
                title="Menú Principal de Equipos y Categorías"
              >
                <Shield className="w-4 h-4" />
                <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider mt-0.5">Equipos</span>
              </button>

              {/* Match / Live Tab */}
              <button
                id="tab-live-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setActiveTab('live');
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition relative ${
                  activeTab === 'live' || activeTab === 'charts' || activeTab === 'playbyplay'
                    ? 'bg-[#16356e] text-amber-300 border border-[#D4AF37] font-bold shadow-md'
                    : 'text-slate-300 hover:text-white hover:bg-[#16356e]/50'
                }`}
                title="Mesa de Control del Partido en Directo"
              >
                <div className="relative">
                  <Flame className="w-4 h-4" />
                  {(game.homeScore > 0 || game.awayScore > 0 || game.events.length > 0) && (
                    <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 animate-pulse ring-2 ring-[#0e224a]" />
                  )}
                </div>
                <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider mt-0.5">Partido</span>
              </button>

              {/* Stats Tab */}
              <button
                id="tab-stats-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setActiveTab('stats');
                  setLibraryGames(getSavedGamesFromStorage());
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
                  activeTab === 'stats'
                    ? 'bg-[#16356e] text-amber-300 border border-[#D4AF37] font-bold shadow-md'
                    : 'text-slate-300 hover:text-white hover:bg-[#16356e]/50'
                }`}
                title="Estadísticas de Equipos y Jugadores"
              >
                <BarChart3 className="w-4 h-4" />
                <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider mt-0.5">Stats</span>
              </button>

              {/* Match Library / History Tab */}
              <button
                id="tab-library-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setShowLibraryModal(true);
                }}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl text-indigo-300 hover:text-white hover:bg-indigo-900/40 transition"
                title="Biblioteca de Partidos Guardados"
              >
                <Library className="w-4 h-4" />
                <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider mt-0.5">Partidos</span>
              </button>

              {/* AI Coach Scout Tab */}
              <button
                id="tab-scout-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  setShowAICoachModal(true);
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
                  activeTab === 'scout'
                    ? 'bg-[#16356e] text-amber-300 border border-[#D4AF37] font-bold shadow-md'
                    : 'text-amber-300/90 hover:text-amber-200 hover:bg-amber-900/30'
                }`}
                title="Informe Táctico con Inteligencia Artificial"
              >
                <Brain className="w-4 h-4 text-amber-400" />
                <span className="text-[9px] sm:text-[10px] uppercase font-bold tracking-wider mt-0.5">
                  Scout IA
                </span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* Modals */}
      {showAICoachModal && (
        <AICoachReportModal game={game} onClose={() => setShowAICoachModal(false)} />
      )}

      {showShareModal && (
        <ShareExportModal
          game={game}
          onClose={() => setShowShareModal(false)}
          onUpdateCoachNotes={notes => handleUpdateGame(prev => ({ ...prev, notes }))}
        />
      )}

      {showRosterModal && (
        <TeamRosterModal
          players={game.players}
          activeTeam={teams.find(t => t.id === activeTeamId) || teams[0]}
          onUpdatePlayers={newPlayers => {
            setGame(prev => ({
              ...prev,
              players: ensureFivePlayersOnCourt(newPlayers, prev.settings?.foulOutLimit || 5),
              updatedAt: new Date().toISOString(),
            }));
          }}
          onUpdateMasterRoster={newMasterRoster => {
            const currentTeam = teams.find(t => t.id === activeTeamId) || teams[0];
            if (currentTeam) {
              const updatedTeamProfile: TeamProfile = {
                ...currentTeam,
                roster: newMasterRoster,
              };
              const newTeams = upsertTeamProfile(updatedTeamProfile);
              setTeams(newTeams);
            }
          }}
          onClose={() => setShowRosterModal(false)}
          soundEnabled={game.settings.soundEnabled}
        />
      )}

      {showNewGameModal && (
        <NewGameModal
          currentGame={game}
          recordedTeams={teams}
          activeTeamId={pendingNewGameTeamId || activeTeamId}
          onSaveNewTeam={handleSaveTeam}
          onClose={() => {
            setShowNewGameModal(false);
            setPendingNewGameTeamId(null);
          }}
          onStartNewGame={handleStartNewGame}
        />
      )}

      {showPWAInstallModal && (
        <PWAInstallModal
          onClose={() => setShowPWAInstallModal(false)}
          soundEnabled={game.settings.soundEnabled}
          vibrationEnabled={game.settings.vibrationEnabled}
        />
      )}

      {showGameSettingsModal && (
        <GameSettingsModal
          settings={game.settings}
          onUpdateSettings={updater => {
            handleUpdateGame(prev => ({
              ...prev,
              settings: updater(prev.settings),
            }));
          }}
          onClose={() => setShowGameSettingsModal(false)}
        />
      )}

      {showLibraryModal && (
        <MatchLibraryModal
          currentGame={game}
          recordedTeams={teams}
          activeTeamId={activeTeamId}
          onSelectTeam={handleSelectTeam}
          onClose={() => {
            setShowLibraryModal(false);
            setLibraryGames(getSavedGamesFromStorage());
            setTeams(getRegisteredTeams());
          }}
          onOpenRecoveryModal={() => setShowRecoveryModal(true)}
          onLoadGame={loadedGame => {
            loadAndActivateMatch(loadedGame);
            setShowLibraryModal(false);
          }}
          onDeleteGame={handleDeleteMatchEverywhere}
          onMatchesUpdated={updatedMatches => {
            setLibraryGames(updatedMatches);
            setTeams(getRegisteredTeams());
          }}
        />
      )}

      {/* Multi-Team Selector Modal */}
      {showTeamModal && (
        <TeamSelectorModal
          teams={teams}
          activeTeamId={activeTeamId}
          currentGame={game}
          libraryGames={libraryGames}
          onSelectTeam={handleSelectTeam}
          onSaveTeam={handleSaveTeam}
          onDeleteTeam={handleDeleteTeam}
          onDeleteGame={handleDeleteMatchEverywhere}
          onLoadGame={loadedGame => loadAndActivateMatch(loadedGame)}
          onClose={() => setShowTeamModal(false)}
        />
      )}

      {/* Cloud Backup & Sync Modal */}
      {showCloudBackupModal && (
        <CloudSyncBackupModal
          currentGame={game}
          onClose={() => setShowCloudBackupModal(false)}
          onRestoreCompleted={() => {
            setTeams(getRegisteredTeams());
            setLibraryGames(getSavedGamesFromStorage());
            setShowCloudBackupModal(false);
          }}
          onLoadGame={loadedGame => loadAndActivateMatch(loadedGame)}
        />
      )}

      {/* Coach Pinety Sync Modal (Multi-system: Cloud Firestore, QR Code, JSON, Webhook) */}
      {showCoachPinetyModal && (
        <CoachPinetyModal
          game={pinetyModalGame || game}
          isOpen={showCoachPinetyModal}
          onClose={() => setShowCoachPinetyModal(false)}
        />
      )}

      {/* Interactive Shot Chart Modal (FIBA Shot Map) */}
      {showShotChart && (
        <ShotChartModal
          game={game}
          selectedPlayerId={selectedPlayerId}
          onClose={() => {
            setPendingShotPlacement(null);
            setShowShotChart(false);
          }}
          onLogShotWithLocation={handleLogShotWithLocation}
          pendingShot={pendingShotPlacement}
          onSkipLocation={handleSkipShotLocation}
        />
      )}

      {/* Official Match Sheet Modal (Acta Digital Oficial FIBA) */}
      {showOfficialSheet && (
        <OfficialMatchSheetModal
          game={game}
          onClose={() => setShowOfficialSheet(false)}
          onUpdateCoachNotes={notes => handleUpdateGame(prev => ({ ...prev, notes }))}
        />
      )}

      {/* General Team Stats Report Modal with Shot Map, Match Discard Filter & Mobile / PDF Sharing */}
      {showTeamStatsReportModal && (
        <TeamStatsReportModal
          isOpen={showTeamStatsReportModal}
          onClose={() => setShowTeamStatsReportModal(false)}
          teams={teams}
          initialTeamId={reportTargetTeamId || activeTeamId}
          allGames={(() => {
            const storageGames = getSavedGamesFromStorage();
            const isCurrentInStorage = storageGames.some(g => g.id === game.id);
            return isCurrentInStorage ? storageGames : [game, ...storageGames];
          })()}
          soundEnabled={game.settings.soundEnabled}
        />
      )}

      {/* Access Management Modal (Multi-Device & Roles: Admin vs Mesa) */}
      {showAccessModal && (
        <AccessManagementModal
          currentRole={currentUserRole}
          onRoleChange={role => {
            setCurrentUserRole(role);
          }}
          onClose={() => setShowAccessModal(false)}
        />
      )}

      {/* Emergency Match Recovery Modal (e.g. Brafa vs Horta / Vault scan) */}
      {showRecoveryModal && (
        <EmergencyRecoveryModal
          currentGame={game}
          recordedTeams={teams}
          onClose={() => setShowRecoveryModal(false)}
          onRestoreGame={restoredGame => {
            loadAndActivateMatch(restoredGame);
            setShowRecoveryModal(false);
          }}
          onMatchesUpdated={updatedMatches => {
            setLibraryGames(updatedMatches);
            setTeams(getRegisteredTeams());
          }}
        />
      )}

      {/* Interactive App Walkthrough Tutorial Modal */}
      <TutorialModal
        isOpen={showTutorialModal}
        onClose={() => setShowTutorialModal(false)}
        soundEnabled={game.settings.soundEnabled}
      />

      {/* Foul Resolution Modal (Clock Pause & Free Throw Prompt) */}
      {foulResolutionData && (
        <FoulResolutionModal
          game={game}
          foulData={foulResolutionData}
          onClose={() => setFoulResolutionData(null)}
          onResumeClock={handleResumeClockFromFoul}
          onRecordFreeThrow={handleRecordFreeThrowFromFoul}
          onOpenSubstitutions={() => handleOpenSubstitutionModal('free_throws')}
        />
      )}

      {/* Master Subscribers Management Modal - Protected by isMasterAdmin */}
      {showSubscribersModal && currentUser.isMasterAdmin && (
        <SubscribersModal
          onClose={() => setShowSubscribersModal(false)}
          soundEnabled={game.settings.soundEnabled}
        />
      )}

      {/* Admin Live Matches Monitor (Supervisión Multimesa en Vivo) */}
      {showLiveMatchesModal && (currentUser.isMasterAdmin || currentUser.role === 'admin') && (
        <AdminLiveMatchesModal
          currentGameId={game.id}
          soundEnabled={game.settings.soundEnabled}
          onClose={() => setShowLiveMatchesModal(false)}
          onLoadGame={loadedGame => loadAndActivateMatch(loadedGame)}
        />
      )}

      {/* Sync Pairing Modal (QR Code, 6-digit PIN, Import JSON, Device Role Switcher) */}
      <SyncPairingModal
        isOpen={showSyncPairingModal}
        onClose={() => setShowSyncPairingModal(false)}
        currentGame={game}
        deviceRole={deviceRole}
        onChangeDeviceRole={setDeviceRoleState}
        initialTab={syncPairingInitialTab}
        recordedTeams={teams}
        onImportCompleted={(updatedMatches, updatedTeams) => {
          setLibraryGames(updatedMatches);
          setTeams(updatedTeams);
        }}
        onLoadGame={loadedGame => loadAndActivateMatch(loadedGame, { stampUpdatedAt: true })}
      />

      {/* Tactical Board Modal (Pizarra Táctica de Entrenador HTML5 Canvas) */}
      {showTacticalBoardModal && (
        <TacticalBoardModal
          game={game}
          rosterPlayers={tacticalBoardTeam ? tacticalBoardTeam.roster : game.players}
          teamName={tacticalBoardTeam ? tacticalBoardTeam.name : game.homeTeamName}
          opponentName={tacticalBoardTeam ? undefined : game.awayTeamName}
          gameCategory={tacticalBoardTeam?.category || game.category}
          teamId={tacticalBoardTeam?.id || game.teamId}
          onClose={() => {
            setShowTacticalBoardModal(false);
            setTacticalBoardTeam(null);
          }}
        />
      )}

      {/* Live Spectator QR Modal (Acceso público y afición en tiempo real) */}
      {showSpectatorQRModal && (
        <LiveSpectatorQRModal
          isOpen={showSpectatorQRModal}
          onClose={() => setShowSpectatorQRModal(false)}
          game={game}
        />
      )}

      {/* Edit Play Event Modal (Edición de Jugada en Historial) */}
      {editingPlayEvent && (
        <EditPlayEventModal
          isOpen={Boolean(editingPlayEvent)}
          event={editingPlayEvent}
          game={game}
          onClose={() => setEditingPlayEvent(null)}
          onSaveEvent={handleEditEvent}
        />
      )}

      {/* Substitution Modal rendered last with highest z-index so it overlays Free Throws & Timeout cleanly and returns to them on close */}
      {showSubModal && (
        <SubstitutionModal
          game={game}
          returnContext={subModalReturnContext || (foulResolutionData ? 'free_throws' : null)}
          onClose={() => {
            setShowSubModal(false);
            setSubModalReturnContext(null);
          }}
          onPerformSubstitution={handlePerformSubstitution}
          onPerformMultipleSubstitutions={handlePerformMultipleSubstitutions}
        />
      )}

      {/* Global Green Notification Banner for Coach Pinety Synchronizations */}
      <PinetySyncToast />
    </div>
  );
}
