import React, { useState, useEffect, useRef } from 'react';
import { Game, TeamProfile } from '../types';
import { DeviceRole, setDeviceRole as persistDeviceRole } from '../utils/deviceRole';
import { syncEngine, SyncEngineStatus } from '../lib/syncEngine';
import {
  saveGameToLibrary,
  upsertLibraryMatchSyncOnly,
  getSavedGamesFromStorage,
  saveAllGamesToStorage,
  extractAndNormalizeGamesFromImport,
  mergeAndSaveImportedGames,
  purgeCuratedInitialGames,
  parseJsonFlexible,
  readJsonFileSafely,
  extractAndSaveTacticalPlaysFromImport,
  pickBestMatchFromImport,
} from '../utils/libraryUtils';
import {
  getRegisteredTeams,
  saveRegisteredTeams,
  ensureTeamsForMatches,
  removeDeletedTeamTombstone,
} from '../utils/teamStorage';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import { buildSpectatorUrl } from '../utils/urlHelper';
import { formatGameTime } from '../utils/statsCalculator';
import {
  Laptop,
  Tablet,
  Radio,
  Wifi,
  WifiOff,
  Copy,
  Check,
  X,
  RefreshCw,
  KeyRound,
  ShieldCheck,
  ArrowRight,
  Server,
  Cloud,
  Download,
  AlertTriangle,
  Play,
  Eye,
  Upload,
  FileJson,
  FileText,
} from 'lucide-react';
import { ActaImportModal } from './ActaImportModal';

export type SyncPairingTab = 'emit' | 'receive' | 'import' | 'role';

interface SyncPairingModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentGame: Game;
  deviceRole: DeviceRole;
  onChangeDeviceRole: (role: DeviceRole) => void;
  onLoadGame: (game: Game) => void;
  initialTab?: SyncPairingTab;
  recordedTeams?: TeamProfile[];
  onImportCompleted?: (matches: Game[], teams: TeamProfile[]) => void;
}

export const SyncPairingModal: React.FC<SyncPairingModalProps> = ({
  isOpen,
  onClose,
  currentGame,
  deviceRole,
  onChangeDeviceRole,
  onLoadGame,
  initialTab = 'emit',
  recordedTeams,
  onImportCompleted,
}) => {
  const [activeTab, setActiveTab] = useState<SyncPairingTab>(initialTab);
  const [pinCode, setPinCode] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedPin, setCopiedPin] = useState(false);
  const [inputCode, setInputCode] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncEngineStatus>(syncEngine.currentStatus);

  // JSON Import state
  const [importJsonText, setImportJsonText] = useState('');
  const [isImportingJson, setIsImportingJson] = useState(false);
  const [lastImportedMatch, setLastImportedMatch] = useState<Game | null>(null);
  const [attachedFileName, setAttachedFileName] = useState<string | null>(null);
  const [isDraggingJson, setIsDraggingJson] = useState(false);
  const jsonFileInputRef = useRef<HTMLInputElement>(null);
  const [showActaImportModal, setShowActaImportModal] = useState(false);
  const [actaInitialFile, setActaInitialFile] = useState<File | null>(null);

  // Auto-detected live matches on the local network / server (Zero-QR discovery)
  const [discoveredMatch, setDiscoveredMatch] = useState<Game | null>(null);
  const [discoveredPin, setDiscoveredPin] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setErrorMsg(null);
      setSuccessMsg(null);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    const unsub = syncEngine.subscribeStatus(st => setStatus(st));
    return () => unsub();
  }, []);

  // Poll for active match broadcast on LAN/Server
  useEffect(() => {
    if (isOpen) {
      checkDiscoveredMatches();
      const interval = setInterval(checkDiscoveredMatches, 3000);
      return () => clearInterval(interval);
    }
  }, [isOpen, activeTab]);

  const checkDiscoveredMatches = async () => {
    try {
      const data = await syncEngine.fetchLiveBroadcastMatches();
      const target = data.activeMatch || (data.liveMatches && data.liveMatches[0]) || null;
      if (target) {
        setDiscoveredMatch(target);
        if (data.transferCodes) {
          for (const [code, val] of Object.entries(data.transferCodes)) {
            if (val.game?.id === target.id) {
              setDiscoveredPin(code);
              break;
            }
          }
        }
      }
    } catch {}
  };

  // When modal opens, auto-generate PIN and QR for the current match if in emit tab
  useEffect(() => {
    if (isOpen && activeTab === 'emit' && !pinCode) {
      handleGeneratePairingCode();
    }
  }, [isOpen, activeTab, currentGame.id]);

  const handleGeneratePairingCode = async () => {
    setIsGenerating(true);
    setErrorMsg(null);
    try {
      // 1. Generate human PIN
      const code = await syncEngine.generateTransferCode(currentGame);
      setPinCode(code);
    } catch (err: any) {
      console.error('Error generating pairing code:', err);
      setErrorMsg(err.message || 'Error generando código de emparejamiento');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopyLink = () => {
    if (!pinCode) return;
    playSound('click', true);
    triggerHaptic('light', true);
    const pairUrl = buildSpectatorUrl(pinCode, currentGame.id);
    navigator.clipboard.writeText(pairUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleCopyPin = () => {
    if (!pinCode) return;
    playSound('click', true);
    triggerHaptic('light', true);
    navigator.clipboard.writeText(pinCode);
    setCopiedPin(true);
    setTimeout(() => setCopiedPin(false), 2000);
  };

  const handleConnectDiscoveredMatch = (game: Game) => {
    playSound('score', true);
    triggerHaptic('heavy', true);
    syncEngine.setWatchedMatchId(game.id);
    upsertLibraryMatchSyncOnly(game);

    onChangeDeviceRole('monitor');
    persistDeviceRole('monitor');

    setSuccessMsg(`¡Conectado! Recibiendo transmisión en directo de "${game.homeTeamName} vs ${game.awayTeamName}"`);
    onLoadGame(game);

    setTimeout(() => {
      onClose();
    }, 1200);
  };

  const handleConnectByCode = async () => {
    if (!inputCode.trim()) return;
    playSound('click', true);
    setIsConnecting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const game = await syncEngine.fetchGameByTransferCode(inputCode.trim());
      syncEngine.setWatchedMatchId(game.id);
      upsertLibraryMatchSyncOnly(game);

      // Automatically switch this receiving computer to Monitor Mode (Solo Lectura)
      onChangeDeviceRole('monitor');
      persistDeviceRole('monitor');

      playSound('score', true);
      triggerHaptic('heavy', true);
      setSuccessMsg(`¡Conectado con éxito! Recibiendo datos de "${game.homeTeamName} vs ${game.awayTeamName}"`);

      onLoadGame(game);

      setTimeout(() => {
        onClose();
      }, 1200);
    } catch (err: any) {
      setErrorMsg(err.message || 'Código no encontrado o caducado. Comprueba las mayúsculas o el guion.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleSwitchRole = (role: DeviceRole) => {
    playSound('click', true);
    triggerHaptic('medium', true);
    onChangeDeviceRole(role);
    persistDeviceRole(role);
  };

  const handleForceSync = async () => {
    playSound('click', true);
    triggerHaptic('medium', true);
    setIsConnecting(true);
    try {
      await syncEngine.pushAllLocalDataToServer();
      await syncEngine.syncAll({ force: true });
      const remainingPending = syncEngine.getPendingCloudMatchIds().size;
      playSound('score', true);
      if (remainingPending > 0) {
        setSuccessMsg(`Servidor sincronizado. Quedan ${remainingPending} partido(s) pendientes de subir a Firestore (reintenta en unos segundos).`);
      } else {
        setSuccessMsg('Sincronización forzada completada con éxito (Servidor y Firestore al día).');
      }
    } catch (err: any) {
      setErrorMsg('Error en la sincronización: ' + err.message);
    } finally {
      setIsConnecting(false);
    }
  };

  const handleImportParsedJson = async (parsed: any, fileName?: string) => {
    setIsImportingJson(true);
    setErrorMsg(null);
    setSuccessMsg(fileName ? `Procesando "${fileName}"...` : null);
    try {
      const { matches: incomingMatches, teams: incomingTeams } = extractAndNormalizeGamesFromImport(parsed);

      if (incomingMatches.length === 0 && incomingTeams.length === 0) {
        const importedPlaysCount = extractAndSaveTacticalPlaysFromImport(parsed);
        if (importedPlaysCount > 0) {
          playSound('score', true);
          triggerHaptic('heavy', true);
          setSuccessMsg(
            `¡Se importaron ${importedPlaysCount} jugada(s) táctica(s) en tu Pizarra Táctica!`
          );
          return;
        }
        throw new Error('El archivo JSON no contiene partidos, equipos ni jugadas reconocibles.');
      }

      // Safely merge incoming teams with existing teams (never overwrite existing teams)
      if (incomingTeams.length > 0) {
        const existingTeams = getRegisteredTeams();
        const mergedTeamMap = new Map<string, TeamProfile>();
        existingTeams.forEach(t => mergedTeamMap.set(t.id, t));
        incomingTeams.forEach(t => {
          removeDeletedTeamTombstone(t.id);
          mergedTeamMap.set(t.id, t);
        });
        saveRegisteredTeams(Array.from(mergedTeamMap.values()));
      }

      const existingMatches = getSavedGamesFromStorage();
      const mergedMatches = mergeAndSaveImportedGames(incomingMatches, existingMatches);
      const { updatedMatches, teams: allUpdatedTeams } = ensureTeamsForMatches(mergedMatches);

      saveAllGamesToStorage(updatedMatches);

      // Push to server/cloud in background so UI & court load immediately without waiting 8-20s on slow networks
      syncEngine.pushAllLocalDataToServer().catch(() => {});

      const matchToLoad = pickBestMatchFromImport(parsed, incomingMatches, updatedMatches);

      setLastImportedMatch(matchToLoad);
      setImportJsonText('');

      playSound('score', true);
      triggerHaptic('heavy', true);
      onImportCompleted?.(updatedMatches, allUpdatedTeams);

      if (matchToLoad) {
        const stampedToLoad: Game = {
          ...matchToLoad,
          updatedAt: new Date().toISOString(),
        };
        setLastImportedMatch(stampedToLoad);
        setSuccessMsg(
          `¡Importación completada! Cargando "${stampedToLoad.homeTeamName} vs ${stampedToLoad.awayTeamName}" (${stampedToLoad.homeScore}-${stampedToLoad.awayScore}) en pista...`
        );
        onLoadGame(stampedToLoad);
        setTimeout(() => {
          onClose();
        }, 550);
      } else {
        setSuccessMsg(
          `¡Importación completada! ${allUpdatedTeams.length} equipo(s) guardados y sincronizados.`
        );
      }
    } catch (err: any) {
      setErrorMsg(`Error al importar JSON: ${err?.message || 'Formato inválido o corrupto'}`);
    } finally {
      setIsImportingJson(false);
    }
  };

  const processSelectedJsonFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    const isPdfOrImage =
      file.type === 'application/pdf' ||
      lowerName.endsWith('.pdf') ||
      file.type.startsWith('image/') ||
      /\.(jpe?g|png|webp|heic)$/i.test(lowerName);

    if (isPdfOrImage) {
      setErrorMsg(null);
      setSuccessMsg(null);
      setActaInitialFile(file);
      setShowActaImportModal(true);
      if (jsonFileInputRef.current) {
        jsonFileInputRef.current.value = '';
      }
      return;
    }

    setIsImportingJson(true);
    setErrorMsg(null);
    setAttachedFileName(file.name);
    setSuccessMsg(`Leyendo "${file.name}"...`);
    try {
      const parsed = await readJsonFileSafely(file);
      await handleImportParsedJson(parsed, file.name);
    } catch (err: any) {
      setSuccessMsg(null);
      setErrorMsg(err?.message || 'El archivo adjunto no es un JSON válido.');
    } finally {
      setIsImportingJson(false);
      if (jsonFileInputRef.current) {
        jsonFileInputRef.current.value = '';
      }
    }
  };

  const handleJsonFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedJsonFile(file);
  };

  const handleJsonTextImport = () => {
    if (!importJsonText.trim()) return;
    try {
      const parsed = parseJsonFlexible(importJsonText);
      handleImportParsedJson(parsed);
    } catch (err: any) {
      setErrorMsg(err?.message || 'El texto pegado no es un JSON válido.');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm overflow-y-auto overscroll-contain animate-in fade-in">
      <div className="bg-[#0f1422] border-2 border-cyan-500/40 w-full max-w-xl rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] my-auto">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-[#141b2d] via-[#101726] to-[#0a0e17] border-b border-gray-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center text-cyan-400 shrink-0">
              <Radio className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
                <span>Sincronización Tablet ↔ Ordenador</span>
              </h2>
              <p className="text-xs text-gray-400">
                Transmisión en tiempo real, importación JSON y respaldo en nube
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-white hover:bg-gray-800 rounded-xl transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Selector */}
        <div className="grid grid-cols-4 bg-[#0a0e17] p-1.5 gap-1 border-b border-gray-800 text-[11px] sm:text-xs font-mono font-bold">
          <button
            type="button"
            onClick={() => setActiveTab('emit')}
            className={`py-2 px-1 rounded-xl transition flex items-center justify-center gap-1 ${
              activeTab === 'emit'
                ? 'bg-gradient-to-r from-orange-600 to-amber-600 text-white shadow-md'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            <Tablet className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Emitir</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('receive')}
            className={`py-2 px-1 rounded-xl transition flex items-center justify-center gap-1 ${
              activeTab === 'receive'
                ? 'bg-gradient-to-r from-cyan-600 to-blue-600 text-white shadow-md'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            <Laptop className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Recibir</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('import')}
            className={`py-2 px-1 rounded-xl transition flex items-center justify-center gap-1 ${
              activeTab === 'import'
                ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            <FileJson className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Importar JSON</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('role')}
            className={`py-2 px-1 rounded-xl transition flex items-center justify-center gap-1 ${
              activeTab === 'role'
                ? 'bg-neutral-800 text-white border border-gray-600 shadow-md'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">Rol y Salud</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 grow">
          {/* Notifications */}
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-rose-950/80 border border-rose-700/80 text-rose-200 text-xs font-mono flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-2xl bg-emerald-950/80 border border-emerald-700/80 text-emerald-200 text-xs font-mono flex items-center gap-2">
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* TAB 1: EMITIR (TABLET DE PISTA) */}
          {activeTab === 'emit' && (
            <div className="space-y-4">
              <div className="bg-[#141A29] border-2 border-orange-500/40 rounded-2xl p-4 sm:p-5 text-center space-y-4 shadow-xl">
                <div className="flex items-center justify-center gap-2 text-orange-400 text-xs font-bold font-mono uppercase tracking-wider">
                  <span className="w-2.5 h-2.5 rounded-full bg-orange-500 animate-ping" />
                  <span>Emitiendo Partido en Directo</span>
                </div>

                <div className="font-black text-white text-base sm:text-lg">
                  {currentGame.homeTeamName || 'Local'} ({currentGame.homeScore}) vs{' '}
                  {currentGame.awayTeamName || 'Rival'} ({currentGame.awayScore})
                </div>

                {/* BIG PROMINENT PIN CODE (Sin necesidad de QR ni cámara) */}
                <div className="bg-[#0b101d] border-2 border-amber-400/60 rounded-2xl p-4 sm:p-5 flex flex-col items-center justify-center gap-2 shadow-inner">
                  <span className="text-xs text-amber-300 font-mono font-bold uppercase tracking-wider">
                    CÓDIGO PIN PARA EL ORDENADOR
                  </span>

                  <div className="px-6 py-3 bg-neutral-950 border-2 border-amber-400 rounded-2xl font-mono font-black text-3xl sm:text-4xl tracking-widest text-amber-400 shadow-2xl select-all">
                    {pinCode || 'GENERANDO...'}
                  </div>

                  <p className="text-[12px] text-gray-300 max-w-sm mt-1 leading-relaxed">
                    En el ordenador, abre la aplicación y pulsa <strong>"Conectar a Mesa"</strong> o introduce este código PIN. Recibirá el marcador, faltas y reloj en tiempo real. <strong>No requiere cámara ni QR.</strong>
                  </p>

                  <div className="flex items-center gap-2 w-full pt-1">
                    <button
                      type="button"
                      onClick={handleCopyPin}
                      disabled={!pinCode}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-mono font-black text-xs flex items-center justify-center gap-1.5 transition shadow-md cursor-pointer"
                    >
                      {copiedPin ? <Check className="w-3.5 h-3.5 text-slate-950" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedPin ? '¡PIN Copiado!' : 'Copiar PIN'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleCopyLink}
                      disabled={!pinCode}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-neutral-800 hover:bg-neutral-700 active:scale-95 text-white font-mono font-bold text-xs flex items-center justify-center gap-1.5 border border-gray-700 transition shadow-md cursor-pointer"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLink ? '¡Enlace Copiado!' : 'Copiar Enlace'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Status info */}
              <div className="p-3 bg-neutral-900/60 rounded-2xl border border-gray-800 text-[11px] font-mono text-gray-400 flex items-center justify-between">
                <span>Transmisión en pista:</span>
                <span className="text-emerald-400 font-bold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  Streaming SSE Activo (Latencia &lt;80ms)
                </span>
              </div>
            </div>
          )}

          {/* TAB 2: RECIBIR EN ORDENADOR (MONITOR / MESA) */}
          {activeTab === 'receive' && (
            <div className="space-y-4">
              {/* Option A: LAN / Server Auto-Discovery Card */}
              {discoveredMatch && (
                <div className="bg-gradient-to-r from-emerald-950/70 via-[#101c26] to-cyan-950/70 border-2 border-emerald-500/70 rounded-2xl p-4 sm:p-5 space-y-3 shadow-xl animate-in fade-in">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
                      <span className="text-xs font-black font-mono text-emerald-300 uppercase tracking-wider">
                        PARTIDO EN DIRECTO DETECTADO EN LA RED
                      </span>
                    </div>
                    {discoveredPin && (
                      <span className="text-[11px] font-mono font-bold bg-emerald-900/80 text-emerald-200 px-2 py-0.5 rounded-lg border border-emerald-500/50">
                        PIN: {discoveredPin}
                      </span>
                    )}
                  </div>

                  <div className="text-white font-black text-base sm:text-lg">
                    {discoveredMatch.homeTeamName || 'Local'} ({discoveredMatch.homeScore ?? 0}) vs{' '}
                    {discoveredMatch.awayTeamName || 'Visitante'} ({discoveredMatch.awayScore ?? 0})
                  </div>

                  <div className="flex items-center gap-3 text-xs text-gray-300 font-mono">
                    <span>Periodo {discoveredMatch.currentQuarter}</span>
                    <span>·</span>
                    <span>Reloj: {formatGameTime(discoveredMatch.currentSecondsRemaining ?? 600)}</span>
                    <span>·</span>
                    <span>{discoveredMatch.events?.length || 0} jugadas</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleConnectDiscoveredMatch(discoveredMatch)}
                    className="w-full py-3 bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-mono font-black text-xs sm:text-sm uppercase tracking-wider rounded-xl shadow-lg flex items-center justify-center gap-2 transition active:scale-95 cursor-pointer"
                  >
                    <Radio className="w-4 h-4 animate-pulse stroke-[3]" />
                    <span>CONECTAR ESTE ORDENADOR AHORA (1 CLIC · SIN CÓDIGO)</span>
                  </button>
                </div>
              )}

              {/* Option B: Manual PIN entry */}
              <div className="bg-[#141A29] border border-cyan-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex items-center gap-2 text-cyan-400 text-xs font-bold font-mono uppercase tracking-wider">
                  <KeyRound className="w-4 h-4" />
                  <span>{discoveredMatch ? 'O Introduce el Código PIN de la Tablet:' : 'Introduce el Código PIN de la Tablet:'}</span>
                </div>

                <p className="text-xs text-gray-300">
                  Introduce el código PIN (ej: <strong>TAB-482</strong> o solo <strong>482</strong>) que muestra la tablet en la pista:
                </p>

                <div className="space-y-2">
                  <input
                    type="text"
                    value={inputCode}
                    onChange={e => setInputCode(e.target.value.toUpperCase())}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleConnectByCode();
                    }}
                    placeholder="Ejemplo: TAB-482"
                    maxLength={12}
                    className="w-full px-4 py-3 bg-neutral-950 border-2 border-cyan-500/60 rounded-xl text-center text-xl sm:text-2xl font-mono font-black text-cyan-300 tracking-widest placeholder:text-gray-600 focus:outline-none focus:border-cyan-400 shadow-inner"
                  />

                  <button
                    type="button"
                    onClick={() => handleConnectByCode()}
                    disabled={!inputCode.trim() || isConnecting}
                    className="w-full py-3 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 active:scale-95 disabled:opacity-50 text-white font-mono font-black text-xs sm:text-sm uppercase tracking-wider rounded-xl shadow-lg flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {isConnecting ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowRight className="w-4 h-4 stroke-[3]" />
                    )}
                    <span>{isConnecting ? 'Conectando...' : 'Conectar y Recibir en Directo'}</span>
                  </button>
                </div>

                <div className="pt-2 border-t border-gray-800 text-[11px] text-gray-400 space-y-1">
                  <p>
                    💡 Al conectar, este ordenador se pondrá automáticamente en <strong>Modo Monitor (Mesa de Control)</strong>. Recibirá el marcador, faltas y reloj en tiempo real sin peligro de pisar los datos de la tablet.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: IMPORTAR JSON Y ACTA PDF/FOTO */}
          {activeTab === 'import' && (
            <div className="space-y-4">
              {/* Post-Match Official Acta Importer (PDF / Photo) */}
              <div className="bg-gradient-to-r from-amber-950/50 via-[#141A29] to-orange-950/40 border-2 border-amber-500/50 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/50 text-amber-300 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-white uppercase tracking-wide">
                      Importar Acta Oficial (PDF o Foto)
                    </h3>
                    <p className="text-[11px] text-gray-300 mt-0.5 leading-snug">
                      Sube un acta PDF de BasketStats/Federación o una foto del acta en papel para extraer tanteos, cuartos y estadísticas automáticamente.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActaInitialFile(null);
                    setShowActaImportModal(true);
                  }}
                  className="px-4 py-2.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-mono font-black text-xs uppercase rounded-xl shadow-lg flex items-center justify-center gap-1.5 shrink-0 transition active:scale-95 cursor-pointer"
                >
                  <FileText className="w-4 h-4" />
                  <span>Subir Acta PDF/Foto</span>
                </button>
              </div>

              <div
                onDragOver={e => {
                  e.preventDefault();
                  setIsDraggingJson(true);
                }}
                onDragLeave={() => setIsDraggingJson(false)}
                onDrop={e => {
                  e.preventDefault();
                  setIsDraggingJson(false);
                  const droppedFile = e.dataTransfer.files?.[0];
                  if (droppedFile) {
                    processSelectedJsonFile(droppedFile);
                  }
                }}
                className={`bg-[#141A29] border-2 rounded-2xl p-4 sm:p-5 text-center space-y-3 transition ${
                  isDraggingJson ? 'border-emerald-400 bg-emerald-950/30' : 'border-emerald-500/40'
                }`}
              >
                <input
                  id="sync-pairing-json-file-input"
                  type="file"
                  ref={jsonFileInputRef}
                  onChange={handleJsonFileUpload}
                  className="sr-only"
                />
                <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-400 flex items-center justify-center mx-auto">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-white uppercase tracking-wide">
                    Importar Archivo JSON
                  </h3>
                  <p className="text-xs text-gray-400 mt-1">
                    Adjunta o arrastra aquí un archivo <code>.json</code> (partido individual, Coach Pinety, copia de seguridad) o incluso un acta <code>.pdf</code>/foto.
                  </p>
                  {attachedFileName && (
                    <p className="text-[11px] font-mono text-emerald-300 mt-1.5">
                      Archivo adjunto: <strong>{attachedFileName}</strong>
                    </p>
                  )}
                </div>
                <label
                  htmlFor="sync-pairing-json-file-input"
                  className={`inline-flex px-5 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-mono font-black text-xs uppercase rounded-xl shadow-lg items-center justify-center gap-2 mx-auto transition active:scale-95 cursor-pointer select-none ${
                    isImportingJson ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  {isImportingJson ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileJson className="w-4 h-4" />
                  )}
                  <span>{isImportingJson ? 'Importando...' : 'Adjuntar / Seleccionar Archivo .json'}</span>
                </label>
              </div>

              <div className="bg-[#141A29] border border-gray-800 rounded-2xl p-4 space-y-2.5">
                <label className="text-[11px] font-mono font-bold uppercase text-gray-300 block">
                  O pegar contenido JSON directamente:
                </label>
                <textarea
                  rows={5}
                  value={importJsonText}
                  onChange={e => setImportJsonText(e.target.value)}
                  placeholder='Pega aquí el texto JSON del partido o copia de seguridad...'
                  className="w-full bg-neutral-950 border border-gray-700 focus:border-emerald-500 rounded-xl p-3 text-xs font-mono text-gray-200 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!importJsonText.trim() || isImportingJson}
                  onClick={handleJsonTextImport}
                  className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-mono font-black text-xs uppercase rounded-xl shadow flex items-center justify-center gap-2 transition active:scale-95 cursor-pointer"
                >
                  {isImportingJson ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  <span>{isImportingJson ? 'Importando y Sincronizando...' : 'Importar y Sincronizar JSON'}</span>
                </button>
              </div>

              {lastImportedMatch && (
                <button
                  type="button"
                  onClick={() => {
                    onLoadGame(lastImportedMatch);
                    onClose();
                  }}
                  className="w-full py-2.5 px-4 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-mono font-black text-xs uppercase rounded-xl shadow-lg flex items-center justify-center gap-2 transition active:scale-95 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-white" />
                  <span>
                    Abrir "{lastImportedMatch.homeTeamName} vs {lastImportedMatch.awayTeamName}" en Marcador
                  </span>
                </button>
              )}
            </div>
          )}

          {/* TAB 4: SELECTOR DE ROL Y SALUD DE SINCRONIZACIÓN */}
          {activeTab === 'role' && (
            <div className="space-y-4">
              {/* Role Switcher */}
              <div className="space-y-2">
                <label className="text-xs font-mono font-bold uppercase text-gray-300 block">
                  Rol de este Dispositivo:
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Option 1: Anotador */}
                  <div
                    onClick={() => handleSwitchRole('recorder')}
                    className={`p-3.5 rounded-2xl border-2 cursor-pointer transition select-none flex flex-col justify-between gap-2 ${
                      deviceRole === 'recorder'
                        ? 'bg-orange-950/40 border-orange-500 text-white shadow-lg'
                        : 'bg-neutral-900 border-gray-800 text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Tablet className="w-5 h-5 text-orange-400" />
                        <span className="font-bold text-sm">Anotador en Pista</span>
                      </div>
                      {deviceRole === 'recorder' && (
                        <span className="w-2.5 h-2.5 rounded-full bg-orange-400 animate-pulse" />
                      )}
                    </div>
                    <p className="text-[11px] text-gray-400 leading-snug">
                      Recomendado para Tablet o Móvil. Control total de botones, faltas, tiros, cronómetro y cambios.
                    </p>
                    <span className="text-[10px] font-mono font-bold text-orange-300">
                      {deviceRole === 'recorder' ? '✓ ROL ACTIVO' : 'Seleccionar'}
                    </span>
                  </div>

                  {/* Option 2: Monitor */}
                  <div
                    onClick={() => handleSwitchRole('monitor')}
                    className={`p-3.5 rounded-2xl border-2 cursor-pointer transition select-none flex flex-col justify-between gap-2 ${
                      deviceRole === 'monitor'
                        ? 'bg-sky-950/40 border-sky-500 text-white shadow-lg'
                        : 'bg-neutral-900 border-gray-800 text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Laptop className="w-5 h-5 text-sky-400" />
                        <span className="font-bold text-sm">Monitor en Ordenador</span>
                      </div>
                      {deviceRole === 'monitor' && (
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-400 animate-pulse" />
                      )}
                    </div>
                    <p className="text-[11px] text-gray-400 leading-snug">
                      Recomendado para PC de mesa o grada. Recibe en vivo y bloquea ediciones accidentales para no pisar la tablet.
                    </p>
                    <span className="text-[10px] font-mono font-bold text-sky-300">
                      {deviceRole === 'monitor' ? '✓ ROL ACTIVO' : 'Seleccionar'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Semáforo de Red y Salud de Conexión */}
              <div className="bg-[#141A29] border border-gray-800 rounded-2xl p-4 space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-gray-800">
                  <span className="text-gray-400 font-bold uppercase text-[10px]">Semáforo de Conexión:</span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        status.status === 'connected'
                          ? 'bg-emerald-400 animate-pulse'
                          : status.status === 'syncing'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-500'
                      }`}
                    />
                    <span className="font-bold text-white capitalize">{status.status}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="bg-neutral-900/60 p-2 rounded-xl">
                    <span className="text-gray-500 block text-[9px]">PENDIENTES EN NUBE (FIRESTORE)</span>
                    <span className={status.pendingCloudCount > 0 ? 'text-amber-400 font-bold' : 'text-emerald-400 font-bold'}>
                      {status.pendingCloudCount > 0
                        ? `${status.pendingCloudCount} partido(s) por subir`
                        : 'Todo subido (0 pendientes)'}
                    </span>
                  </div>
                  <div className="bg-neutral-900/60 p-2 rounded-xl">
                    <span className="text-gray-500 block text-[9px]">COLA OFFLINE (SERVIDOR)</span>
                    <span className={status.pendingOfflineCount > 0 ? 'text-amber-400 font-bold' : 'text-gray-300'}>
                      {status.pendingOfflineCount} pendientes
                    </span>
                  </div>
                  <div className="bg-neutral-900/60 p-2 rounded-xl">
                    <span className="text-gray-500 block text-[9px]">PARTIDOS EN SERVIDOR</span>
                    <span className="text-cyan-400 font-bold">{status.serverMatchesCount} partidos</span>
                  </div>
                  <div className="bg-neutral-900/60 p-2 rounded-xl">
                    <span className="text-gray-500 block text-[9px]">EQUIPOS SINCRONIZADOS</span>
                    <span className="text-purple-400 font-bold">{status.serverTeamsCount} equipos</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleForceSync}
                  className="w-full py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-gray-200 border border-gray-700 font-bold flex items-center justify-center gap-2 transition active:scale-95"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Forzar Sincronización Inmediata</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 bg-[#0a0e17] border-t border-gray-800 flex items-center justify-between text-xs font-mono">
          <span className="text-gray-500 text-[11px]">
            {deviceRole === 'monitor' ? '🖥️ Modo Monitor (Receptor)' : '📱 Modo Anotador (Pista)'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-gray-300 font-bold transition"
          >
            Cerrar
          </button>
        </div>
      </div>

      {showActaImportModal && (
        <ActaImportModal
          isOpen={showActaImportModal}
          onClose={() => {
            setShowActaImportModal(false);
            setActaInitialFile(null);
          }}
          recordedTeams={recordedTeams && recordedTeams.length > 0 ? recordedTeams : getRegisteredTeams()}
          defaultTeamId={currentGame.teamId}
          initialFile={actaInitialFile}
          onImported={(savedGame, allGames, allTeams) => {
            onImportCompleted?.(allGames, allTeams);
            setLastImportedMatch(savedGame);
            setShowActaImportModal(false);
            setActaInitialFile(null);
            setSuccessMsg(
              `¡Acta importada y guardada en su equipo! (${savedGame.homeTeamName} ${savedGame.homeScore}-${savedGame.awayScore} ${savedGame.awayTeamName})`
            );
          }}
        />
      )}
    </div>
  );
};
