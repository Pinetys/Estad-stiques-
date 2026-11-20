import React, { useState, useEffect, useMemo } from 'react';
import { Game, PlayEvent, Player, StatActionType, PendingShot } from '../types';
import { ACTION_DEFINITIONS } from '../data/defaultData';
import {
  calculatePlayerStats,
  formatGameTime,
  formatQuarterShort,
  formatMinutesPlayed,
  isPlayerFatigued,
  getPlayerConsecutiveCourtSeconds,
  calculateTeamMinutesDistribution,
  isPlayerLowMinutes,
  CONTINUOUS_FATIGUE_LIMIT_SECONDS,
  ensureFivePlayersOnCourt,
} from '../utils/statsCalculator';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import { saveGameToLibrary, resolveGameTeamAssignment } from '../utils/libraryUtils';
import { sendMatchToCoachPinety } from '../utils/pinetySync';
import {
  Play,
  Pause,
  ArrowRightLeft,
  Undo2,
  Trash2,
  Send,
  RefreshCw,
  History,
  ZapOff,
  Flame,
  X,
  Users,
  AlertTriangle,
  Crosshair,
  FileText,
  Timer,
  Flag,
  CheckCircle2,
  Save,
  Check,
  Sun,
  Moon,
  Target,
  Zap,
  Edit,
  Edit2,
  Lock,
  Unlock,
  HelpCircle,
  Clock,
  Maximize,
  Minimize,
  Scale,
  QrCode,
  Sparkles,
  PlusCircle,
  Wifi,
  WifiOff,
  Download,
  MoreHorizontal,
  ChevronDown,
  Battery,
  Settings,
  Radio,
} from 'lucide-react';
import { toggleFullscreen, isFullscreenActive } from '../utils/fullscreen';
import { useScreenWakeLock } from '../utils/screenWakeLock';
import { StartingFiveModal } from './StartingFiveModal';
import { useIsLandscapeTablet } from '../hooks/useIsLandscapeTablet';
import { useBatteryStatus } from '../hooks/useBatteryStatus';
import { CourtScoreboard } from './CourtScoreboard';
import { CourtActionConsole } from './CourtActionConsole';
import { CourtPlayersBar } from './CourtPlayersBar';
import { PlayerFoulsIndicator } from './PlayerFoulsIndicator';
import { CourtLandscapeHeader } from './CourtLandscapeHeader';
import { CourtRosterPanel } from './CourtRosterPanel';
import { CourtLiveMatchHUD } from './CourtLiveMatchHUD';
import { CourtTacticalParquetView } from './CourtTacticalParquetView';
import { CourtPlayHistoryModal } from './CourtPlayHistoryModal';
import { QuickTimeAdjustModal } from './QuickTimeAdjustModal';
import { TimeoutCountdownModal } from './TimeoutCountdownModal';
import { ProSubscriptionBenefitsModal } from './ProSubscriptionBenefitsModal';
import { FoulModalData } from './FoulResolutionModal';
import { TeamMinutesBalanceModal } from './TeamMinutesBalanceModal';
import { RivalRosterModal } from './RivalRosterModal';
import { LiveSpectatorQRModal } from './LiveSpectatorQRModal';
import { NotificationBellButton } from './NotificationBellButton';
import { SubstitutionAIHelper } from './SubstitutionAIHelper';

interface CourtBenchModeProps {
  game: Game;
  onUpdateGame: (updater: (prev: Game) => Game) => void;
  onLogPlayerAction: (
    playerId: string,
    actionType: StatActionType,
    assistedByPlayerId?: string
  ) => void;
  onAttachAssist?: (assistantId: string) => void;
  onUndoLastAction: () => void;
  onDeleteEvent?: (eventId: string) => void;
  onEditEvent?: (event: PlayEvent) => void;
  onOpenSubstitutionModal: (returnContext?: 'free_throws' | 'timeout') => void;
  onPerformSubstitution?: (playerOutId: string, playerInId: string) => void;
  onOpenRosterModal?: () => void;
  selectedPlayerId: string | null;
  onSelectPlayer: (playerId: string) => void;
  recentEvent: PlayEvent | null;
  onToggleCourtMode: () => void;
  onLogOpponentAction: (actionType: 'OPP_1P' | 'OPP_2P' | 'OPP_3P' | 'OPP_FOUL', opponentPlayerNumber?: number, skipModal?: boolean) => void;
  onOpenShotChart?: () => void;
  onOpenOfficialSheet?: () => void;
  onOpenShotChartForBasket?: (shot: PendingShot) => void;
  onOpenFoulResolutionModal?: (data: FoulModalData) => void;
  onCloseMatch?: () => void;
  onOpenTutorial?: () => void;
  onOpenCloudSync?: () => void;
  onOpenTacticalBoard?: () => void;
  onOpenSpectatorQR?: () => void;
  onOpenNewGameModal?: () => void;
  onOpenPWAInstall?: () => void;
  onOpenSettings?: () => void;
  onToggleBatterySaver?: () => void;
  onGoToTeams?: () => void;
}

export const CourtBenchMode: React.FC<CourtBenchModeProps> = ({
  game,
  onUpdateGame,
  onLogPlayerAction,
  onAttachAssist,
  onUndoLastAction,
  onDeleteEvent,
  onEditEvent,
  onOpenSubstitutionModal,
  onPerformSubstitution,
  onOpenRosterModal,
  selectedPlayerId,
  onSelectPlayer,
  recentEvent,
  onToggleCourtMode,
  onLogOpponentAction,
  onOpenShotChart,
  onOpenOfficialSheet,
  onOpenShotChartForBasket,
  onOpenFoulResolutionModal,
  onCloseMatch,
  onOpenTutorial,
  onOpenCloudSync,
  onOpenTacticalBoard,
  onOpenSpectatorQR,
  onOpenNewGameModal,
  onOpenPWAInstall,
  onOpenSettings,
  onToggleBatterySaver,
  onGoToTeams,
}) => {
  // Direct In-Game Substitution handler
  const handlePerformDirectSub = (playerOutId: string, playerInId: string) => {
    if (isActionsLocked) return;
    if (onPerformSubstitution) {
      onPerformSubstitution(playerOutId, playerInId);
    } else {
      onUpdateGame(prev => ({
        ...prev,
        players: ensureFivePlayersOnCourt(
          prev.players.map(p => {
            if (playerOutId && p.id === playerOutId) return { ...p, onCourt: false, currentStintSeconds: 0 };
            if (playerInId && p.id === playerInId) return { ...p, onCourt: true, currentStintSeconds: 0 };
            return p;
          }),
          prev.settings.foulOutLimit || 5
        ),
      }));
      if (playerInId) {
        onSelectPlayer(playerInId);
      }
    }
  };

  // Action-first workflow state
  const [pendingAction, setPendingAction] = useState<StatActionType | null>(null);
  const [pendingFdPlayer, setPendingFdPlayer] = useState<Player | null>(null);
  const [showBenchInModal, setShowBenchInModal] = useState(false);
  const [showCloseConfirmModal, setShowCloseConfirmModal] = useState(false);
  const [matchClosedSuccess, setMatchClosedSuccess] = useState(false);
  const [isSyncingPinety, setIsSyncingPinety] = useState(false);
  const [showStartingFiveModal, setShowStartingFiveModal] = useState(false);
  const [isEditingFinishedGame, setIsEditingFinishedGame] = useState(false);
  const isLandscapeTablet = useIsLandscapeTablet();
  // Upper view modes: 'parquet' (Basketball court with parquet wood floor and Fundacio Brafa logo) vs 'hud' / 'carousel'
  const [courtUpperViewMode, setCourtUpperViewMode] = useState<'parquet' | 'hud'>('parquet');
  const [portraitCourtViewMode, setPortraitCourtViewMode] = useState<'parquet' | 'carousel'>('parquet');

  // Pro Timing & Commercial Modals State
  const [showQuickTimeAdjustModal, setShowQuickTimeAdjustModal] = useState(false);
  const [timeoutModalTeam, setTimeoutModalTeam] = useState<'home' | 'away' | null>(null);
  const [showProBenefitsModal, setShowProBenefitsModal] = useState(false);
  const [showMinutesBalanceModal, setShowMinutesBalanceModal] = useState(false);
  const [showAISubHelperModal, setShowAISubHelperModal] = useState(false);
  const [showRivalRosterModal, setShowRivalRosterModal] = useState(false);
  const [showSpectatorQRModal, setShowSpectatorQRModal] = useState(false);

  const handleOpenSpectatorQR = () => {
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);
    if (onOpenSpectatorQR) {
      onOpenSpectatorQR();
    } else {
      setShowSpectatorQRModal(true);
    }
  };

  const handleSaveRivalRoster = (awayPlayers: Player[], awayTeamName?: string) => {
    onUpdateGame(prev => ({
      ...prev,
      awayPlayers,
      awayTeamName: awayTeamName || prev.awayTeamName,
    }));
  };

  const isGameFinished = game.status === 'finished';
  const isActionsLocked = isGameFinished && !isEditingFinishedGame;

  // Bonus Situations Assistant (FIBA 5+ fouls rule)
  const [bonusFreeThrowPrompt, setBonusFreeThrowPrompt] = useState<{
    team: 'home' | 'away';
    count: number;
    targetPlayerId?: string;
  } | null>(null);

  // Pre-game state: clock not started, no events logged yet in Q1
  const isPreGame = game.events.length === 0 && !game.isClockRunning && game.currentQuarter === 1;

  // Opponent scouting dorsal prompt state
  const [scoutingOppAction, setScoutingOppAction] = useState<'OPP_1P' | 'OPP_2P' | 'OPP_3P' | 'OPP_FOUL' | null>(null);
  const [opponentNumberInput, setOpponentNumberInput] = useState<string>('');

  const [isFullscreen, setIsFullscreen] = useState(isFullscreenActive());
  const [showPortraitToolsDropdown, setShowPortraitToolsDropdown] = useState(false);
  const batteryInfo = useBatteryStatus();
  const isBatterySaving = Boolean(
    game.settings.batterySaverRefreshRate ||
    (batteryInfo.isLowBattery && game.settings.lowBatteryAutoSaver !== false)
  );
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(isFullscreenActive());
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  const shotClockSecs = game.shotClockSeconds !== undefined ? game.shotClockSeconds : 24;

  const teamMinutesDistributionStats = useMemo(() => {
    return calculateTeamMinutesDistribution(
      game.players,
      game.settings.quarterDurationMinutes,
      game.settings.totalQuarters
    );
  }, [game.players, game.settings.quarterDurationMinutes, game.settings.totalQuarters]);

  const handleResetShotClock = (secs: 24 | 14) => {
    if (isActionsLocked) return;
    triggerHaptic('medium', game.settings.vibrationEnabled);
    playSound('click', game.settings.soundEnabled);
    onUpdateGame(prev => ({
      ...prev,
      shotClockSeconds: secs,
      isShotClockRunning: true,
    }));
  };

  const handleToggleShotClock = () => {
    if (isActionsLocked) return;
    triggerHaptic('light', game.settings.vibrationEnabled);
    onUpdateGame(prev => ({
      ...prev,
      isShotClockRunning: !(prev.isShotClockRunning ?? true),
    }));
  };

  const handleLogOpponentActionGuarded = (
    actionType: 'OPP_1P' | 'OPP_2P' | 'OPP_3P' | 'OPP_FOUL',
    opponentPlayerNumber?: number
  ) => {
    if (isActionsLocked) {
      playSound('error', game.settings.soundEnabled);
      return;
    }
    const isOppBasket = actionType === 'OPP_2P' || actionType === 'OPP_3P';
    if (isOppBasket && onOpenShotChartForBasket) {
      onOpenShotChartForBasket({
        playerId: 'opponent',
        playerName: game.awayTeamName || 'Equipo Rival',
        playerNumber: opponentPlayerNumber || 0,
        actionType,
        points: actionType === 'OPP_3P' ? 3 : 2,
        isMade: true,
        isOpponentShot: true,
      });
      return;
    }
    onLogOpponentAction(actionType, opponentPlayerNumber);
  };

  // Explicit shot location placement for rival points (+2 and +3)
  const handleOpenRivalShotPlacement = (actionType: 'OPP_2P' | 'OPP_3P') => {
    if (isActionsLocked) {
      playSound('error', game.settings.soundEnabled);
      return;
    }
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);

    if (onOpenShotChartForBasket) {
      onOpenShotChartForBasket({
        playerId: 'opponent',
        playerName: game.awayTeamName || 'Equipo Rival',
        playerNumber: 0,
        actionType,
        points: actionType === 'OPP_3P' ? 3 : 2,
        isMade: true,
        isOpponentShot: true,
      });
    } else {
      onLogOpponentAction(actionType);
    }
  };

  const handleConfirmOpponentScout = (dorsal?: number) => {
    if (isActionsLocked) {
      setScoutingOppAction(null);
      setOpponentNumberInput('');
      return;
    }
    if (scoutingOppAction) {
      const isOppBasket = scoutingOppAction === 'OPP_2P' || scoutingOppAction === 'OPP_3P';
      if (isOppBasket && onOpenShotChartForBasket && game.settings.shotChartAutoOpen !== 'off') {
        onOpenShotChartForBasket({
          playerId: 'opponent',
          playerName: game.awayTeamName || 'Equipo Rival',
          playerNumber: dorsal || 0,
          actionType: scoutingOppAction,
          points: scoutingOppAction === 'OPP_3P' ? 3 : 2,
          isMade: true,
          isOpponentShot: true,
        });
        setScoutingOppAction(null);
        setOpponentNumberInput('');
        return;
      }
      onLogOpponentAction(scoutingOppAction, dorsal);
    }
    setScoutingOppAction(null);
    setOpponentNumberInput('');
  };

  // Assist question state (after scoring a basket)
  const [assistPromptForEvent, setAssistPromptForEvent] = useState<{
    scorerId: string;
    actionType: StatActionType;
    points: number;
  } | null>(null);

  const [lastActionToast, setLastActionToast] = useState<string | null>(null);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);

  // Screen Wake Lock (Anti-Bloqueo Móvil) for Court Stat-Keeping
  const isKeepAwakeConfigured = game.settings.keepScreenAwake !== false;
  const { isActive: isWakeLockActive, toggle: toggleWakeLock } = useScreenWakeLock(isKeepAwakeConfigured);

  const handleToggleWakeLock = () => {
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);
    const nextState = !isWakeLockActive;
    toggleWakeLock();
    onUpdateGame(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        keepScreenAwake: nextState,
      },
    }));
    setLastActionToast(
      nextState
        ? '💡 Pantalla activa: El móvil no se bloqueará mientras anotes'
        : '🌙 Bloqueo normal automático activado'
    );
    setTimeout(() => {
      setLastActionToast(null);
    }, 2800);
  };

  const playersOnCourt = game.players.filter(p => p.onCourt);
  const benchPlayers = game.players.filter(p => !p.onCourt);
  const selectedPlayer = selectedPlayerId ? game.players.find(p => p.id === selectedPlayerId) : null;

  // Toggle clock play/pause
  const toggleClock = () => {
    if (isGameFinished) return;
    triggerHaptic('medium', game.settings.vibrationEnabled);
    playSound('click', game.settings.soundEnabled);
    onUpdateGame(prev => {
      const nextRunning = !prev.isClockRunning;
      const currentShot = prev.shotClockSeconds;
      return {
        ...prev,
        isClockRunning: nextRunning,
        isShotClockRunning: nextRunning ? true : prev.isShotClockRunning,
        shotClockSeconds:
          nextRunning && (currentShot === undefined || currentShot <= 0) ? 24 : currentShot,
        status: prev.status === 'setup' ? 'live' : prev.status,
      };
    });
  };

  // Adjust game seconds
  const adjustSeconds = (delta: number) => {
    if (isActionsLocked) return;
    triggerHaptic('light', game.settings.vibrationEnabled);
    onUpdateGame(prev => {
      const maxSecs = prev.settings.quarterDurationMinutes * 60;
      const newSecs = Math.max(0, Math.min(maxSecs, prev.currentSecondsRemaining + delta));
      return {
        ...prev,
        currentSecondsRemaining: newSecs,
      };
    });
  };

  // Quarter navigation
  const handleChangeQuarter = (delta: number) => {
    if (isGameFinished) return;
    triggerHaptic('medium', game.settings.vibrationEnabled);
    playSound('click', game.settings.soundEnabled);
    onUpdateGame(prev => {
      const totalQ = (prev.category?.toLowerCase().includes('escola') || prev.settings.quarterDurationMinutes === 8)
        ? 6
        : (prev.settings.totalQuarters || 4);
      const nextQ = Math.max(1, Math.min(totalQ + 3, prev.currentQuarter + delta));
      return {
        ...prev,
        currentQuarter: nextQ,
        currentSecondsRemaining: prev.settings.quarterDurationMinutes * 60,
        shotClockSeconds: 24,
        isShotClockRunning: false,
        isClockRunning: false,
        homeQuarterFouls: 0,
        awayQuarterFouls: 0,
      };
    });
  };

  // Unified Action Execution with differentiated audio and tactile feedback
  const executeActionForPlayer = (player: Player, actionType: StatActionType) => {
    if (isActionsLocked) return;
    const actionDef = ACTION_DEFINITIONS[actionType];
    if (!actionDef) return;

    // Special intercept for Falta Recibida (FD): prompt for made basket (2 or 3 pts) + additional free throw
    if (actionType === 'FD') {
      setPendingFdPlayer(player);
      setPendingAction(null);
      setShowBenchInModal(false);
      return;
    }

    // Trigger differentiated haptic and audio according to action type
    if (actionType === '3PM') {
      playSound('three', game.settings.soundEnabled);
      triggerHaptic('three', game.settings.vibrationEnabled);
      setLastActionToast(`🎯 +3 Triple anotado por #${player.number} ${player.name.split(' ')[0]}`);
    } else if (actionType === '2PM') {
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`🏀 +2 Canasta anotada por #${player.number} ${player.name.split(' ')[0]}`);
    } else if (actionType === 'FTM') {
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`🎯 +1 TL anotado por #${player.number} ${player.name.split(' ')[0]}`);
    } else if (actionDef.category === 'fouls') {
      playSound('foul', game.settings.soundEnabled);
      triggerHaptic('foul', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ Falta Personal #${player.number} ${player.name.split(' ')[0]}`);
    } else {
      playSound('click', game.settings.soundEnabled);
      triggerHaptic('light', game.settings.vibrationEnabled);
      setLastActionToast(`${actionDef.shortLabel} a #${player.number} ${player.name.split(' ')[0]}`);
    }

    setTimeout(() => {
      setLastActionToast(null);
    }, 2200);

    onSelectPlayer('');

    // Close player selection modal if open
    setPendingAction(null);
    setShowBenchInModal(false);

    // FIBA Bonus situations check
    const currentBonusLimit = game.settings.bonusFoulsLimit || 5;
    if (actionDef.category === 'fouls') {
      const nextHomeFouls = (game.homeQuarterFouls || 0) + 1;
      if (nextHomeFouls >= currentBonusLimit) {
        setTimeout(() => {
          triggerHaptic('bonus', game.settings.vibrationEnabled);
          setBonusFreeThrowPrompt({ team: 'home', count: nextHomeFouls });
        }, 350);
      }
    }

    // If it's a basket OR a missed field goal (2PA/3PA) and auto-open is active:
    const isBasket = actionType === '2PM' || actionType === '3PM';
    const isMissedFieldGoal = actionType === '2PA' || actionType === '3PA';
    const isFieldGoal = isBasket || isMissedFieldGoal;

    const shouldOpenShotChart =
      isFieldGoal &&
      Boolean(onOpenShotChartForBasket) &&
      game.settings.shotChartAutoOpen !== 'off';

    if (shouldOpenShotChart && onOpenShotChartForBasket) {
      onOpenShotChartForBasket({
        playerId: player.id,
        playerName: player.name,
        playerNumber: player.number,
        actionType: actionType as '2PM' | '3PM' | '2PA' | '3PA',
        points: actionType === '3PM' || actionType === '3PA' ? 3 : 2,
        isMade: isBasket,
      });
      return;
    }

    // Otherwise standard immediate logging:
    onLogPlayerAction(player.id, actionType);

    // If it was a basket and assist prompt is enabled, prompt for assist
    if (
      (actionType === '2PM' || actionType === '3PM') &&
      game.settings.assistPromptEnabled &&
      playersOnCourt.length > 1
    ) {
      setAssistPromptForEvent({
        scorerId: player.id,
        actionType,
        points: actionDef.points,
      });
    } else {
      setAssistPromptForEvent(null);
    }
  };

  // 1. STEP 1: USER PRESSES ACTION BUTTON -> PROMPT FOR PLAYER (FIRST ACTION, THEN PLAYER)
  const handleInitiateAction = (actionType: StatActionType) => {
    if (isActionsLocked) {
      playSound('error', game.settings.soundEnabled);
      return;
    }
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);

    // Flow: primero se marca la acción y después el jugador que realiza la acción
    setPendingAction(actionType);
    setShowBenchInModal(false);
  };

  // Keyboard shortcuts: strictly keys '3' and '4' per user instruction
  // Key '3' -> Triple Metido (+3 puntos, '3PM')
  // Key '4' -> Falta Personal Simple ('PF')
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (
        isActionsLocked ||
        showCloseConfirmModal ||
        showStartingFiveModal ||
        showQuickTimeAdjustModal ||
        timeoutModalTeam !== null ||
        showProBenefitsModal ||
        showMinutesBalanceModal ||
        showAISubHelperModal ||
        showRivalRosterModal ||
        showSpectatorQRModal
      ) {
        return;
      }

      if (e.key === '3') {
        e.preventDefault();
        handleInitiateAction('3PM');
      } else if (e.key === '4') {
        e.preventDefault();
        handleInitiateAction('PF');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isActionsLocked,
    showCloseConfirmModal,
    showStartingFiveModal,
    showQuickTimeAdjustModal,
    timeoutModalTeam,
    showProBenefitsModal,
    showMinutesBalanceModal,
    showAISubHelperModal,
    showRivalRosterModal,
    showSpectatorQRModal,
    game.settings.soundEnabled,
    game.settings.vibrationEnabled,
  ]);

  // 2. STEP 2: USER SELECTS PLAYER FOR THE PENDING ACTION
  const handleConfirmPlayerForAction = (player: Player) => {
    if (!pendingAction) return;
    executeActionForPlayer(player, pendingAction);
  };

  // Resolution handler for Falta Recibida (FD) with Basket (2+1, 3+1), shooting foul (2 TL, 3 TL) or ground foul
  const handleResolveFdAction = (
    player: Player,
    resolution: '2_and_1' | '3_and_1' | 'shooting_2p' | 'shooting_3p' | 'ground_foul'
  ) => {
    setPendingFdPlayer(null);
    setPendingAction(null);
    onSelectPlayer('');

    const isBonusActive = (game.awayQuarterFouls || 0) + 1 >= (game.settings.bonusFoulsLimit || 5);

    if (resolution === '2_and_1') {
      // 1. Canasta de 2 Anotada
      onLogPlayerAction(player.id, '2PM');
      // 2. Log FD
      onLogPlayerAction(player.id, 'FD');
      // 3. Log OPP_FOUL (skipModal = true to avoid generic overwrite)
      onLogOpponentAction('OPP_FOUL', undefined, true);
      // 4. Feedback
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`🔥 Canasta de 2 + Adicional (2+1) para #${player.number} ${player.name}`);
      // 5. Open Foul Resolution Modal with 1 FT
      if (onOpenFoulResolutionModal) {
        onOpenFoulResolutionModal({
          isOpponentFoul: true,
          player,
          foulType: 'PFT',
          initialFreeThrows: 1,
          title: `Falta Recibida • Canasta y Adicional (2+1) • #${player.number} ${player.name}`,
        });
      }
    } else if (resolution === '3_and_1') {
      // 1. Triple Anotado
      onLogPlayerAction(player.id, '3PM');
      // 2. Log FD
      onLogPlayerAction(player.id, 'FD');
      // 3. Log OPP_FOUL (skipModal = true)
      onLogOpponentAction('OPP_FOUL', undefined, true);
      // 4. Feedback
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`🔥 Triple + Adicional (3+1) para #${player.number} ${player.name}`);
      // 5. Open Foul Resolution Modal with 1 FT
      if (onOpenFoulResolutionModal) {
        onOpenFoulResolutionModal({
          isOpponentFoul: true,
          player,
          foulType: 'PFT',
          initialFreeThrows: 1,
          title: `Falta Recibida • Triple y Adicional (3+1) • #${player.number} ${player.name}`,
        });
      }
    } else if (resolution === 'shooting_2p') {
      // 1. Tiro de 2 fallado en falta de tiro
      onLogPlayerAction(player.id, '2PA');
      // 2. Log FD
      onLogPlayerAction(player.id, 'FD');
      // 3. Log OPP_FOUL (skipModal = true)
      onLogOpponentAction('OPP_FOUL', undefined, true);
      // 4. Feedback
      playSound('foul', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ Falta de Tiro de 2 (2 Tiros Libres) para #${player.number} ${player.name}`);
      // 5. Open Foul Resolution Modal with 2 FTs
      if (onOpenFoulResolutionModal) {
        onOpenFoulResolutionModal({
          isOpponentFoul: true,
          player,
          foulType: 'PFT',
          initialFreeThrows: 2,
          title: `Falta de Tiro (2 Tiros Libres) • #${player.number} ${player.name}`,
        });
      }
    } else if (resolution === 'shooting_3p') {
      // 1. Triple fallado en falta de tiro
      onLogPlayerAction(player.id, '3PA');
      // 2. Log FD
      onLogPlayerAction(player.id, 'FD');
      // 3. Log OPP_FOUL (skipModal = true)
      onLogOpponentAction('OPP_FOUL', undefined, true);
      // 4. Feedback
      playSound('foul', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ Falta en Triple (3 Tiros Libres) para #${player.number} ${player.name}`);
      // 5. Open Foul Resolution Modal with 3 FTs
      if (onOpenFoulResolutionModal) {
        onOpenFoulResolutionModal({
          isOpponentFoul: true,
          player,
          foulType: 'PFT',
          initialFreeThrows: 3,
          title: `Falta en Tiro Triple (3 Tiros Libres) • #${player.number} ${player.name}`,
        });
      }
    } else {
      // Falta en el suelo / sin tiro
      onLogPlayerAction(player.id, 'FD');
      onLogOpponentAction('OPP_FOUL', undefined, true);
      playSound('foul', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ Falta Recibida para #${player.number} ${player.name}`);
      if (onOpenFoulResolutionModal) {
        onOpenFoulResolutionModal({
          isOpponentFoul: true,
          player,
          foulType: 'PF',
          initialFreeThrows: isBonusActive ? 2 : 0,
          title: `Falta Recibida • #${player.number} ${player.name}`,
        });
      }
    }

    setTimeout(() => setLastActionToast(null), 2500);
  };

  // BONUS SITUATION FREE THROW HANDLERS
  const handleLogBonusFreeThrows = (targetPlayerId?: string, madeCount: number = 0) => {
    const player =
      (targetPlayerId ? game.players.find(p => p.id === targetPlayerId) : null) ||
      (selectedPlayerId ? game.players.find(p => p.id === selectedPlayerId) : null) ||
      playersOnCourt[0];

    if (!player) {
      setBonusFreeThrowPrompt(null);
      return;
    }

    if (madeCount === 2) {
      onLogPlayerAction(player.id, 'FTM');
      setTimeout(() => onLogPlayerAction(player.id, 'FTM'), 60);
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`🎯 2/2 Tiros Libres anotados por #${player.number} ${player.name.split(' ')[0]} (+2)`);
    } else if (madeCount === 1) {
      onLogPlayerAction(player.id, 'FTM');
      setTimeout(() => onLogPlayerAction(player.id, 'FTA'), 60);
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`🎯 1/2 Tiro Libre anotado por #${player.number} ${player.name.split(' ')[0]} (+1)`);
    } else {
      onLogPlayerAction(player.id, 'FTA');
      setTimeout(() => onLogPlayerAction(player.id, 'FTA'), 60);
      playSound('click', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setLastActionToast(`❌ 0/2 Tiros Libres fallados por #${player.number} ${player.name.split(' ')[0]}`);
    }

    setBonusFreeThrowPrompt(null);
    setTimeout(() => setLastActionToast(null), 2500);
  };

  const handleLogOpponentBonusFreeThrows = (madeCount: number) => {
    if (madeCount === 2) {
      onLogOpponentAction('OPP_1P');
      setTimeout(() => onLogOpponentAction('OPP_1P'), 60);
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ +2 TL Rival Anotados (+2 pts)`);
    } else if (madeCount === 1) {
      onLogOpponentAction('OPP_1P');
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('basket', game.settings.vibrationEnabled);
      setLastActionToast(`⚠️ +1 TL Rival Anotado (+1 pt)`);
    } else {
      playSound('click', game.settings.soundEnabled);
      triggerHaptic('light', game.settings.vibrationEnabled);
      setLastActionToast(`Rival falló ambos tiros libres (0 pts)`);
    }

    setBonusFreeThrowPrompt(null);
    setTimeout(() => setLastActionToast(null), 2500);
  };

  // 3. STEP 3: ASSIST SELECTION (UNCHANGED AS REQUESTED)
  const handleAssistSelection = (assistantId?: string) => {
    if (!assistPromptForEvent) return;
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);

    if (assistantId && onAttachAssist) {
      onAttachAssist(assistantId);
      const assistant = game.players.find(p => p.id === assistantId);
      if (assistant) {
        setLastActionToast(`Asistencia de #${assistant.number} ${assistant.name.split(' ')[0]}`);
        setTimeout(() => setLastActionToast(null), 2000);
      }
    }
    setAssistPromptForEvent(null);
  };

  const pendingActionDef = pendingAction ? ACTION_DEFINITIONS[pendingAction] : null;

  const bonusLimit = game.settings.bonusFoulsLimit || 5;
  const homeIsBonus = (game.homeQuarterFouls || 0) >= bonusLimit;
  const awayIsBonus = (game.awayQuarterFouls || 0) >= bonusLimit;

  // Rapid 1-Touch Shot Chart Auto-Open cycle toggle
  const currentShotMode = game.settings.shotChartAutoOpen || 'baskets';
  const nextShotMode = currentShotMode === 'baskets' ? 'all' : currentShotMode === 'all' ? 'off' : 'baskets';

  const handleCycleShotMode = () => {
    playSound('click', game.settings.soundEnabled);
    triggerHaptic('light', game.settings.vibrationEnabled);
    onUpdateGame(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        shotChartAutoOpen: nextShotMode,
      },
    }));
    setLastActionToast(
      nextShotMode === 'baskets'
        ? '🎯 Mapa de Tiro: Auto al anotar canastas'
        : nextShotMode === 'all'
        ? '🎯 Mapa de Tiro: Auto en todos los tiros'
        : '⚡ Mapa de Tiro: Desactivado (modo ultra-rápido)'
    );
    setTimeout(() => setLastActionToast(null), 2200);
  };

  const renderBonusAssistant = () => {
    if (!bonusFreeThrowPrompt) return null;
    return (
      <div className="bg-[#0B1C3D] border-2 border-[#D4AF37] rounded-2xl p-2.5 sm:p-3 shadow-2xl animate-in slide-in-from-top text-xs font-mono my-1 max-w-xl mx-auto w-full shrink-0 z-30">
        <div className="flex items-center justify-between pb-1.5 border-b border-[#D4AF37]/30">
          <div className="flex items-center gap-2 text-[#F5C542] font-black">
            <AlertTriangle className="w-4 h-4 text-[#F5C542] animate-pulse shrink-0" />
            <span className="text-[11px] sm:text-xs uppercase tracking-wide">
              {bonusFreeThrowPrompt.team === 'away'
                ? `⚠️ ¡RIVAL EN BONUS (${bonusFreeThrowPrompt.count}ª FALTA)!`
                : `⚠️ ¡EQUIPO EN BONUS (${bonusFreeThrowPrompt.count}ª FALTA)!`}
            </span>
          </div>
          <button
            onClick={() => setBonusFreeThrowPrompt(null)}
            className="p-1 bg-[#0E224A] hover:bg-[#16356E] text-slate-300 hover:text-white rounded-full border border-[#203a70]"
            title="Cerrar asistente"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {bonusFreeThrowPrompt.team === 'away' ? (
          <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-200">
              <span>El rival acumuló 5+ faltas en el cuarto. Conceder <strong>2 Tiros Libres</strong>:</span>
              <span className="text-[#F5C542] font-bold text-[10px]">
                Tirador:{' '}
                {bonusFreeThrowPrompt.targetPlayerId
                  ? `#${game.players.find(p => p.id === bonusFreeThrowPrompt.targetPlayerId)?.number}`
                  : selectedPlayer
                  ? `#${selectedPlayer.number}`
                  : 'Pista'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5 pt-0.5">
              <button
                onClick={() => handleLogBonusFreeThrows(bonusFreeThrowPrompt.targetPlayerId, 2)}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-black py-2 px-2 rounded-xl text-center active:scale-95 shadow border border-emerald-400 flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">2 de 2 (+2)</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-90">Anotó ambos</span>
              </button>
              <button
                onClick={() => handleLogBonusFreeThrows(bonusFreeThrowPrompt.targetPlayerId, 1)}
                className="bg-amber-600 hover:bg-amber-500 text-white font-black py-2 px-2 rounded-xl text-center active:scale-95 shadow border border-amber-400 flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">1 de 2 (+1)</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-90">Metió 1 TL</span>
              </button>
              <button
                onClick={() => handleLogBonusFreeThrows(bonusFreeThrowPrompt.targetPlayerId, 0)}
                className="bg-[#0E224A] hover:bg-[#16356E] text-slate-300 font-bold py-2 px-2 rounded-xl text-center active:scale-95 border border-[#203a70] flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">0 de 2 (0p)</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-80">Falló ambos</span>
              </button>
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[#203a70]/50">
              <button
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  onOpenSubstitutionModal('free_throws');
                }}
                className="px-2 py-0.5 bg-[#132a58] hover:bg-[#1c3f84] text-amber-300 hover:text-white border border-amber-500/60 rounded-lg text-[10px] font-mono font-bold flex items-center gap-1 active:scale-95 transition"
                title="Realizar cambios durante tiros libres de bonus"
              >
                <Users className="w-3 h-3 text-amber-400" />
                <span>Realizar Cambios</span>
              </button>
              <button
                onClick={() => setBonusFreeThrowPrompt(null)}
                className="text-[10px] text-slate-400 hover:text-slate-200 underline"
              >
                Sin tiros libres (saque/ataque)
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            <div className="text-[11px] text-slate-200">
              Nuestro equipo ha acumulado 5+ faltas en el cuarto. Concedidos TL reglamentarios al rival:
            </div>

            <div className="grid grid-cols-3 gap-1.5 pt-0.5">
              <button
                onClick={() => handleLogOpponentBonusFreeThrows(2)}
                className="bg-rose-700 hover:bg-rose-600 text-white font-black py-2 px-2 rounded-xl text-center active:scale-95 shadow border border-rose-500 flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">+2 TL Rival</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-90">Anotó 2</span>
              </button>
              <button
                onClick={() => handleLogOpponentBonusFreeThrows(1)}
                className="bg-orange-700 hover:bg-orange-600 text-white font-black py-2 px-2 rounded-xl text-center active:scale-95 shadow border border-orange-500 flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">+1 TL Rival</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-90">Anotó 1</span>
              </button>
              <button
                onClick={() => handleLogOpponentBonusFreeThrows(0)}
                className="bg-[#0E224A] hover:bg-[#16356E] text-slate-300 font-bold py-2 px-2 rounded-xl text-center active:scale-95 border border-[#203a70] flex flex-col items-center justify-center"
              >
                <span className="text-xs sm:text-sm font-black leading-none">0 Fallados</span>
                <span className="text-[8px] sm:text-[9px] uppercase mt-0.5 opacity-80">Sin puntos</span>
              </button>
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[#203a70]/50">
              <button
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  onOpenSubstitutionModal('free_throws');
                }}
                className="px-2 py-0.5 bg-[#132a58] hover:bg-[#1c3f84] text-amber-300 hover:text-white border border-amber-500/60 rounded-lg text-[10px] font-mono font-bold flex items-center gap-1 active:scale-95 transition"
                title="Realizar cambios durante tiros libres de bonus del rival"
              >
                <Users className="w-3 h-3 text-amber-400" />
                <span>Realizar Cambios</span>
              </button>
              <button
                onClick={() => setBonusFreeThrowPrompt(null)}
                className="text-[10px] text-slate-400 hover:text-slate-200 underline"
              >
                Sin tiros libres (saque/ataque)
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderAssistPrompt = () => {
    if (!assistPromptForEvent) return null;
    return (
      <div className="bg-[#122b5e] border-y border-[#3b82f6] px-2 py-1.5 text-center animate-in fade-in sticky top-0 z-30 shadow-xl shrink-0">
        <div className="flex items-center justify-between max-w-md mx-auto mb-1">
          <span className="text-[10px] text-amber-300 font-bold uppercase tracking-wide">
            ¿Quién dio la Asistencia?
          </span>
          <button
            onClick={() => handleAssistSelection(undefined)}
            className="text-[9px] bg-[#1a3875] text-slate-200 px-1.5 py-0.5 rounded font-mono hover:text-white border border-[#2b519e]"
          >
            Sin asistencia ✕
          </button>
        </div>
        <div className="max-w-md mx-auto grid grid-cols-4 gap-1">
          {playersOnCourt
            .filter(p => p.id !== assistPromptForEvent.scorerId)
            .map(p => (
              <button
                key={p.id}
                onClick={() => handleAssistSelection(p.id)}
                className="bg-[#1c3f84] hover:bg-[#2552a8] text-white border border-[#3b82f6] rounded-lg p-1.5 text-center active:scale-95 font-mono shadow"
              >
                <div className="text-base font-black text-amber-300">#{p.number}</div>
                <div className="text-[9px] font-bold truncate">{p.name.split(' ')[0]}</div>
              </button>
            ))}
        </div>
      </div>
    );
  };

  const renderBottomBar = (compact = false) => {
    return (
      <div className={`bg-[#0e224a]/95 ${compact ? 'p-0.5 sm:p-1' : 'border-t border-[#203a70] px-2 sm:px-4 py-0.5 sm:py-1 pb-[max(0.3rem,env(safe-area-inset-bottom))]'} z-40 shrink-0 select-none`}>
        <div className="max-w-3xl md:max-w-4xl mx-auto flex items-center justify-between gap-1 sm:gap-2">
          {/* Recent Action Tag & Drawer Toggle */}
          <div className="flex items-center gap-1.5 grow overflow-hidden min-w-0">
            <button
              onClick={() => {
                playSound('click', game.settings.soundEnabled);
                triggerHaptic('light', game.settings.vibrationEnabled);
                setShowHistoryDrawer(true);
              }}
              className="p-0.5 px-2 text-slate-200 border rounded-lg text-[10px] sm:text-xs font-mono flex items-center gap-1 shrink-0 active:scale-95 transition bg-[#132a58] hover:bg-[#1c3f84] border-[#28498f] shadow-sm hover:border-amber-400/70"
              title="Desplegar historial de jugadas y eliminar jugadas erróneas"
            >
              <History className="w-3.5 h-3.5 text-amber-400" />
              <span className="font-bold">Historial ({game.events.length})</span>
            </button>

            {recentEvent ? (
              <div className="truncate text-[10px] sm:text-xs font-mono text-slate-200 min-w-0">
                <span className="text-slate-400 text-[9px] hidden xs:inline">Última:</span>{' '}
                <strong className="text-amber-300 font-bold truncate">
                  {recentEvent.isOpponentAction
                    ? recentEvent.actionLabel
                    : `#${recentEvent.playerNumber} ${recentEvent.playerName?.split(' ')[0]} - ${recentEvent.actionLabel}`}
                </strong>
              </div>
            ) : (
              <div className="text-[10px] sm:text-xs text-slate-400 italic font-mono truncate">Esperando jugada...</div>
            )}
          </div>

          {/* Quick Undo Action Button */}
          {onUndoLastAction && (
            <button
              type="button"
              onClick={() => {
                if (isActionsLocked) return;
                playSound('click', game.settings.soundEnabled);
                triggerHaptic('undo', game.settings.vibrationEnabled);
                onUndoLastAction();
              }}
              disabled={isActionsLocked || !recentEvent}
              className="p-1 px-2.5 bg-rose-900/80 hover:bg-rose-800 text-rose-200 rounded-lg text-[10px] font-mono font-bold border border-rose-600/60 flex items-center gap-1 disabled:opacity-30 disabled:pointer-events-none transition active:scale-95 shrink-0 shadow-sm"
              title="Deshacer última acción"
            >
              <Undo2 className="w-3.5 h-3.5 text-rose-300" />
              <span>Deshacer</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={`h-full max-h-full w-full bg-[#0B1C3D] text-[#FFFDF7] flex flex-col ${isLandscapeTablet ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain'} select-none px-safe`}>
      {/* 1. TOP BAR: LANDSCAPE (CENTERED QUARTER CLOCK & ALL CONTROLS) VS PORTRAIT */}
      {isLandscapeTablet ? (
        <CourtLandscapeHeader
          game={game}
          homeIsBonus={homeIsBonus}
          awayIsBonus={awayIsBonus}
          shotClockSecs={shotClockSecs}
          bonusLimit={bonusLimit}
          isWakeLockActive={isWakeLockActive}
          currentShotMode={currentShotMode}
          isActionsLocked={isActionsLocked}
          isEditingFinishedGame={isEditingFinishedGame}
          onToggleEditFinishedGame={() => {
            playSound('click', game.settings.soundEnabled);
            triggerHaptic('medium', game.settings.vibrationEnabled);
            setIsEditingFinishedGame(prev => !prev);
          }}
          toggleClock={toggleClock}
          adjustSeconds={adjustSeconds}
          handleResetShotClock={handleResetShotClock}
          handleToggleShotClock={handleToggleShotClock}
          onLogOpponentAction={handleLogOpponentActionGuarded}
          onOpenRivalRoster={() => setShowRivalRosterModal(true)}
          onOpenScoutingDorsal={() => {
            if (isActionsLocked) return;
            setScoutingOppAction('OPP_2P');
          }}
          onTriggerOpponentFoulBonus={(count) => {
            if (isActionsLocked) return;
            triggerHaptic('bonus', game.settings.vibrationEnabled);
            setBonusFreeThrowPrompt({ team: 'away', count });
          }}
          onToggleCourtMode={onToggleCourtMode}
          onToggleWakeLock={handleToggleWakeLock}
          onOpenShotChart={onOpenShotChart}
          onOpenOfficialSheet={onOpenOfficialSheet}
          onOpenQuickTimeAdjust={() => {
            if (isActionsLocked) return;
            setShowQuickTimeAdjustModal(true);
          }}
          onTriggerTimeout={(team) => {
            if (isActionsLocked) return;
            setTimeoutModalTeam(team);
          }}
          onOpenProBenefits={() => setShowProBenefitsModal(true)}
          onOpenTutorial={onOpenTutorial}
          onCloseMatch={() => {
            playSound('click', game.settings.soundEnabled);
            triggerHaptic('medium', game.settings.vibrationEnabled);
            setShowCloseConfirmModal(true);
          }}
          onCycleShotMode={handleCycleShotMode}
          onSelectQuarter={(quarter) => {
            if (isActionsLocked) return;
            triggerHaptic('medium', game.settings.vibrationEnabled);
            playSound('click', game.settings.soundEnabled);
            onUpdateGame(prev => ({
              ...prev,
              currentQuarter: quarter,
              currentSecondsRemaining: prev.settings.quarterDurationMinutes * 60,
              isClockRunning: false,
              homeQuarterFouls: 0,
              awayQuarterFouls: 0,
            }));
          }}
          onOpenCloudSync={onOpenCloudSync}
          onOpenSpectatorQR={handleOpenSpectatorQR}
          onOpenAISubHelper={() => setShowAISubHelperModal(true)}
          onOpenTacticalBoard={onOpenTacticalBoard}
          onOpenHistoryModal={() => setShowHistoryDrawer(true)}
          onOpenNewGameModal={onOpenNewGameModal}
          onOpenPWAInstall={onOpenPWAInstall}
          onOpenSettings={onOpenSettings}
          onToggleBatterySaver={onToggleBatterySaver}
          isOnline={isOnline}
        />
      ) : (
        <div className={`bg-[#0B1C3D] border-b border-[#203a70] px-1.5 sm:px-3 py-1 ${showPortraitToolsDropdown ? 'z-[99999]' : 'z-30'} shrink-0 relative select-none overflow-x-auto scrollbar-none`}>
          <div className="max-w-3xl lg:max-w-4xl mx-auto w-full flex items-center justify-between text-xs gap-1 sm:gap-1.5">
            {/* Left: Salir, Pantalla Completa, Anti-bloqueo y Ahorro Batería */}
            <div className="flex items-center gap-1 shrink-0">
            {/* Exit Court Mode button */}
            <button
              onClick={onToggleCourtMode}
              className="px-2 py-0.5 bg-[#0E224A] hover:bg-[#16356E] text-[#F5C542] border border-[#D4AF37]/50 rounded-lg font-mono font-bold flex items-center gap-1 active:scale-95 transition text-[10px] sm:text-[11px]"
              title="Salir de Modo Pista y volver a la vista completa"
            >
              <ZapOff className="w-3 h-3 text-[#F5C542]" />
              <span className="hidden xs:inline">SALIR</span>
            </button>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={() => {
                toggleFullscreen();
                triggerHaptic('light', game.settings.vibrationEnabled);
              }}
              className={`p-1 px-1.5 rounded-lg font-mono font-bold flex items-center gap-1 active:scale-95 transition text-[10px] sm:text-[11px] border ${
                isFullscreen
                  ? 'bg-[#D4AF37] text-[#0B1C3D] border-[#F5C542]'
                  : 'bg-[#0E224A] hover:bg-[#16356E] text-slate-300 border-[#203a70]'
              }`}
              title={isFullscreen ? 'Salir de pantalla completa' : 'Ver a pantalla completa'}
            >
              {isFullscreen ? <Minimize className="w-3 h-3" /> : <Maximize className="w-3 h-3" />}
            </button>

            {/* Anti-Bloqueo Móvil (Keep Screen Awake) */}
            <button
              type="button"
              onClick={handleToggleWakeLock}
              className={`p-1 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-mono font-bold flex items-center gap-1 transition active:scale-95 border ${
                isWakeLockActive
                  ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300'
                  : 'bg-[#0E224A] border-[#203a70] text-slate-400 hover:text-white'
              }`}
              title={isWakeLockActive ? 'Anti-bloqueo activo (pantalla no se apaga)' : 'Activar anti-bloqueo'}
            >
              {isWakeLockActive ? <Sun className="w-3 h-3 text-emerald-400" /> : <Moon className="w-3 h-3 text-slate-400" />}
            </button>

            {/* Battery Refresh Rate Badge / Toggle (100ms vs 1s) */}
            <button
              type="button"
              onClick={() => {
                if (onToggleBatterySaver) onToggleBatterySaver();
                else if (onOpenSettings) onOpenSettings();
              }}
              className={`px-1.5 py-0.5 rounded-lg border text-[10px] font-mono font-bold flex items-center gap-1 transition active:scale-95 shrink-0 ${
                isBatterySaving
                  ? 'bg-amber-950/90 border-amber-500/80 text-amber-300 shadow-sm animate-pulse'
                  : 'bg-[#0E224A] border-[#203a70] text-slate-300 hover:text-white'
              }`}
              title={isBatterySaving ? 'Ahorro de batería activo: visualización a 1s (pulsa para cambiar a 100ms)' : 'Visualización a 100ms (pulsa para activar ahorro 1s)'}
            >
              <Battery className={`w-3 h-3 ${isBatterySaving ? 'text-amber-400' : 'text-slate-400'}`} />
              <span className="hidden sm:inline">{isBatterySaving ? '1s Ahorro' : '100ms'}</span>
              <span className="sm:hidden font-mono text-[9px]">{isBatterySaving ? '1s' : '100ms'}</span>
            </button>
          </div>

          {/* Center: Offline or Status */}
          <div className="flex items-center gap-1 shrink-0">
            {!isOnline && (
              <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/90 border border-amber-600/70 text-amber-300 text-[10px] font-mono font-bold animate-pulse" title="Sin conexión: guardado local en la memoria de la tablet">
                <WifiOff className="w-3 h-3 text-amber-400 shrink-0" />
                <span>Local OK</span>
              </div>
            )}
          </div>

          {/* Right: Match Actions & Consolidated Tools Dropdown */}
          <div className="flex items-center gap-1 shrink-0 relative">
            {game.status === 'finished' ? (
              <div className="flex items-center gap-1 shrink-0">
                {onOpenNewGameModal && (
                  <button
                    type="button"
                    onClick={() => {
                      playSound('click', game.settings.soundEnabled);
                      triggerHaptic('medium', game.settings.vibrationEnabled);
                      onOpenNewGameModal();
                    }}
                    className="p-1 px-2 rounded-lg text-[10px] font-black font-mono flex items-center gap-1 transition active:scale-95 shadow-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 border border-emerald-300 animate-pulse"
                    title="Empezar un nuevo partido desde cero"
                  >
                    <PlusCircle className="w-3 h-3 text-slate-950" />
                    <span>NUEVO</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('medium', game.settings.vibrationEnabled);
                    setIsEditingFinishedGame(prev => !prev);
                  }}
                  className={`p-1 px-2 rounded-lg text-[10px] font-black font-mono flex items-center gap-1 transition active:scale-95 shadow-sm ${
                    isEditingFinishedGame
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400'
                      : 'bg-amber-500 hover:bg-amber-400 text-black border border-amber-300'
                  }`}
                  title={isEditingFinishedGame ? 'Finalizar retoques y volver a bloquear' : 'Editar datos del partido'}
                >
                  {isEditingFinishedGame ? (
                    <>
                      <Lock className="w-3 h-3" />
                      <span>BLOQUEAR</span>
                    </>
                  ) : (
                    <>
                      <Edit className="w-3 h-3" />
                      <span>EDITAR</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('medium', game.settings.vibrationEnabled);
                    window.dispatchEvent(new CustomEvent('open-coach-pinety-modal'));
                  }}
                  className="p-1 px-2 bg-emerald-950/90 hover:bg-emerald-900 text-emerald-300 border border-emerald-600/70 rounded-lg text-[10px] font-black font-mono flex items-center gap-1 transition active:scale-95 shadow-xs"
                  title="Sincronizar con Coach Pinety"
                >
                  <Send className="w-3 h-3 text-emerald-400" />
                  <span className="hidden xs:inline">Pinety</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('medium', game.settings.vibrationEnabled);
                    setShowCloseConfirmModal(true);
                  }}
                  className="p-1 px-2 bg-red-950/90 hover:bg-red-900 text-red-200 border border-red-600/70 rounded-lg text-[10px] font-black font-mono flex items-center gap-1 transition active:scale-95 shadow-xs"
                  title="Finalizar y cerrar el partido"
                >
                  <Flag className="w-3 h-3 text-red-400" />
                  <span className="hidden xs:inline">Cerrar</span>
                </button>
              </div>
            )}

            {/* Consolidated Tools Menu Dropdown (Replaces clutter of 12+ separate buttons!) */}
            <div className="relative z-50">
              <button
                type="button"
                id="portrait-bench-more-tools-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  playSound('click', game.settings.soundEnabled);
                  triggerHaptic('light', game.settings.vibrationEnabled);
                  setShowPortraitToolsDropdown(prev => !prev);
                }}
                className={`p-1 px-2 rounded-lg border font-mono font-bold text-[10px] flex items-center gap-1 transition active:scale-95 shadow-sm ${
                  showPortraitToolsDropdown
                    ? 'bg-amber-500 text-slate-950 border-amber-300 ring-2 ring-amber-400'
                    : 'bg-[#132a58] hover:bg-[#1a3875] text-amber-300 border-amber-500/60'
                }`}
                title="Más herramientas y opciones de partido"
              >
                <MoreHorizontal className="w-3 h-3" />
                <span>Más</span>
                <ChevronDown className={`w-3 h-3 transition-transform ${showPortraitToolsDropdown ? 'rotate-180' : ''}`} />
              </button>

              {/* Popover - Fixed viewport overlay framed above fixed bottom bar */}
              {showPortraitToolsDropdown && (
                <>
                  <div
                    className="fixed inset-0 z-[99998] bg-black/85 backdrop-blur-md"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowPortraitToolsDropdown(false);
                    }}
                  />
                  <div
                    className="fixed right-2 sm:right-4 top-11 sm:top-12 bottom-16 sm:bottom-14 w-84 max-w-[95vw] bg-[#071328] border-2 border-[#D4AF37] rounded-2xl p-3.5 z-[99999] flex flex-col gap-2.5 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.95)] max-h-[calc(100dvh-5.5rem)] overflow-y-auto ring-4 ring-black/70 opacity-100 pb-8"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Title */}
                    <div className="flex items-center justify-between border-b border-blue-900/60 pb-1 px-1">
                      <span className="text-[11px] font-black uppercase tracking-wider text-amber-300 font-mono">
                        Herramientas y Opciones
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowPortraitToolsDropdown(false)}
                        className="p-1 rounded text-slate-400 hover:text-white"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* 1. SELECCIÓN DE TASA DE REFRESCO / BATERÍA */}
                    <div className="bg-[#071126] border border-blue-900/60 rounded-xl p-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                        <span className="font-bold flex items-center gap-1">
                          <Battery className={`w-3 h-3 ${isBatterySaving ? 'text-amber-400' : 'text-emerald-400'}`} />
                          Refresco del Marcador:
                        </span>
                        {batteryInfo.supported && batteryInfo.level !== null && (
                          <span className="text-amber-400 font-bold">{batteryInfo.level}% {batteryInfo.isCharging ? '⚡' : ''}</span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-[10px] font-mono">
                        <button
                          type="button"
                          onClick={() => {
                            if (onToggleBatterySaver) onToggleBatterySaver();
                            else if (onOpenSettings) onOpenSettings();
                          }}
                          className={`p-1.5 rounded-lg border text-center transition font-bold ${
                            !isBatterySaving
                              ? 'bg-blue-600 border-blue-400 text-white font-black'
                              : 'bg-[#0f1d3b] border-blue-900/60 text-slate-300 hover:bg-[#15274e]'
                          }`}
                        >
                          <div>100 ms</div>
                          <div className="text-[8px] opacity-75">Alta Precisión</div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (onToggleBatterySaver) onToggleBatterySaver();
                            else if (onOpenSettings) onOpenSettings();
                          }}
                          className={`p-1.5 rounded-lg border text-center transition font-bold ${
                            isBatterySaving
                              ? 'bg-gradient-to-r from-amber-500 to-orange-500 border-amber-300 text-slate-950 font-black'
                              : 'bg-[#0f1d3b] border-blue-900/60 text-slate-300 hover:bg-[#15274e]'
                          }`}
                        >
                          <div>1 segundo</div>
                          <div className="text-[8px] opacity-75">Ahorro Batería</div>
                        </button>
                      </div>
                    </div>

                    {/* 2. ANOTACIÓN Y TÁCTICA */}
                    <div className="space-y-0.5">
                      <span className="text-[9px] uppercase font-mono font-bold text-slate-400 px-1">
                        Anotación y Táctica
                      </span>

                      {onOpenTacticalBoard && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenTacticalBoard();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <span className="text-xs">📋</span>
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Pizarra Táctica (Canvas)</p>
                            <p className="text-[9px] text-slate-400">Dibujar sistemas, saques y jugadas</p>
                          </div>
                        </button>
                      )}

                      {handleCycleShotMode && (
                        <button
                          type="button"
                          onClick={() => {
                            handleCycleShotMode();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <span className="text-xs">🎯</span>
                          <div className="flex-1">
                            <div className="flex items-center justify-between">
                              <p className="font-bold text-[11px] leading-tight">Modo Carta de Tiro</p>
                              <span className="text-[9px] font-mono text-amber-300 uppercase font-bold">
                                {currentShotMode === 'off' ? 'Rápido' : currentShotMode === 'all' ? 'Todos' : 'Canastas'}
                              </span>
                            </div>
                            <p className="text-[9px] text-slate-400">Alternar tiro rápido o posición exacta</p>
                          </div>
                        </button>
                      )}

                      {onOpenShotChart && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenShotChart();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <Crosshair className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Ver Mapa de Tiro</p>
                            <p className="text-[9px] text-slate-400">Zonas de tiro y porcentajes de acierto</p>
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setShowPortraitToolsDropdown(false);
                          setShowHistoryDrawer(true);
                        }}
                        className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                      >
                        <History className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <div className="flex-1">
                          <div className="flex items-center justify-between">
                            <p className="font-bold text-[11px] leading-tight">Historial de Jugadas</p>
                            <span className="text-[9px] font-mono text-slate-400">({game.events.length})</span>
                          </div>
                          <p className="text-[9px] text-slate-400">Revisar o corregir acciones anteriores</p>
                        </div>
                      </button>
                    </div>

                    {/* 3. CONEXIONES Y ACTAS */}
                    <div className="space-y-0.5 pt-1 border-t border-blue-900/60">
                      <span className="text-[9px] uppercase font-mono font-bold text-slate-400 px-1">
                        Conexiones y Actas
                      </span>

                      <button
                        type="button"
                        onClick={() => {
                          setShowPortraitToolsDropdown(false);
                          handleOpenSpectatorQR();
                        }}
                        className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-cyan-200 transition"
                      >
                        <QrCode className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <div className="flex-1">
                          <p className="font-bold text-[11px] leading-tight">QR Seguidores en Directo</p>
                          <p className="text-[9px] text-slate-400">Para que la afición siga el partido</p>
                        </div>
                      </button>

                      {onOpenCloudSync && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenCloudSync();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <Radio className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Vincular Tablet ↔ Mesa / PC</p>
                            <p className="text-[9px] text-slate-400">Sincronización por PIN o red local</p>
                          </div>
                        </button>
                      )}

                      {onOpenOfficialSheet && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenOfficialSheet();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <FileText className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Acta Oficial FIBA (PDF)</p>
                            <p className="text-[9px] text-slate-400">Generar o imprimir hoja de partido</p>
                          </div>
                        </button>
                      )}
                    </div>

                    {/* 4. CONFIGURACIÓN Y TUTORIAL */}
                    <div className="space-y-0.5 pt-1 border-t border-blue-900/60">
                      {onOpenSettings && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenSettings();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <Settings className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Ajustes y Batería</p>
                            <p className="text-[9px] text-slate-400">Configurar tasa de refresco y reglas</p>
                          </div>
                        </button>
                      )}

                      {onOpenPWAInstall && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenPWAInstall();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-orange-200 transition"
                        >
                          <Download className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Instalar App en la Tablet</p>
                            <p className="text-[9px] text-slate-400">Icono propio en pantalla de inicio</p>
                          </div>
                        </button>
                      )}

                      {onOpenTutorial && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortraitToolsDropdown(false);
                            onOpenTutorial();
                          }}
                          className="w-full flex items-center gap-2 p-1.5 rounded-lg hover:bg-[#132a58] text-left text-slate-200 transition"
                        >
                          <HelpCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <div className="flex-1">
                            <p className="font-bold text-[11px] leading-tight">Ayuda y Tutorial</p>
                            <p className="text-[9px] text-slate-400">Guía de uso para anotadores</p>
                          </div>
                        </button>
                      )}

                      {/* Botón explícito para cerrar y margen inferior */}
                      <button
                        type="button"
                        onClick={() => setShowPortraitToolsDropdown(false)}
                        className="w-full mt-2 py-2 bg-gradient-to-r from-slate-800 to-slate-900 hover:from-amber-500 hover:to-amber-600 hover:text-slate-950 text-slate-300 font-bold font-mono text-[11px] rounded-xl border border-amber-500/40 flex items-center justify-center gap-1.5 shadow-md transition active:scale-95"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Cerrar menú</span>
                      </button>
                    </div>
                    <div className="h-4 shrink-0" />
                  </div>
                </>
              )}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* 2. MAIN DIGITAL SCOREBOARD (PORTRAIT ONLY - LANDSCAPE HAS IT IN LEFT COLUMN) */}
      {!isLandscapeTablet && (
        <div className="w-full max-w-3xl lg:max-w-4xl mx-auto px-2 pt-0.5 sm:pt-1 shrink-0">
          <CourtScoreboard
          game={game}
          homeIsBonus={homeIsBonus}
          awayIsBonus={awayIsBonus}
          shotClockSecs={shotClockSecs}
          bonusLimit={bonusLimit}
          compact={true}
          isActionsLocked={isActionsLocked}
          isEditingFinishedGame={isEditingFinishedGame}
          toggleClock={toggleClock}
          adjustSeconds={adjustSeconds}
          handleResetShotClock={handleResetShotClock}
          handleToggleShotClock={handleToggleShotClock}
          onLogOpponentAction={handleLogOpponentActionGuarded}
          onOpenRivalRoster={() => setShowRivalRosterModal(true)}
          onOpenScoutingDorsal={() => {
            if (isActionsLocked) return;
            setScoutingOppAction('OPP_2P');
          }}
          onTriggerOpponentFoulBonus={(count) => {
            if (isActionsLocked) return;
            triggerHaptic('bonus', game.settings.vibrationEnabled);
            setBonusFreeThrowPrompt({ team: 'away', count });
          }}
          onOpenQuickTimeAdjust={() => {
            if (isActionsLocked) return;
            setShowQuickTimeAdjustModal(true);
          }}
          onTriggerTimeout={(team) => {
            if (isActionsLocked) return;
            setTimeoutModalTeam(team);
          }}
          onOpenProBenefits={() => setShowProBenefitsModal(true)}
          onOpenSpectatorQR={handleOpenSpectatorQR}
        />
      </div>
      )}

      {/* LOCKED OR EDITING BANNER NOTIFICATION (PORTRAIT) */}
      {!isLandscapeTablet && isActionsLocked && (
        <div className="bg-gradient-to-r from-amber-950/95 via-amber-900/90 to-amber-950/95 border-y border-amber-600/60 text-amber-200 px-3 py-1.5 flex items-center justify-between text-xs font-mono shrink-0 shadow-lg animate-in fade-in">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-400 shrink-0" />
            <div className="flex flex-col">
              <span className="font-black text-amber-300">PARTIDO CERRADO · RELOJ 00:00</span>
              <span className="text-[10px] text-amber-200/80 font-sans">Registro de datos bloqueado</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenNewGameModal && (
              <button
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  triggerHaptic('medium', game.settings.vibrationEnabled);
                  onOpenNewGameModal();
                }}
                className="px-2.5 py-1 bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-black rounded-lg text-xs flex items-center gap-1.5 shadow active:scale-95 transition"
              >
                <PlusCircle className="w-3.5 h-3.5 text-slate-950" />
                <span>NUEVO PARTIDO</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                playSound('click', game.settings.soundEnabled);
                triggerHaptic('medium', game.settings.vibrationEnabled);
                setIsEditingFinishedGame(true);
              }}
              className="px-2.5 py-1 bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-black font-black rounded-lg text-xs flex items-center gap-1.5 shadow active:scale-95 transition"
            >
              <Edit className="w-3.5 h-3.5" />
              <span>EDITAR</span>
            </button>
          </div>
        </div>
      )}

      {!isLandscapeTablet && isGameFinished && isEditingFinishedGame && (
        <div className="bg-gradient-to-r from-emerald-950/95 via-emerald-900/90 to-emerald-950/95 border-y border-emerald-500/60 text-emerald-200 px-3 py-1.5 flex items-center justify-between text-xs font-mono shrink-0 shadow-lg animate-in fade-in">
          <div className="flex items-center gap-2">
            <Unlock className="w-4 h-4 text-emerald-400 shrink-0 animate-pulse" />
            <div className="flex flex-col">
              <span className="font-black text-emerald-300">MODO EDICIÓN ACTIVO</span>
              <span className="text-[10px] text-emerald-200/80 font-sans">Puedes retocar acciones o deshacer eventos</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              playSound('click', game.settings.soundEnabled);
              triggerHaptic('medium', game.settings.vibrationEnabled);
              setIsEditingFinishedGame(false);
              saveGameToLibrary(game);
            }}
            className="px-2.5 py-1 bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-black font-black rounded-lg text-xs flex items-center gap-1.5 shadow active:scale-95 transition"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>BLOQUEAR</span>
          </button>
        </div>
      )}

      {/* 3. TOAST FEEDBACK */}
      {lastActionToast && (
        <div className="bg-orange-600 text-white font-mono font-bold text-[11px] px-2 py-1 text-center sticky top-0 z-30 shadow-md flex items-center justify-center gap-1.5 animate-in fade-in shrink-0">
          <Flame className="w-3.5 h-3.5 fill-white" />
          <span>{lastActionToast}</span>
        </div>
      )}

      {/* 3. ASSIST & BONUS PROMPTS (PORTRAIT ONLY - LANDSCAPE HANDLES IN ITS COLUMNS) */}
      {!isLandscapeTablet && bonusFreeThrowPrompt && renderBonusAssistant()}
      {!isLandscapeTablet && assistPromptForEvent && renderAssistPrompt()}

      {/* 3.1 SUBTLE ROTATION & EQUAL MINUTES ALERT (PORTRAIT) */}
      {(() => {
        const fatiguedPlayersOnCourt = playersOnCourt.filter(p => isPlayerFatigued(p));
        const lowMinuteBenchPlayers = benchPlayers.filter(p => isPlayerLowMinutes(p, teamMinutesDistributionStats));

        if (
          isLandscapeTablet ||
          (fatiguedPlayersOnCourt.length === 0 && lowMinuteBenchPlayers.length === 0) ||
          isActionsLocked
        ) {
          return null;
        }

        return (
          <div className="max-w-3xl md:max-w-4xl mx-auto w-full px-2 pt-1 select-none animate-in fade-in shrink-0">
            <div className="flex items-center justify-between px-2.5 py-1 rounded-xl bg-gradient-to-r from-amber-950/80 via-[#0E224A] to-sky-950/80 border border-amber-500/40 text-amber-200 text-[10px] sm:text-xs font-mono shadow-sm">
              <div className="flex items-center gap-1.5 min-w-0 truncate">
                {fatiguedPlayersOnCourt.length > 0 ? (
                  <Flame className="w-3.5 h-3.5 text-amber-400 animate-pulse shrink-0" />
                ) : (
                  <Scale className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                )}
                <span className="truncate text-slate-200">
                  {fatiguedPlayersOnCourt.length > 0 && lowMinuteBenchPlayers.length > 0 ? (
                    <>
                      <strong className="text-amber-300">Rotación y Reparto:</strong> #{fatiguedPlayersOnCourt[0].number} (&gt;6' en pista) ➔ Dar entrada a #{lowMinuteBenchPlayers[0].number} {lowMinuteBenchPlayers[0].name.split(' ')[0]} ({formatMinutesPlayed(lowMinuteBenchPlayers[0].minutesPlayedSeconds || 0)})
                    </>
                  ) : fatiguedPlayersOnCourt.length > 0 ? (
                    <>
                      <strong className="text-amber-300">Fatiga (&gt;6'):</strong>{' '}
                      {fatiguedPlayersOnCourt
                        .map(
                          p =>
                            `#${p.number} ${p.name.split(' ')[0]} (${formatMinutesPlayed(
                              getPlayerConsecutiveCourtSeconds(p)
                            )})`
                        )
                        .join(', ')}{' '}
                      &gt;6 min seguidos
                    </>
                  ) : (
                    <>
                      <strong className="text-sky-300">Reparto de Minutos:</strong> {lowMinuteBenchPlayers.length} suplentes llevan muy pocos minutos ({lowMinuteBenchPlayers.map(p => '#' + p.number).join(', ')})
                    </>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0 ml-1.5">
                <button
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('light', game.settings.vibrationEnabled);
                    setShowMinutesBalanceModal(true);
                  }}
                  className="px-2 py-0.5 bg-[#0E224A] hover:bg-[#16356E] text-sky-300 hover:text-white rounded-lg text-[9px] sm:text-[10px] font-bold border border-sky-500/40 transition active:scale-95 flex items-center gap-1"
                  title="Ver balance y reparto equitativo de minutos de la plantilla"
                >
                  <Scale className="w-2.5 h-2.5" />
                  <span>Reparto</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('light', game.settings.vibrationEnabled);
                    setShowAISubHelperModal(true);
                  }}
                  className="px-2 py-0.5 bg-gradient-to-r from-purple-900/60 to-amber-900/60 hover:from-purple-800/80 hover:to-amber-800/80 text-amber-300 hover:text-white rounded-lg text-[9px] sm:text-[10px] font-bold border border-amber-500/50 transition active:scale-95 flex items-center gap-1 shadow-sm"
                  title="Asistente IA de Rotaciones: sugiere automáticamente cambios por fatiga y minutos"
                >
                  <Sparkles className="w-2.5 h-2.5 text-amber-400 animate-pulse" />
                  <span>IA Rotar</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSound('click', game.settings.soundEnabled);
                    triggerHaptic('light', game.settings.vibrationEnabled);
                    onOpenSubstitutionModal();
                  }}
                  className="px-2 py-0.5 bg-amber-500 hover:bg-amber-400 active:scale-95 text-black font-black rounded-lg text-[9px] sm:text-[10px] uppercase shrink-0 transition flex items-center gap-1 shadow-sm"
                  title="Abrir ventana de cambios para equilibrar minutos y dar descanso"
                >
                  <ArrowRightLeft className="w-2.5 h-2.5 stroke-[2.5]" />
                  <span>Rotar</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 3.2 BARRA DE ANOTACIÓN Y ACCIONES DEL EQUIPO RIVAL */}
      {!isLandscapeTablet && (
        <div className="max-w-3xl md:max-w-4xl mx-auto w-full px-2 pt-1 select-none shrink-0">
          <div className="bg-gradient-to-r from-[#071328] via-[#0E224A] to-[#071328] border border-sky-500/50 rounded-xl px-2.5 py-1 flex items-center justify-between shadow-md gap-1.5 sm:gap-2">
            {/* Info Rival y Botón discreto de editar */}
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0" />
              <span className="text-[11px] sm:text-xs font-mono font-black text-sky-300 uppercase tracking-tight truncate max-w-[90px] sm:max-w-[130px]">
                {game.awayTeamName || 'Rival'}
              </span>
              {/* Botón discreto para editar jugadores rivales */}
              <button
                type="button"
                id="court-edit-rival-discrete-btn"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  triggerHaptic('light', game.settings.vibrationEnabled);
                  setShowRivalRosterModal(true);
                }}
                className="p-1 rounded-md text-slate-400 hover:text-sky-300 hover:bg-sky-950/70 transition active:scale-90 shrink-0"
                title="Editar plantilla del equipo rival (dorsales y nombres)"
              >
                <Edit2 className="w-3 h-3 text-sky-400/80 hover:text-sky-300" />
              </button>
              <span className="font-scoreboard font-black text-xs sm:text-sm text-white ml-0.5 px-1 py-0.2 bg-black/40 rounded border border-sky-500/30">
                {game.awayScore}p
              </span>
            </div>

            {/* Botones de Anotación y Falta del Rival */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <button
                type="button"
                id="rival-bar-score-1p-btn"
                onClick={() => handleLogOpponentActionGuarded('OPP_1P')}
                disabled={isActionsLocked}
                className="px-2 py-1 rounded-lg bg-[#0E2045] hover:bg-[#16356E] border border-cyan-500/60 text-cyan-300 font-mono font-black text-[10px] sm:text-xs active:scale-95 transition shadow-xs disabled:opacity-40"
                title="+1 Tiro Libre Rival"
              >
                +1 TL
              </button>
              <button
                type="button"
                id="rival-bar-score-2p-btn"
                onClick={() => handleOpenRivalShotPlacement('OPP_2P')}
                disabled={isActionsLocked}
                className="px-2 py-1 rounded-lg bg-emerald-950/90 hover:bg-emerald-900 border border-emerald-500/70 text-emerald-300 font-mono font-black text-[10px] sm:text-xs active:scale-95 transition shadow-xs disabled:opacity-40 flex items-center gap-1"
                title="+2 Canasta Rival (Toca en la pista para marcar dónde metió el punto)"
              >
                <span>+2 Canasta</span>
                <span className="text-[10px]">🎯</span>
              </button>
              <button
                type="button"
                id="rival-bar-score-3p-btn"
                onClick={() => handleOpenRivalShotPlacement('OPP_3P')}
                disabled={isActionsLocked}
                className="px-2 py-1 rounded-lg bg-amber-950/90 hover:bg-amber-900 border border-amber-500/70 text-amber-300 font-mono font-black text-[10px] sm:text-xs active:scale-95 transition shadow-xs disabled:opacity-40 flex items-center gap-1"
                title="+3 Triple Rival (Toca en la pista para marcar dónde metió el punto)"
              >
                <span>+3 Triple</span>
                <span className="text-[10px]">🎯</span>
              </button>
              {/* Botón de falta del equipo rival proporcionado */}
              <button
                type="button"
                id="rival-bar-foul-btn"
                onClick={() => {
                  handleLogOpponentActionGuarded('OPP_FOUL');
                  const nextAwayFouls = (game.awayQuarterFouls || 0) + 1;
                  if (nextAwayFouls >= bonusLimit) {
                    triggerHaptic('bonus', game.settings.vibrationEnabled);
                    setBonusFreeThrowPrompt({ team: 'away', count: nextAwayFouls });
                  }
                }}
                disabled={isActionsLocked}
                className={`px-2 py-1 rounded-lg text-[10px] sm:text-xs font-mono font-black flex items-center gap-1 transition active:scale-95 border shadow-sm disabled:opacity-40 ${
                  awayIsBonus
                    ? 'bg-red-600 hover:bg-red-500 text-white border-red-300 animate-pulse'
                    : 'bg-red-950/90 hover:bg-red-900 text-rose-200 border-red-600/80'
                }`}
                title="Sumar falta al equipo rival"
              >
                <span className="uppercase">+FALTA RIVAL</span>
                <span className="bg-black/50 text-white px-1.5 py-0.2 rounded font-black text-[10px]">
                  {game.awayQuarterFouls || 0}
                </span>
                {awayIsBonus && (
                  <span className="text-[8px] bg-white text-red-600 px-0.5 rounded font-black">
                    BONUS
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. JUGADORES EN PISTA / PISTA PARQUET CON LOGO BRAFA (PORTRAIT ONLY) */}
      {!isLandscapeTablet && (
        <div className="max-w-3xl md:max-w-4xl mx-auto w-full px-2 pt-0.5 sm:pt-1 shrink-0 select-none">
          <div className="flex items-center justify-between pb-1 px-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPortraitCourtViewMode('parquet')}
                className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold flex items-center gap-1 transition active:scale-95 ${
                  portraitCourtViewMode === 'parquet'
                    ? 'bg-amber-500 text-slate-950 font-black shadow-xs'
                    : 'bg-[#0E224A] text-slate-300 hover:text-white border border-[#203a70]'
                }`}
              >
                <span>🏀 Pista Parquet Brafa</span>
              </button>
              <button
                type="button"
                onClick={() => setPortraitCourtViewMode('carousel')}
                className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold flex items-center gap-1 transition active:scale-95 ${
                  portraitCourtViewMode === 'carousel'
                    ? 'bg-amber-500 text-slate-950 font-black shadow-xs'
                    : 'bg-[#0E224A] text-slate-300 hover:text-white border border-[#203a70]'
                }`}
              >
                <span>Fichas ({playersOnCourt.length})</span>
              </button>
            </div>
            {pendingAction && (
              <span className="text-[10px] font-mono text-emerald-300 font-bold animate-pulse">
                Toca el jugador en la pista
              </span>
            )}
          </div>

          {portraitCourtViewMode === 'parquet' ? (
            <CourtTacticalParquetView
              game={game}
              playersOnCourt={playersOnCourt}
              benchPlayers={benchPlayers}
              selectedPlayerId={selectedPlayerId}
              pendingAction={pendingAction}
              onSelectPlayer={(id) => {
                if (isActionsLocked) return;
                if (pendingAction) {
                  const p = game.players.find(player => player.id === id);
                  if (p) {
                    executeActionForPlayer(p, pendingAction);
                    return;
                  }
                }
                onSelectPlayer(id);
              }}
              onPlayerAction={(p) => {
                if (isActionsLocked) return;
                if (pendingAction) {
                  executeActionForPlayer(p, pendingAction);
                }
              }}
              onOpenSubstitutionModal={onOpenSubstitutionModal}
              onPerformSubstitution={handlePerformDirectSub}
              isLandscape={false}
              isActionsLocked={isActionsLocked}
            />
          ) : (
            <CourtPlayersBar
              game={game}
              playersOnCourt={playersOnCourt}
              benchPlayers={benchPlayers}
              selectedPlayerId={selectedPlayerId}
              isPreGame={isPreGame}
              isLandscape={false}
              onSelectPlayer={(id) => {
                if (isActionsLocked) return;
                if (pendingAction) {
                  const p = game.players.find(player => player.id === id);
                  if (p) {
                    executeActionForPlayer(p, pendingAction);
                    return;
                  }
                }
                onSelectPlayer(id);
              }}
              onOpenSubstitutionModal={onOpenSubstitutionModal}
              onOpenStartingFiveModal={() => setShowStartingFiveModal(true)}
              onOpenMinutesBalanceModal={() => setShowMinutesBalanceModal(true)}
              onPerformSubstitution={handlePerformDirectSub}
            />
          )}
        </div>
      )}

      {/* 5. MAIN ACTION BUTTONS CONSOLE (PORTRAIT ONLY) */}
      {!isLandscapeTablet && (
        <div className={`max-w-3xl md:max-w-4xl mx-auto w-full px-1.5 sm:px-3 flex-1 min-h-[190px] overflow-y-auto overscroll-contain flex flex-col justify-evenly py-0.5 sm:py-1 transition-opacity duration-200 ${
          isActionsLocked ? 'opacity-35 pointer-events-none' : ''
        }`}>
          <CourtActionConsole
            onInitiateAction={handleInitiateAction}
            isLandscape={false}
          />
        </div>
      )}

      {/* 6. BOTTOM BAR (PORTRAIT ONLY - LANDSCAPE HAS IT IN LEFT COLUMN) */}
      {!isLandscapeTablet && renderBottomBar(false)}

      {/* 7. TABLET LANDSCAPE LAYOUT (FULL SQUAD ON LEFT + CENTERED ACTIONS ON RIGHT) */}
      {isLandscapeTablet && (
        <div className="flex-1 min-h-0 w-full flex flex-row items-stretch px-2 sm:px-3 py-0.5 gap-2.5 max-w-[1500px] mx-auto overflow-hidden">
          {/* LEFT COLUMN: ENTIRE ROSTER & DIRECT FAST IN-GAME SUBSTITUTIONS */}
          <div className="w-[42%] lg:w-[38%] xl:w-[35%] h-full min-h-0 flex flex-col justify-between overflow-y-auto overscroll-contain">
            <CourtRosterPanel
              game={game}
              playersOnCourt={playersOnCourt}
              benchPlayers={benchPlayers}
              selectedPlayerId={selectedPlayerId}
              isPreGame={isPreGame}
              onSelectPlayer={(id) => {
                if (isActionsLocked) return;
                if (pendingAction) {
                  const p = game.players.find(player => player.id === id);
                  if (p) {
                    executeActionForPlayer(p, pendingAction);
                    return;
                  }
                }
                onSelectPlayer(id);
              }}
              onPerformSubstitution={handlePerformDirectSub}
              onOpenSubstitutionModal={() => {
                if (isActionsLocked) return;
                onOpenSubstitutionModal();
              }}
              onOpenStartingFiveModal={() => {
                if (isActionsLocked) return;
                setShowStartingFiveModal(true);
              }}
              onOpenRosterModal={() => {
                if (isActionsLocked) return;
                if (onOpenRosterModal) onOpenRosterModal();
              }}
              onOpenMinutesBalanceModal={() => {
                if (isActionsLocked) return;
                setShowMinutesBalanceModal(true);
              }}
              onUndoLastAction={onUndoLastAction}
              onDeleteEvent={onDeleteEvent}
              onEditEvent={onEditEvent}
              onOpenHistoryModal={() => setShowHistoryDrawer(true)}
              recentEvent={recentEvent}
              isActionsLocked={isActionsLocked}
            />
          </div>

          {/* RIGHT COLUMN: PARQUET COURT / LIVE MATCH HUD (TOP) & ACTION CONSOLE AT BOTTOM */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col justify-between h-full p-1 overflow-y-auto overscroll-contain gap-1">
            {/* Top Prompt Area: Bonus / Assist + Parquet Court or Live Match Intelligence HUD */}
            <div className="shrink-0 space-y-1">
              {bonusFreeThrowPrompt && renderBonusAssistant()}
              {assistPromptForEvent && renderAssistPrompt()}

              <div className="flex items-center justify-between px-2 py-0.5 bg-[#0E224A] border border-[#203a70] rounded-lg text-[10px] font-mono">
                <div className="flex items-center gap-1.5 truncate">
                  <span className="text-[10px] uppercase font-bold text-[#F5C542]">Flujo:</span>
                  {pendingAction ? (
                    <span className="text-white font-black truncate flex items-center gap-1">
                      <span>Paso 2: Toca el jugador en pista para</span>
                      <span className="px-1.5 py-0.2 bg-amber-400 text-slate-950 font-black rounded text-[11px]">
                        {pendingActionDef?.shortLabel || pendingAction}
                      </span>
                    </span>
                  ) : (
                    <span className="text-slate-300 text-[11px]">
                      1º Pulsa la <span className="text-emerald-400 font-bold">Acción</span> abajo → 2º Selecciona el <span className="text-amber-400 font-bold">Jugador</span> en pista
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setCourtUpperViewMode('parquet')}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold transition ${
                      courtUpperViewMode === 'parquet'
                        ? 'bg-amber-400 text-slate-950 font-black shadow-xs'
                        : 'bg-[#071328] text-slate-400 hover:text-white border border-[#203a70]'
                    }`}
                    title="Ver pista de baloncesto suelo parquet con logo Fundació Brafa"
                  >
                    🏀 Pista Brafa
                  </button>
                  <button
                    type="button"
                    onClick={() => setCourtUpperViewMode('hud')}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold transition ${
                      courtUpperViewMode === 'hud'
                        ? 'bg-amber-400 text-slate-950 font-black shadow-xs'
                        : 'bg-[#071328] text-slate-400 hover:text-white border border-[#203a70]'
                    }`}
                    title="Ver estadísticas del partido y racha"
                  >
                    📊 Stats HUD
                  </button>
                  {pendingAction && (
                    <button
                      onClick={() => setPendingAction(null)}
                      className="text-[10px] text-rose-300 hover:text-white underline font-bold ml-1"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              {/* UPPER SECTION: PARQUET COURT WITH BRAFA LOGO (DEFAULT) OR HUD */}
              {courtUpperViewMode === 'parquet' ? (
                <CourtTacticalParquetView
                  game={game}
                  playersOnCourt={playersOnCourt}
                  benchPlayers={benchPlayers}
                  selectedPlayerId={selectedPlayerId}
                  pendingAction={pendingAction}
                  onSelectPlayer={(id) => {
                    if (isActionsLocked) return;
                    if (pendingAction) {
                      const p = game.players.find(player => player.id === id);
                      if (p) {
                        executeActionForPlayer(p, pendingAction);
                        return;
                      }
                    }
                    onSelectPlayer(id);
                  }}
                  onPlayerAction={(p) => {
                    if (isActionsLocked) return;
                    if (pendingAction) {
                      executeActionForPlayer(p, pendingAction);
                    }
                  }}
                  onOpenSubstitutionModal={onOpenSubstitutionModal}
                  onPerformSubstitution={handlePerformDirectSub}
                  isLandscape={true}
                  isActionsLocked={isActionsLocked}
                />
              ) : (
                <CourtLiveMatchHUD game={game} />
              )}
            </div>

            {/* Tactile Action Console anchored at bottom for comfortable thumb reach */}
            <div className={`mt-auto shrink-0 flex flex-col justify-end pt-1 transition-opacity duration-200 ${
              isActionsLocked ? 'opacity-35 pointer-events-none' : ''
            }`}>
              <CourtActionConsole
                onInitiateAction={handleInitiateAction}
                isLandscape={true}
              />
            </div>

            {/* Bottom Bar: Recent Play Event & Big Undo Button */}
            <div className="shrink-0 pt-0.5 border-t border-[#203a70]">
              {renderBottomBar(true)}
            </div>
          </div>
        </div>
      )}

      {/* 8. MODAL / OVERLAY: ESCOGER JUGADOR TRAS MARCAR LA ACCIÓN (SISTEMA ACCIÓN PRIMERO, LUEGO JUGADOR) */}
      {pendingAction && (() => {
        const isFoulConfirmation =
          pendingActionDef?.category === 'fouls' ||
          pendingAction === 'PF' ||
          pendingAction === 'TF' ||
          pendingAction === 'OF' ||
          pendingAction === 'UF' ||
          pendingAction === 'BF';
        const isFoulDrawn = pendingAction === 'FD';

        const actionModalTitle = isFoulDrawn
          ? '¿Quién ha recibido la falta?'
          : isFoulConfirmation
          ? `¿Quién ha cometido la falta (${pendingActionDef?.shortLabel})?`
          : pendingAction === '2PM' || pendingAction === '3PM'
          ? `¿Quién ha anotado ${pendingActionDef?.shortLabel}?`
          : pendingAction === '2PA' || pendingAction === '3PA'
          ? `¿Quién ha lanzado (fallo) ${pendingActionDef?.shortLabel}?`
          : pendingAction === 'FTM' || pendingAction === 'FTA'
          ? `¿Quién lanza el Tiro Libre (${pendingActionDef?.shortLabel})?`
          : `¿Quién ha hecho ${pendingActionDef?.shortLabel}?`;

        const actionModalSubtitle = isFoulDrawn
          ? 'Falta Personal Recibida o Provocada (+1 Val) • Preguntará si metió canasta'
          : pendingActionDef?.label || 'Selecciona el jugador que realiza la acción';

        return (
          <div className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex flex-col justify-end sm:justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain animate-in fade-in select-none">
            <div className={`bg-[#0B1C3D] border-2 rounded-2xl p-3 sm:p-4 pb-safe max-w-lg sm:max-w-xl md:max-w-2xl max-h-[92dvh] overflow-y-auto overscroll-contain w-full mx-auto my-auto shadow-2xl animate-in slide-in-from-bottom ${
              isFoulDrawn
                ? 'border-emerald-500 space-y-2.5'
                : isFoulConfirmation
                ? 'border-rose-500/80 space-y-2'
                : 'border-[#D4AF37] space-y-2.5'
            }`}>
              {/* Modal Header with Action badge */}
              <div className="flex items-center justify-between pb-1.5 border-b border-[#203a70]">
                <div className="flex items-center gap-2">
                  <div className={`px-2.5 py-1 font-mono font-black text-xs uppercase rounded shadow ${
                    isFoulDrawn
                      ? 'bg-emerald-500 text-slate-950'
                      : isFoulConfirmation
                      ? 'bg-red-500 text-white'
                      : 'bg-[#D4AF37] text-[#0B1C3D]'
                  }`}>
                    {pendingActionDef?.shortLabel || pendingAction}
                  </div>
                  <div>
                    <h3 className="font-extrabold text-xs sm:text-base text-white uppercase tracking-wide">
                      {actionModalTitle}
                    </h3>
                    <p className="text-[10px] sm:text-xs text-slate-300">
                      {actionModalSubtitle}
                    </p>
                  </div>
                </div>

                <button
                  onClick={() => setPendingAction(null)}
                  className="p-1 bg-[#0E224A] hover:bg-[#16356E] text-slate-300 hover:text-white rounded-full font-mono text-xs border border-[#203a70]"
                  title="Cancelar"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Quinteto en Pista (5 Buttons with Instant Synchronized Stats) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#F5C542] font-bold uppercase">
                  <span>Jugadores en pista:</span>
                  <span className="text-slate-400 text-[9px]">Toca un jugador</span>
                </div>

                <div className="grid grid-cols-5 gap-1 sm:gap-1.5">
                  {playersOnCourt.map(player => {
                    const stats = calculatePlayerStats(player, game.events);
                    const foulLimit = game.settings.foulOutLimit || 5;
                    const isFouledOut = stats.foulsPersonal >= foulLimit;
                    const isFoulDanger = stats.foulsPersonal === foulLimit - 1;
                    const consecutiveSeconds = getPlayerConsecutiveCourtSeconds(player);
                    const isFatigued = isPlayerFatigued(player);
                    const consecutiveMinsFormatted = formatMinutesPlayed(consecutiveSeconds);
                    const fatiguePct = Math.min(
                      100,
                      Math.round((consecutiveSeconds / CONTINUOUS_FATIGUE_LIMIT_SECONDS) * 100)
                    );

                    return (
                      <button
                        key={player.id}
                        onClick={() => handleConfirmPlayerForAction(player)}
                        className={`rounded-xl text-center transition flex flex-col justify-between border active:scale-95 shadow-lg ${
                          isFoulConfirmation
                            ? 'p-1 min-h-[76px] sm:min-h-[82px]'
                            : 'p-1.5 min-h-[86px] sm:min-h-[94px]'
                        } ${
                          isFouledOut
                            ? 'bg-red-950/60 border-red-800 text-red-400'
                            : isFoulDanger
                            ? 'bg-amber-950/60 border-amber-600 text-amber-200'
                            : 'bg-[#0E224A] hover:bg-[#16356E] border-[#203a70] text-[#FFFDF7] hover:border-[#D4AF37]'
                        }`}
                      >
                        {/* Micro-header: Puntos y Minutos */}
                        <div className={`w-full flex items-center justify-between font-mono px-0.5 leading-none text-slate-300 ${
                          isFoulConfirmation ? 'text-[8.5px] sm:text-[9.5px]' : 'text-[9.5px] sm:text-[10.5px]'
                        }`}>
                          <span className="font-bold text-[#F5C542]">{stats.points}p</span>
                          <span className="flex items-center gap-0.5 text-slate-300 font-bold" title={`Minutos en pista: ${stats.minutesPlayedFormatted}`}>
                            <Clock className={`${isFoulConfirmation ? 'w-2.5 h-2.5' : 'w-3 h-3'} text-sky-400 shrink-0`} />
                            <span>{stats.minutesPlayedFormatted}</span>
                          </span>
                        </div>

                        {/* Dorsal y Nombre */}
                        <div className={`flex flex-col items-center justify-center w-full ${
                          isFoulConfirmation ? 'my-0 sm:my-0.5' : 'my-0.5'
                        }`}>
                          <span className={`font-scoreboard font-black text-[#F5C542] leading-none drop-shadow-sm ${
                            isFoulConfirmation ? 'text-lg sm:text-xl' : 'text-2xl sm:text-3xl'
                          }`}>
                            #{player.number}
                          </span>
                          <span className={`font-black text-white uppercase tracking-tight truncate w-full drop-shadow ${
                            isFoulConfirmation
                              ? 'text-[9.5px] sm:text-[11px] font-bold mt-0'
                              : 'text-xs sm:text-sm mt-0.5'
                          }`}>
                            {player.name.split(' ')[0]}
                          </span>
                        </div>

                        {/* Barra de Fatiga Proporcionada entre Nombre y Faltas */}
                        <div
                          className="w-full px-0.5 my-0.5 flex flex-col items-center justify-center"
                          title={`Fatiga / Tanda en pista: ${consecutiveMinsFormatted} seguidos sin descanso (${fatiguePct}%)`}
                        >
                          <div className="w-full max-w-[66px] sm:max-w-[74px] h-2.5 sm:h-3 bg-slate-950 rounded-full overflow-hidden border border-slate-600/90 p-[1px] shadow-xs">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                isFatigued
                                  ? 'bg-gradient-to-r from-amber-500 via-orange-500 to-red-500 animate-pulse'
                                  : fatiguePct >= 65
                                  ? 'bg-gradient-to-r from-amber-400 to-amber-500'
                                  : fatiguePct >= 35
                                  ? 'bg-gradient-to-r from-emerald-400 to-amber-300'
                                  : 'bg-emerald-400'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(8, fatiguePct))}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-center gap-0.5 leading-none mt-0.5">
                            {isFatigued ? (
                              <span className="flex items-center gap-0.5 text-[8px] sm:text-[9px] font-mono font-black text-amber-300">
                                <Flame className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                                <span>{consecutiveMinsFormatted} seg</span>
                              </span>
                            ) : (
                              <span className="text-[8px] sm:text-[9px] font-mono text-slate-300 font-bold">
                                {consecutiveMinsFormatted} seg
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Marcador de Faltas */}
                        <div className="w-full flex flex-col items-center justify-center mt-0.5">
                          <PlayerFoulsIndicator
                            fouls={stats.foulsPersonal}
                            limit={foulLimit}
                            compact={true}
                            showDots={true}
                          />
                          {isFoulConfirmation && (
                            <span className={`text-[8px] font-mono font-bold mt-0.5 leading-none ${
                              isFouledOut ? 'text-red-400' : isFoulDanger ? 'text-amber-300' : 'text-slate-300'
                            }`}>
                              {stats.foulsPersonal}/{foulLimit}F
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Toggle Bench Players */}
              <div className="pt-1 border-t border-[#203a70]">
                <button
                  onClick={() => setShowBenchInModal(!showBenchInModal)}
                  className="w-full py-1 px-2.5 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 text-[11px] font-mono font-bold rounded flex items-center justify-between border border-[#203a70]"
                >
                  <div className="flex items-center gap-1.5">
                    <Users className="w-3 h-3 text-[#F5C542]" />
                    <span>Jugadores del banquillo ({benchPlayers.length})</span>
                  </div>
                  <span>{showBenchInModal ? '▲ Ocultar' : '▼ Mostrar'}</span>
                </button>

                {showBenchInModal && (
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-1 mt-1.5 max-h-36 overflow-y-auto p-0.5">
                    {benchPlayers.map(player => {
                      const benchStats = calculatePlayerStats(player, game.events);
                      const benchLimit = game.settings.foulOutLimit || 5;
                      const isBenchFouledOut = benchStats.foulsPersonal >= benchLimit;
                      return (
                        <button
                          key={player.id}
                          onClick={() => handleConfirmPlayerForAction(player)}
                          className={`bg-[#0E224A] hover:bg-[#16356E] rounded-lg border border-[#203a70] text-center active:scale-95 font-mono flex flex-col items-center gap-0.5 ${
                            isFoulConfirmation ? 'p-1' : 'p-1.5'
                          } ${isBenchFouledOut ? 'border-red-800 bg-red-950/30' : ''}`}
                        >
                          <div className={`font-bold text-[#F5C542] leading-none ${
                            isFoulConfirmation ? 'text-xs' : 'text-sm'
                          }`}>
                            #{player.number}
                          </div>
                          <div className={`truncate text-slate-200 w-full ${
                            isFoulConfirmation ? 'text-[8px]' : 'text-[9px]'
                          }`}>
                            {player.name.split(' ')[0]}
                          </div>
                          <PlayerFoulsIndicator
                            fouls={benchStats.foulsPersonal}
                            limit={benchLimit}
                            compact={true}
                            showDots={false}
                          />
                          {isFoulConfirmation && (
                            <span className="text-[7.5px] text-slate-300 leading-none">
                              {benchStats.foulsPersonal}/{benchLimit}F
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Cancel Button */}
              <button
                onClick={() => setPendingAction(null)}
                className="w-full py-1.5 bg-[#0E224A] hover:bg-rose-950 text-slate-300 hover:text-rose-200 font-mono font-bold text-[11px] uppercase rounded-lg transition border border-[#203a70]"
              >
                Cancelar Acción ✕
              </button>
            </div>
          </div>
        );
      })()}

      {/* 8b. MODAL / PROMPT: FALTA RECIBIDA CON CANASTA (2+1, 3+1 O SIN CANASTA) */}
      {pendingFdPlayer && (
        <div className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex flex-col justify-end sm:justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain animate-in fade-in select-none">
          <div className="bg-[#0B1C3D] border-2 border-emerald-500 rounded-2xl p-4 max-w-md w-full max-h-[92dvh] overflow-y-auto overscroll-contain mx-auto my-auto shadow-2xl space-y-3 animate-in slide-in-from-bottom">
            <div className="flex items-center justify-between pb-2 border-b border-[#203a70]">
              <div className="flex items-center gap-2">
                <div className="px-2.5 py-1 bg-emerald-500 text-slate-950 font-mono font-black text-xs uppercase rounded shadow">
                  FALTA RECIBIDA
                </div>
                <div>
                  <h3 className="font-extrabold text-sm text-white uppercase tracking-wide">
                    #{pendingFdPlayer.number} {pendingFdPlayer.name}
                  </h3>
                  <p className="text-[11px] text-emerald-300">
                    ¿Ha habido canasta anotada en la jugada?
                  </p>
                </div>
              </div>
              <button
                onClick={() => setPendingFdPlayer(null)}
                className="p-1 bg-[#0E224A] hover:bg-[#16356E] text-slate-300 hover:text-white rounded-full font-mono text-xs border border-[#203a70]"
                title="Cancelar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              {/* Canasta de 2 (2+1) */}
              <button
                type="button"
                onClick={() => handleResolveFdAction(pendingFdPlayer, '2_and_1')}
                className="w-full p-2.5 sm:p-3 bg-[#0E224A] hover:bg-[#16356E] active:bg-emerald-950/80 border-2 border-emerald-500/80 hover:border-emerald-400 rounded-xl text-left transition flex items-center justify-between group shadow-md active:scale-95"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 font-black text-base shrink-0">
                    +2
                  </div>
                  <div>
                    <div className="font-bold text-white text-xs sm:text-sm">Sí, Canasta de 2 Anotada (2+1)</div>
                    <div className="text-[11px] text-emerald-300/80 font-mono">Suma +2 pts y abre el sistema de 1 Tiro Libre adicional</div>
                  </div>
                </div>
                <span className="text-emerald-400 font-black text-sm shrink-0">2+1 →</span>
              </button>

              {/* Canasta de 3 (3+1) */}
              <button
                type="button"
                onClick={() => handleResolveFdAction(pendingFdPlayer, '3_and_1')}
                className="w-full p-2.5 sm:p-3 bg-[#0E224A] hover:bg-[#16356E] active:bg-amber-950/80 border-2 border-amber-500/80 hover:border-amber-400 rounded-xl text-left transition flex items-center justify-between group shadow-md active:scale-95"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 font-black text-base shrink-0">
                    +3
                  </div>
                  <div>
                    <div className="font-bold text-white text-xs sm:text-sm">Sí, Triple de 3 Anotado (3+1)</div>
                    <div className="text-[11px] text-amber-300/80 font-mono">Suma +3 pts y abre el sistema de 1 Tiro Libre adicional</div>
                  </div>
                </div>
                <span className="text-amber-400 font-black text-sm shrink-0">3+1 →</span>
              </button>

              {/* Falta en Tiro de 2 (Fallado -> 2 TL) */}
              <button
                type="button"
                onClick={() => handleResolveFdAction(pendingFdPlayer, 'shooting_2p')}
                className="w-full p-2.5 sm:p-3 bg-[#0E224A] hover:bg-[#16356E] active:bg-blue-950/80 border-2 border-sky-500/70 hover:border-sky-400 rounded-xl text-left transition flex items-center justify-between group shadow-md active:scale-95"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 font-black text-sm shrink-0">
                    2 TL
                  </div>
                  <div>
                    <div className="font-bold text-white text-xs sm:text-sm">No metió • Falta de Tiro de 2 (0 pts)</div>
                    <div className="text-[11px] text-sky-300/80 font-mono">Registra intento fallado y abre sistema de 2 Tiros Libres</div>
                  </div>
                </div>
                <span className="text-sky-400 font-black text-sm shrink-0">2 TL →</span>
              </button>

              {/* Falta en Triple (Fallado -> 3 TL) */}
              <button
                type="button"
                onClick={() => handleResolveFdAction(pendingFdPlayer, 'shooting_3p')}
                className="w-full p-2.5 sm:p-3 bg-[#0E224A] hover:bg-[#16356E] active:bg-blue-950/80 border-2 border-indigo-500/70 hover:border-indigo-400 rounded-xl text-left transition flex items-center justify-between group shadow-md active:scale-95"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 font-black text-sm shrink-0">
                    3 TL
                  </div>
                  <div>
                    <div className="font-bold text-white text-xs sm:text-sm">No metió • Falta en Triple (0 pts)</div>
                    <div className="text-[11px] text-indigo-300/80 font-mono">Registra intento fallado y abre sistema de 3 Tiros Libres</div>
                  </div>
                </div>
                <span className="text-indigo-400 font-black text-sm shrink-0">3 TL →</span>
              </button>

              {/* Falta en el Suelo / Sin Tiro (0 pts) */}
              <button
                type="button"
                onClick={() => handleResolveFdAction(pendingFdPlayer, 'ground_foul')}
                className="w-full p-2.5 sm:p-3 bg-[#0E224A] hover:bg-[#16356E] active:bg-slate-900 border-2 border-[#203a70] hover:border-slate-400 rounded-xl text-left transition flex items-center justify-between group shadow-md active:scale-95"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-slate-700/40 border border-slate-600 flex items-center justify-center text-slate-300 font-black text-xs shrink-0">
                    Suelo
                  </div>
                  <div>
                    <div className="font-bold text-white text-xs sm:text-sm">Falta en el Suelo / Sin Tiro (0 pts)</div>
                    <div className="text-[11px] text-slate-400 font-mono">Falta normal • Abre sistema con tiros si hay bonus o saque</div>
                  </div>
                </div>
                <span className="text-slate-400 font-bold text-xs shrink-0">Bonus/Saque →</span>
              </button>
            </div>

            <div className="pt-2 flex items-center justify-between border-t border-[#203a70]/60">
              <button
                type="button"
                onClick={() => {
                  playSound('click', game.settings.soundEnabled);
                  onOpenSubstitutionModal('free_throws');
                }}
                className="px-2.5 py-1 bg-[#132a58] hover:bg-[#1c3f84] text-amber-300 hover:text-white border border-amber-500/60 rounded-lg text-xs font-mono font-bold flex items-center gap-1.5 transition active:scale-95 shadow-sm"
              >
                <Users className="w-3.5 h-3.5 text-amber-400" />
                <span>Realizar Cambios</span>
              </button>

              <button
                type="button"
                onClick={() => setPendingFdPlayer(null)}
                className="text-xs text-slate-400 hover:text-white font-mono underline"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 9. OPPONENT PLAYER SCOUTING MODAL */}
      {scoutingOppAction && (
        <div className="fixed inset-0 z-50 bg-[#071228]/85 flex items-center justify-center p-3 backdrop-blur-sm overflow-y-auto overscroll-contain animate-in fade-in select-none">
          <div className="bg-[#0B1C3D] border-2 border-[#203a70] rounded-2xl p-4 max-w-sm w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-[#203a70] pb-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-full bg-[#0E224A] border border-[#D4AF37]/50 flex items-center justify-center text-[#F5C542] font-bold font-mono text-xs">
                  #
                </div>
                <div>
                  <h3 className="text-xs sm:text-sm font-bold text-white">
                    Scouting Rival: {scoutingOppAction === 'OPP_1P' ? '+1 TL' : scoutingOppAction === 'OPP_2P' ? '+2 Canasta' : scoutingOppAction === 'OPP_3P' ? '+3 Triple' : 'Falta'}
                  </h3>
                  <p className="text-[10px] text-slate-300">Asigna dorsal rival para análisis</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setScoutingOppAction(null)}
                className="text-slate-400 hover:text-white text-sm"
              >
                ✕
              </button>
            </div>

            {/* Quick Numbers Chips */}
            <div>
              <label className="text-[9px] uppercase font-bold text-slate-300 block mb-1 font-mono">
                Dorsales habituales:
              </label>
              <div className="grid grid-cols-6 gap-1">
                {[0, 3, 4, 7, 9, 10, 11, 13, 15, 23, 30, 77].map(num => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => handleConfirmOpponentScout(num)}
                    className="py-1.5 bg-[#0E224A] hover:bg-[#16356E] hover:border-[#D4AF37] border border-[#203a70] rounded-lg text-xs font-mono font-black text-slate-200 transition active:scale-95"
                  >
                    #{num}
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Number Input */}
            <div className="flex gap-1.5">
              <input
                type="number"
                min="0"
                max="99"
                placeholder="Otro dorsal..."
                value={opponentNumberInput}
                onChange={e => setOpponentNumberInput(e.target.value)}
                className="grow bg-[#08152e] border border-[#203a70] rounded-lg px-2.5 py-1.5 text-xs text-white font-mono focus:border-[#D4AF37] outline-none"
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const val = parseInt(opponentNumberInput, 10);
                    handleConfirmOpponentScout(isNaN(val) ? undefined : val);
                  }
                }}
              />
              <button
                type="button"
                onClick={() => {
                  const val = parseInt(opponentNumberInput, 10);
                  handleConfirmOpponentScout(isNaN(val) ? undefined : val);
                }}
                className="px-3 py-1.5 bg-[#D4AF37] hover:bg-[#F5C542] text-[#0B1C3D] rounded-lg text-xs font-black font-mono transition"
              >
                Guardar
              </button>
            </div>

            {/* General without dorsal */}
            <div className="pt-1.5 border-t border-[#203a70]">
              <button
                type="button"
                onClick={() => handleConfirmOpponentScout(undefined)}
                className="w-full py-1.5 bg-[#0E224A] hover:bg-[#16356E] text-slate-300 hover:text-white rounded-lg text-xs font-medium text-center transition border border-[#203a70]"
              >
                Continuar sin dorsal (Equipo general)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 9. MODAL CERRAR PARTIDO Y GUARDAR EN BIBLIOTECA */}
      {showCloseConfirmModal && (
        <div className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-3 overflow-y-auto overscroll-contain animate-in fade-in select-none">
          <div className="bg-[#0B1C3D] border-2 border-red-500/80 rounded-2xl max-w-md w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-xl bg-red-950 border border-red-500/80 flex items-center justify-center shrink-0">
                <Flag className="w-6 h-6 text-red-400" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base sm:text-lg font-black text-white uppercase tracking-tight">
                  ¿Finalizar y Guardar Partido?
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Puedes dar por cerrado el encuentro en cualquier momento, aunque quede tiempo de reloj.
                </p>
              </div>
            </div>

            <div className="bg-[#08152e] border border-[#203a70] rounded-xl p-3 text-center space-y-1">
              <span className="text-[10px] font-mono uppercase text-slate-300 font-bold">Resultado Final a Guardar</span>
              <div className="text-xl font-black font-mono text-white flex items-center justify-center gap-3">
                <span className="text-[#F5C542] truncate max-w-[120px]">{game.homeTeamName}</span>
                <span className="text-2xl text-white bg-[#0E224A] px-3 py-0.5 rounded-lg border border-[#203a70]">
                  {game.homeScore} - {game.awayScore}
                </span>
                <span className="text-red-400 truncate max-w-[120px]">{game.awayTeamName}</span>
              </div>
              <p className="text-[11px] text-slate-300 pt-1">
                Se guardará directamente en los <strong className="text-emerald-300">Partidos de {game.homeTeamName}</strong> con todas las estadísticas, carta de tiro y acta.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCloseConfirmModal(false)}
                className="py-3 px-3 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 border border-[#203a70] font-bold rounded-xl text-xs uppercase tracking-wider transition active:scale-95"
              >
                Seguir Jugando
              </button>

              <button
                type="button"
                onClick={() => {
                  playSound('buzzer', game.settings.soundEnabled);
                  triggerHaptic('heavy', game.settings.vibrationEnabled);

                  const nowIso = new Date().toISOString();
                  // Resolve teamId & category so match lands directly inside its corresponding team
                  const finishedGame = resolveGameTeamAssignment({
                    ...game,
                    status: 'finished',
                    isClockRunning: false,
                    isShotClockRunning: false,
                    currentSecondsRemaining: 0,
                    shotClockSeconds: 0,
                    updatedAt: nowIso,
                  });

                  // Save directly to library, team matches, and cloud
                  saveGameToLibrary(finishedGame);
                  onUpdateGame(() => finishedGame);

                  // Guarantee cloud and autonomous server sync immediately
                  try {
                    fetch('/api/sync/match', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ match: finishedGame }),
                    }).catch(() => {});
                  } catch {}

                  if (typeof window !== 'undefined') {
                    import('../lib/syncEngine').then(({ syncEngine }) => {
                      syncEngine.saveAndSyncMatch(finishedGame, { immediate: true });
                    }).catch(() => {});

                    import('../lib/firebase').then(({ syncMatchToCloud }) => {
                      syncMatchToCloud(finishedGame).catch(() => {});
                    }).catch(() => {});
                  }

                  // Automatically synchronize with Coach Pinety in background without intrusive popups
                  sendMatchToCoachPinety(finishedGame, { isAutomatic: true, force: true }).catch(() => {});

                  setShowCloseConfirmModal(false);
                  setIsEditingFinishedGame(false);
                  setMatchClosedSuccess(true);
                  setTimeout(() => {
                    setMatchClosedSuccess(false);
                  }, 5000);
                }}
                className="py-3 px-3 bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black rounded-xl text-xs uppercase tracking-wider transition active:scale-95 flex items-center justify-center gap-1.5 shadow-lg shadow-red-950"
              >
                <Save className="w-4 h-4" />
                <span>Cerrar y Guardar</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MATCH CLOSED SUCCESS TOAST */}
      {matchClosedSuccess && (
        <div className="fixed top-12 left-1/2 -translate-x-1/2 z-50 bg-emerald-800 text-white font-mono font-bold text-xs sm:text-sm px-4 sm:px-6 py-3 rounded-2xl shadow-2xl border-2 border-emerald-400 flex flex-wrap items-center justify-between gap-3 animate-in fade-in max-w-[95vw]">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0" />
            <div className="flex flex-col text-left">
              <span className="font-black text-white">¡Partido cerrado y guardado en {game.homeTeamName}!</span>
              <span className="text-[11px] text-emerald-100 font-sans">Ya está disponible en Partidos del equipo. Pulsa "EDITAR" para retocar.</span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {onGoToTeams && (
              <button
                type="button"
                onClick={() => {
                  setMatchClosedSuccess(false);
                  onGoToTeams();
                }}
                className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black rounded-xl text-xs flex items-center gap-1.5 shadow active:scale-95 transition"
              >
                <span>VER EN EQUIPO</span>
              </button>
            )}
            {onOpenNewGameModal && (
              <button
                type="button"
                onClick={() => {
                  setMatchClosedSuccess(false);
                  onOpenNewGameModal();
                }}
                className="px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-950 font-black rounded-xl text-xs flex items-center gap-1.5 shadow active:scale-95 transition"
              >
                <PlusCircle className="w-4 h-4 text-emerald-700" />
                <span>NUEVO PARTIDO</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* MODAL EDITAR QUINTETO INICIAL (PRE-PARTIDO) */}
      {showStartingFiveModal && (
        <StartingFiveModal
          players={game.players}
          soundEnabled={game.settings.soundEnabled}
          vibrationEnabled={game.settings.vibrationEnabled}
          onSaveStartingFive={newStarterIds => {
            onUpdateGame(prev => ({
              ...prev,
              players: prev.players.map(p => {
                const isStarter = newStarterIds.includes(p.id);
                return {
                  ...p,
                  starter: isStarter,
                  onCourt: isStarter,
                };
              }),
            }));
            setShowStartingFiveModal(false);
          }}
          onClose={() => setShowStartingFiveModal(false)}
          title={`Quinteto Inicial · ${game.homeTeamName}`}
        />
      )}

      {/* MODAL AJUSTE RÁPIDO DE TIEMPO Y RÉGIMEN FIBA / CORRIDO */}
      {showQuickTimeAdjustModal && (
        <QuickTimeAdjustModal
          game={game}
          onClose={() => setShowQuickTimeAdjustModal(false)}
          onUpdateGame={onUpdateGame}
        />
      )}

      {/* MODAL CUENTA ATRÁS TIEMPO MUERTO (60 SEGUNDOS REGLAMENTARIOS) */}
      {timeoutModalTeam && (
        <TimeoutCountdownModal
          game={game}
          callingTeam={timeoutModalTeam}
          onClose={(resumeClock) => {
            if (resumeClock) {
              onUpdateGame(prev => ({
                ...prev,
                isClockRunning: true,
                shotClockSeconds: 24,
                isShotClockRunning: true,
                status: prev.status === 'setup' ? 'live' : prev.status,
              }));
            }
            setTimeoutModalTeam(null);
          }}
          onUpdateGame={onUpdateGame}
          onOpenSubstitutions={() => onOpenSubstitutionModal('timeout')}
        />
      )}

      {/* MODAL VENTAJAS SUSCRIPCIÓN PRO CLUB (STREAMING, ACTAS, SYNC) */}
      {showProBenefitsModal && (
        <ProSubscriptionBenefitsModal
          game={game}
          onClose={() => setShowProBenefitsModal(false)}
          onOpenOfficialSheet={onOpenOfficialSheet}
          onOpenShotChart={onOpenShotChart}
        />
      )}

      {/* MODAL ASISTENTE IA DE ROTACIONES POR FATIGA Y MINUTOS */}
      {showAISubHelperModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto overscroll-contain animate-in fade-in duration-200">
          <div className="w-full max-w-xl max-h-[92dvh] overflow-y-auto overscroll-contain my-auto rounded-3xl shadow-2xl">
            <SubstitutionAIHelper
              game={game}
              onApplySuggestion={(playerOutId, playerInId) => {
                handlePerformDirectSub(playerOutId, playerInId);
                setShowAISubHelperModal(false);
              }}
              onApplyMultipleSuggestions={(subs) => {
                subs.forEach(s => handlePerformDirectSub(s.playerOutId, s.playerInId));
                setShowAISubHelperModal(false);
              }}
              onClose={() => setShowAISubHelperModal(false)}
            />
          </div>
        </div>
      )}

      {/* MODAL REPARTO EQUITATIVO DE MINUTOS Y BALANCE DE PLANTILLA */}
      {showMinutesBalanceModal && (
        <TeamMinutesBalanceModal
          game={game}
          onClose={() => setShowMinutesBalanceModal(false)}
          onPerformSubstitution={handlePerformDirectSub}
          onOpenSubstitutionModal={() => {
            setShowMinutesBalanceModal(false);
            onOpenSubstitutionModal();
          }}
        />
      )}

      {/* MODAL EDICIÓN PLANTILLA EQUIPO RIVAL (DORSALES Y NOMBRES) */}
      {showRivalRosterModal && (
        <RivalRosterModal
          isOpen={showRivalRosterModal}
          onClose={() => setShowRivalRosterModal(false)}
          game={game}
          onSaveRoster={handleSaveRivalRoster}
        />
      )}

      {/* MODAL CÓDIGO QR PARA SEGUIDORES Y AFICIÓN EN DIRECTO */}
      {showSpectatorQRModal && (
        <LiveSpectatorQRModal
          isOpen={showSpectatorQRModal}
          onClose={() => setShowSpectatorQRModal(false)}
          game={game}
        />
      )}

      {/* MODAL DESPLEGABLE COMPLETO DE HISTORIAL DE JUGADAS (VER Y ELIMINAR ACCIONES) */}
      <CourtPlayHistoryModal
        game={game}
        isOpen={showHistoryDrawer}
        onClose={() => setShowHistoryDrawer(false)}
        onDeleteEvent={onDeleteEvent}
        onEditEvent={onEditEvent}
        onUndoLastAction={onUndoLastAction}
        recentEvent={recentEvent}
        isActionsLocked={isActionsLocked}
      />
    </div>
  );
};
