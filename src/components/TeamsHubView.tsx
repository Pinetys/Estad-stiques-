import React, { useState, useMemo } from 'react';
import { TeamProfile, Game } from '../types';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import { getTeamMatches } from '../utils/teamStorage';
import { formatGameTime } from '../utils/statsCalculator';
import { TeamLogoDisplay } from './TeamLogoPicker';
import { ActiveMatchMetadata } from '../lib/firebase';
import {
  Shield,
  Plus,
  Trash2,
  Edit2,
  Users,
  Play,
  BarChart3,
  Search,
  ArrowRight,
  Filter,
  Cloud,
  RefreshCw,
  HelpCircle,
  Calendar,
  AlertCircle,
  FileText,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { ActaImportModal } from './ActaImportModal';
import { syncEngine } from '../lib/syncEngine';

interface TeamsHubViewProps {
  teams: TeamProfile[];
  activeTeamId: string;
  currentGame: Game;
  libraryGames?: Game[];
  activeCloudMatch?: ActiveMatchMetadata | null;
  onSelectTeam: (teamId: string) => void;
  onSaveTeam: (team: TeamProfile) => void;
  onDeleteTeam: (teamId: string) => void;
  onCreateMatchForTeam: (team: TeamProfile) => void;
  onResumeGame: () => void;
  onLoadGame?: (game: Game) => void;
  onLoadCloudGame?: (gameId: string) => void;
  onOpenCourtMode: () => void;
  onOpenRosterModal: (team: TeamProfile) => void;
  onOpenStatsForCategory: (category: string, teamId?: string) => void;
  onOpenTeamStatsReport?: (team: TeamProfile) => void;
  onOpenTacticalBoard?: (team?: TeamProfile) => void;
  onOpenLibrary: () => void;
  onOpenCloudBackup: () => void;
  onOpenTeamEditor: (team: TeamProfile | null) => void;
  onOpenTutorial?: () => void;
  onDeleteGame?: (deletedGameId: string) => void;
  onMatchesUpdated?: (matches: Game[], teams?: TeamProfile[]) => void;
  cloudSyncStatus?: { status: 'connected' | 'syncing' | 'offline' | 'error'; lastSyncTime?: Date; errorMessage?: string };
  onForceCloudSync?: () => void;
  soundEnabled?: boolean;
}

export const TeamsHubView: React.FC<TeamsHubViewProps> = ({
  teams,
  activeTeamId,
  currentGame,
  libraryGames,
  activeCloudMatch,
  onSelectTeam,
  onDeleteTeam,
  onCreateMatchForTeam,
  onResumeGame,
  onLoadGame,
  onLoadCloudGame,
  onOpenRosterModal,
  onOpenTeamStatsReport,
  onOpenTacticalBoard,
  onOpenTeamEditor,
  onOpenTutorial,
  onDeleteGame,
  onMatchesUpdated,
  cloudSyncStatus,
  onForceCloudSync,
  soundEnabled = true,
}) => {
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedTeamForMatches, setSelectedTeamForMatches] = useState<TeamProfile | null>(null);
  const [teamToDelete, setTeamToDelete] = useState<TeamProfile | null>(null);
  const [matchToDelete, setMatchToDelete] = useState<Game | null>(null);
  const [errorNotification, setErrorNotification] = useState<string | null>(null);
  const [showActaImportModal, setShowActaImportModal] = useState<boolean>(false);
  const [actaDefaultTeamId, setActaDefaultTeamId] = useState<string | undefined>(undefined);
  const [retryingCloudMatchId, setRetryingCloudMatchId] = useState<string | null>(null);
  const [pendingCloudIds, setPendingCloudIds] = useState<Set<string>>(() => syncEngine.getPendingCloudMatchIds());

  React.useEffect(() => {
    const refreshPending = () => setPendingCloudIds(syncEngine.getPendingCloudMatchIds());
    window.addEventListener('basketstats-cloud-pending-updated', refreshPending);
    return () => window.removeEventListener('basketstats-cloud-pending-updated', refreshPending);
  }, []);

  // Extract all distinct categories
  const availableCategories = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    teams.forEach(t => {
      const catName = t.category?.trim() || 'General';
      const key = catName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { name: catName, count: 1 });
      } else {
        map.get(key)!.count += 1;
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [teams]);

  // Filter teams by category and search
  const filteredTeams = useMemo(() => {
    return teams.filter(team => {
      if (selectedCategoryFilter !== 'ALL') {
        const cat = (team.category?.trim() || 'General').toLowerCase();
        if (cat !== selectedCategoryFilter.toLowerCase()) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesName = team.name.toLowerCase().includes(q);
        const matchesCat = (team.category || '').toLowerCase().includes(q);
        const matchesPlayer = team.roster.some(
          p => p.name.toLowerCase().includes(q) || String(p.number).includes(q)
        );
        if (!matchesName && !matchesCat && !matchesPlayer) return false;
      }
      return true;
    });
  }, [teams, selectedCategoryFilter, searchQuery]);

  // Check if current game is actively in session or recently closed with recorded stats
  const hasRecordedGameData = useMemo(() => {
    return (
      currentGame.events.length > 0 ||
      currentGame.homeScore > 0 ||
      currentGame.awayScore > 0 ||
      currentGame.currentQuarter > 1 ||
      currentGame.isClockRunning
    );
  }, [currentGame]);

  const isMatchInProgress = currentGame.status === 'live' && hasRecordedGameData;
  const isMatchRecentlyFinished = currentGame.status === 'finished' && hasRecordedGameData;

  // Delete team with confirmation modal
  const handleDelete = (team: TeamProfile, e: React.MouseEvent) => {
    e.stopPropagation();
    if (teams.length <= 1) {
      setErrorNotification('No puedes eliminar el único equipo registrado. Crea otro antes de eliminar este.');
      setTimeout(() => setErrorNotification(null), 4000);
      return;
    }
    setTeamToDelete(team);
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5 pb-24 text-gray-100">
      {/* 1. Clean, Modern Header */}
      <div className="bg-[#0E224A] border-2 border-[#D4AF37]/40 rounded-2xl p-4 sm:p-5 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[#FFFDF7]">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#D4AF37]/20 border border-[#D4AF37]/50 flex items-center justify-center text-[#F5C542]">
              <Shield className="w-4 h-4" />
            </div>
            <h1 className="text-lg sm:text-xl font-black uppercase tracking-tight text-white">
              Equipos y Categorías
            </h1>
          </div>
          <p className="text-xs text-slate-300">
            Gestiona tus plantillas separadas por categoría, inicia partidos y consulta estadísticas independientes.
          </p>
        </div>

        {/* Header Action Buttons */}
        <div className="flex items-center gap-2 flex-wrap shrink-0 self-start sm:self-auto">
          {cloudSyncStatus && (
            <button
              type="button"
              onClick={() => {
                playSound('click', soundEnabled);
                onForceCloudSync?.();
              }}
              className={`px-3 py-2 rounded-xl text-xs font-mono font-bold flex items-center gap-1.5 border transition active:scale-95 ${
                cloudSyncStatus.status === 'connected'
                  ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300 hover:bg-emerald-900/50'
                  : cloudSyncStatus.status === 'syncing'
                  ? 'bg-amber-950/40 border-amber-500/30 text-amber-300 animate-pulse'
                  : cloudSyncStatus.status === 'error'
                  ? 'bg-rose-950/40 border-rose-500/30 text-rose-300 hover:bg-rose-900/50'
                  : 'bg-neutral-900 border-gray-800 text-gray-400'
              }`}
              title="Sincronización en la nube (Firestore). Toca para forzar sincronización ahora."
            >
              <Cloud className={`w-3.5 h-3.5 ${cloudSyncStatus.status === 'syncing' ? 'animate-spin' : ''}`} />
              <span>
                {cloudSyncStatus.status === 'connected'
                  ? 'Nube Sincronizada'
                  : cloudSyncStatus.status === 'syncing'
                  ? 'Sincronizando...'
                  : cloudSyncStatus.status === 'error'
                  ? 'Reintentar Nube'
                  : 'Nube'}
              </span>
            </button>
          )}

          {onOpenTutorial && (
            <button
              id="hub-tutorial-btn"
              type="button"
              onClick={() => {
                playSound('click', soundEnabled);
                onOpenTutorial();
              }}
              className="px-3.5 py-2 rounded-xl bg-[#181a24] hover:bg-[#202330] text-amber-300 border border-amber-500/40 text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
              title="Ver tutorial de funcionamiento y guía interactiva"
            >
              <HelpCircle className="w-4 h-4 text-amber-400" />
              <span>Tutorial</span>
            </button>
          )}

          {onOpenTacticalBoard && (
            <button
              id="hub-tactical-board-btn"
              type="button"
              onClick={() => {
                playSound('click', soundEnabled);
                onOpenTacticalBoard();
              }}
              className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/50 text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
              title="Abrir Pizarra Táctica y crear jugadas para tus equipos"
            >
              <span className="text-sm">📋</span>
              <span>Pizarra Táctica</span>
            </button>
          )}

          <button
            id="hub-import-acta-btn"
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              setActaDefaultTeamId(activeTeamId);
              setShowActaImportModal(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/50 text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
            title="Importar acta oficial de partido en PDF o Foto para subir estadísticas"
          >
            <FileText className="w-4 h-4 text-amber-400" />
            <span>Importar Acta</span>
          </button>

          <button
            id="hub-create-team-btn"
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              onOpenTeamEditor(null);
            }}
            className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-md shadow-orange-600/20 transition active:scale-95"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo Equipo</span>
          </button>
        </div>
      </div>

      {/* Cross-Device Live Match Banner (Detected from Tablet or other device) */}
      {activeCloudMatch && activeCloudMatch.activeGameId !== currentGame.id && (
        <div className="bg-gradient-to-r from-blue-950/80 via-[#131A29] to-[#0e1420] border border-blue-500/60 rounded-xl px-4 py-3.5 shadow-xl flex items-center justify-between gap-3 flex-wrap animate-in fade-in">
          <div className="flex items-center gap-3">
            <span className="flex h-3 w-3 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-blue-500" />
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-mono font-bold bg-blue-600/30 text-blue-300 border border-blue-500/40 px-2 py-0.5 rounded">
                  PARTIDO EN TABLET / NUBE DETECTADO
                </span>
                <span className="text-xs font-bold text-white">
                  {activeCloudMatch.homeTeamName} {activeCloudMatch.homeScore} - {activeCloudMatch.awayScore} {activeCloudMatch.awayTeamName}
                </span>
              </div>
              <span className="text-[10px] font-mono text-gray-300">
                Cuarto {activeCloudMatch.currentQuarter} • {formatGameTime(activeCloudMatch.currentSecondsRemaining)}
                {activeCloudMatch.category ? ` • ${activeCloudMatch.category}` : ''}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              onLoadCloudGame?.(activeCloudMatch.activeGameId);
            }}
            className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition active:scale-95"
          >
            <Cloud className="w-3.5 h-3.5" />
            <span>Cargar y Continuar en Pista</span>
          </button>
        </div>
      )}

      {/* 2. Compact Match In Progress Banner (if active) or Recently Finished Banner */}
      {isMatchInProgress && (
        <div className="bg-gradient-to-r from-orange-950/50 via-[#1A1D23] to-[#14161B] border border-orange-500/50 rounded-xl px-4 py-3 shadow-md flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <span className="flex h-2.5 w-2.5 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-orange-500" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-white">
                  {currentGame.homeTeamName} {currentGame.homeScore} - {currentGame.awayScore} {currentGame.awayTeamName}
                </span>
                {currentGame.category && (
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-orange-600/20 text-orange-400 font-mono">
                    {currentGame.category}
                  </span>
                )}
              </div>
              <span className="text-[10px] font-mono text-gray-400">
                Cuarto {currentGame.currentQuarter} • {formatGameTime(currentGame.currentSecondsRemaining)}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              onResumeGame();
            }}
            className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition active:scale-95"
          >
            <span>Continuar Partido</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isMatchRecentlyFinished && (
        <div className="bg-gradient-to-r from-emerald-950/50 via-[#0E224A] to-[#0B1C3D] border border-emerald-500/50 rounded-xl px-4 py-3 shadow-md flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-mono font-black uppercase px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shrink-0">
              FINALIZADO
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-white">
                  {currentGame.homeTeamName} {currentGame.homeScore} - {currentGame.awayScore} {currentGame.awayTeamName}
                </span>
                {currentGame.category && (
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono">
                    {currentGame.category}
                  </span>
                )}
              </div>
              <span className="text-[10px] font-mono text-slate-300">
                Guardado en la biblioteca del equipo • {currentGame.date}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              onResumeGame();
            }}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition active:scale-95"
          >
            <span>Ver Partido y Estadísticas</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 3. Category Filter Tabs */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs text-gray-400 font-mono">
          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-orange-400" />
            <span className="uppercase font-bold text-gray-300">Categoría:</span>
          </div>
          <span>
            {filteredTeams.length} {filteredTeams.length === 1 ? 'equipo' : 'equipos'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <button
            type="button"
            onClick={() => {
              playSound('click', soundEnabled);
              setSelectedCategoryFilter('ALL');
            }}
            className={`px-3 py-1 rounded-xl text-xs font-mono font-bold transition whitespace-nowrap ${
              selectedCategoryFilter === 'ALL'
                ? 'bg-[#D4AF37] text-[#0B1C3D] font-black shadow-md'
                : 'bg-[#0E224A] text-slate-200 hover:bg-[#16356E] border border-[#203a70]'
            }`}
          >
            Todas ({teams.length})
          </button>

          {availableCategories.map(cat => {
            const isSelected = selectedCategoryFilter.toLowerCase() === cat.name.toLowerCase();
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => {
                  playSound('click', soundEnabled);
                  setSelectedCategoryFilter(cat.name);
                }}
                className={`px-3 py-1 rounded-xl text-xs font-mono font-bold transition whitespace-nowrap ${
                  isSelected
                    ? 'bg-[#D4AF37] text-[#0B1C3D] font-black shadow-md'
                    : 'bg-[#0E224A] text-slate-200 hover:bg-[#16356E] border border-[#203a70]'
                }`}
              >
                {cat.name} ({cat.count})
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. Search Filter */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Buscar por equipo, categoría o jugador..."
          className="w-full bg-[#0E224A] border border-[#203a70] rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[#D4AF37] transition"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs"
          >
            ✕
          </button>
        )}
      </div>

      {/* 5. Team Cards Grid */}
      {filteredTeams.length === 0 ? (
        <div className="bg-[#0E224A] border border-[#203a70] rounded-2xl p-8 text-center space-y-3">
          <p className="text-slate-300 text-xs">No se encontraron equipos con este filtro.</p>
          <button
            type="button"
            onClick={() => {
              setSelectedCategoryFilter('ALL');
              setSearchQuery('');
            }}
            className="px-3 py-1.5 rounded-xl bg-[#071328] hover:bg-[#16356E] text-white text-xs font-mono border border-[#203a70]"
          >
            Mostrar todos los equipos
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredTeams.map(team => {
            const teamMatches = getTeamMatches(team.id, libraryGames, currentGame);
            const finishedMatches = teamMatches.filter(m => m.status === 'finished');
            const isTeamHome = (m: Game) => {
              const tName = team.name.toLowerCase().trim();
              const awayMatchesName = (m.awayTeamName || '').toLowerCase().trim() === tName;
              const homeMatchesName = (m.homeTeamName || '').toLowerCase().trim() === tName;
              if (homeMatchesName) return true;
              if (awayMatchesName) return false;
              return m.teamId === team.id;
            };
            const wins = finishedMatches.filter(m => {
              const isHome = isTeamHome(m);
              return (isHome ? m.homeScore : m.awayScore) > (isHome ? m.awayScore : m.homeScore);
            }).length;
            const losses = finishedMatches.filter(m => {
              const isHome = isTeamHome(m);
              return (isHome ? m.homeScore : m.awayScore) < (isHome ? m.awayScore : m.homeScore);
            }).length;
            const isActive = team.id === activeTeamId;

            return (
              <div
                key={team.id}
                className={`bg-[#0E224A] border rounded-2xl p-4 shadow-lg flex flex-col justify-between transition hover:border-[#D4AF37]/60 relative overflow-hidden ${
                  isActive ? 'border-[#D4AF37] ring-2 ring-[#D4AF37]/50' : 'border-[#203a70]'
                }`}
              >
                {/* Accent top color */}
                <div
                  className="absolute top-0 left-0 right-0 h-1"
                  style={{ backgroundColor: team.primaryColor || '#f97316' }}
                />

                {/* Team Card Header */}
                <div className="space-y-3 pt-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-neutral-900 border border-gray-800 flex items-center justify-center shrink-0 overflow-hidden shadow-inner">
                        <TeamLogoDisplay logo={team.logo} teamName={team.name} size="md" />
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h2 className="text-sm font-black text-white truncate tracking-tight">
                            {team.name}
                          </h2>
                          {isActive && (
                            <span className="text-[9px] font-mono font-bold bg-orange-600/20 text-orange-400 border border-orange-500/30 px-1 py-0.2 rounded shrink-0">
                              Activo
                            </span>
                          )}
                        </div>

                        {/* Category & Season */}
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-orange-600/20 text-orange-300 border border-orange-500/30">
                            {team.category || 'General'}
                          </span>
                          <span className="text-[10px] font-mono text-gray-400">
                            {team.season || '2025/2026'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Edit & Delete Icons */}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenTeamEditor(team)}
                        className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-gray-300 hover:text-white border border-gray-800 transition"
                        title="Editar nombre, categoría o escudo"
                      >
                        <Edit2 className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={e => handleDelete(team, e)}
                        className="p-1.5 rounded-lg bg-neutral-900 hover:bg-rose-950/60 text-gray-400 hover:text-rose-400 border border-gray-800 transition"
                        title="Eliminar equipo"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Metrics: Roster & Balance */}
                  <div className="grid grid-cols-2 gap-2 p-2 rounded-xl bg-[#0e1014] border border-gray-800/80 font-mono text-center">
                    <div>
                      <span className="text-[9px] text-gray-500 uppercase block">Plantilla</span>
                      <span className="text-xs font-bold text-gray-200">
                        {team.roster.length} Jugadores
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        playSound('click', soundEnabled);
                        setSelectedTeamForMatches(team);
                      }}
                      className="text-left rounded-lg hover:bg-neutral-800/80 p-1 transition group"
                      title="Ver partidos jugados por este equipo"
                    >
                      <span className="text-[9px] text-gray-500 uppercase block group-hover:text-orange-400">Partidos →</span>
                      <span className="text-xs font-bold text-orange-400 group-hover:underline">
                        {teamMatches.length > 0 ? `${wins}V - ${losses}D (${teamMatches.length})` : '0 jugados'}
                      </span>
                    </button>
                  </div>

                  {/* Roster Dorsals Preview */}
                  <div className="space-y-1">
                    <span className="text-[10px] font-mono text-gray-400 flex items-center justify-between">
                      <span>Dorsales registrados:</span>
                      <button
                        type="button"
                        onClick={() => onOpenRosterModal(team)}
                        className="text-orange-400 hover:text-orange-300 text-[10px] font-bold"
                      >
                        Ver todos →
                      </button>
                    </span>
                    <div className="flex items-center gap-1 overflow-x-auto py-0.5 scrollbar-none">
                      {team.roster.slice(0, 7).map(p => (
                        <div
                          key={p.id}
                          className="px-1.5 py-0.5 rounded bg-neutral-800 border border-gray-700 text-[10px] font-mono font-bold text-gray-200 flex items-center gap-0.5 shrink-0"
                          title={`${p.name} (#${p.number})`}
                        >
                          <span className="text-orange-400">#{p.number}</span>
                          <span className="truncate max-w-[50px]">{p.name.split(' ')[0]}</span>
                        </div>
                      ))}
                      {team.roster.length > 7 && (
                        <span className="text-[10px] font-mono text-gray-500 shrink-0">
                          +{team.roster.length - 7} más
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* 3 Clear, Dedicated Actions */}
                <div className="pt-3 mt-3 border-t border-gray-800/80 space-y-1.5">
                  {/* Action 1: Start Match */}
                  <button
                    id={`team-create-match-btn-${team.id}`}
                    type="button"
                    onClick={() => {
                      playSound('click', soundEnabled);
                      onCreateMatchForTeam(team);
                    }}
                    className="w-full py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md shadow-orange-600/20 transition active:scale-98"
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    <span>Empezar Partido</span>
                  </button>

                  {/* Action 2: Ver Partidos de este equipo */}
                  <button
                    type="button"
                    onClick={() => {
                      playSound('click', soundEnabled);
                      setSelectedTeamForMatches(team);
                    }}
                    className="w-full py-1.5 px-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-gray-200 border border-gray-800 hover:border-orange-500/50 text-xs font-bold flex items-center justify-center gap-1.5 transition"
                    title={`Ver historial de partidos de ${team.name}`}
                  >
                    <Calendar className="w-3.5 h-3.5 text-orange-400" />
                    <span>Ver Partidos ({teamMatches.length})</span>
                  </button>

                  {/* Actions 3, 4 & 5: Plantilla, Estadísticas y Pizarra Táctica para crear jugadas */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        playSound('click', soundEnabled);
                        onOpenRosterModal(team);
                      }}
                      className="py-1.5 px-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-gray-200 border border-gray-800 text-xs font-bold flex items-center justify-center gap-1 transition"
                      title={`Ver y editar plantilla de jugadores de ${team.name}`}
                    >
                      <Users className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                      <span className="truncate">Plantilla</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        playSound('click', soundEnabled);
                        if (onOpenTeamStatsReport) {
                          onOpenTeamStatsReport(team);
                        } else {
                          onSelectTeam(team.id);
                        }
                      }}
                      className="py-1.5 px-1.5 rounded-lg bg-orange-950/40 hover:bg-orange-900/60 text-orange-300 border border-orange-700/40 text-xs font-bold flex items-center justify-center gap-1 transition"
                      title="Ver estadísticas acumuladas y mapa de tiro de esta categoría"
                    >
                      <BarChart3 className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                      <span className="truncate">Estadísticas</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        playSound('click', soundEnabled);
                        if (onOpenTacticalBoard) {
                          onOpenTacticalBoard(team);
                        }
                      }}
                      className="py-1.5 px-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/50 text-xs font-bold flex items-center justify-center gap-1 transition group"
                      title={`Abrir Pizarra Táctica y crear jugadas para ${team.name}`}
                    >
                      <span className="text-xs group-hover:scale-110 transition-transform">📋</span>
                      <span className="truncate">Pizarra</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* APARTADO / MODAL DE PARTIDOS DEL EQUIPO */}
      {selectedTeamForMatches && (
        <div
          className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto overscroll-contain animate-in fade-in"
          onClick={() => setSelectedTeamForMatches(null)}
        >
          <div
            className="bg-[#0B1C3D] border-2 border-[#D4AF37]/50 rounded-2xl max-w-2xl w-full max-h-[90dvh] my-auto flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 text-[#FFFDF7]"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 bg-gradient-to-r from-[#0E224A] to-[#0B1C3D] border-b border-[#203a70] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-[#071328] border border-[#203a70] flex items-center justify-center shrink-0 overflow-hidden shadow-inner">
                  <TeamLogoDisplay
                    logo={selectedTeamForMatches.logo}
                    teamName={selectedTeamForMatches.name}
                    size="md"
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base font-black text-white truncate">
                      {selectedTeamForMatches.name}
                    </h2>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-[#D4AF37]/20 text-[#F5C542] border border-[#D4AF37]/40">
                      {selectedTeamForMatches.category || 'General'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 font-mono">
                    Historial de partidos y resultados de este equipo
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedTeamForMatches(null)}
                className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-[#16356E] transition"
              >
                ✕
              </button>
            </div>

            {/* Sub-header with quick actions and stats */}
            {(() => {
              const teamMatches = getTeamMatches(selectedTeamForMatches.id, libraryGames, currentGame);
              const tName = selectedTeamForMatches.name.toLowerCase().trim();
              const isSelectedTeamHome = (m: Game) => {
                const homeMatches = (m.homeTeamName || '').toLowerCase().trim() === tName;
                const awayMatches = (m.awayTeamName || '').toLowerCase().trim() === tName;
                if (homeMatches) return true;
                if (awayMatches) return false;
                return m.teamId === selectedTeamForMatches.id;
              };
              const finishedMatches = teamMatches.filter(m => m.status === 'finished');
              const wins = finishedMatches.filter(m => {
                const isH = isSelectedTeamHome(m);
                return (isH ? m.homeScore : m.awayScore) > (isH ? m.awayScore : m.homeScore);
              }).length;
              const losses = finishedMatches.filter(m => {
                const isH = isSelectedTeamHome(m);
                return (isH ? m.homeScore : m.awayScore) < (isH ? m.awayScore : m.homeScore);
              }).length;

              return (
                <>
                  <div className="px-4 py-2.5 bg-[#0E224A] border-b border-[#203a70] flex items-center justify-between gap-2 flex-wrap text-xs font-mono shrink-0">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-400">Total:</span>
                      <strong className="text-white">{teamMatches.length} partidos</strong>
                      <span className="text-slate-500">•</span>
                      <span className="text-emerald-400 font-bold">{wins}V</span>
                      <span className="text-rose-400 font-bold">{losses}D</span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          playSound('click', soundEnabled);
                          setActaDefaultTeamId(selectedTeamForMatches.id);
                          setShowActaImportModal(true);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/50 font-bold text-xs flex items-center gap-1.5 transition active:scale-95"
                        title="Subir un acta en PDF o Foto para este equipo"
                      >
                        <FileText className="w-3.5 h-3.5 text-amber-400" />
                        <span>Importar Acta (PDF/Foto)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const team = selectedTeamForMatches;
                          setSelectedTeamForMatches(null);
                          onCreateMatchForTeam(team);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[#D4AF37] hover:bg-[#F5C542] text-[#0B1C3D] font-black text-xs flex items-center gap-1.5 transition active:scale-95 shadow-md"
                      >
                        <Play className="w-3 h-3 fill-[#0B1C3D]" />
                        <span>Empezar Nuevo Partido</span>
                      </button>
                    </div>
                  </div>

                  {/* Matches List */}
                  <div className="p-4 overflow-y-auto grow space-y-2.5">
                    {teamMatches.length === 0 ? (
                      <div className="text-center py-12 space-y-3">
                        <div className="w-12 h-12 rounded-full bg-[#0E224A] border border-[#203a70] text-slate-400 flex items-center justify-center mx-auto">
                          <Calendar className="w-6 h-6" />
                        </div>
                        <p className="text-sm text-slate-200 font-bold">
                          No hay partidos registrados aún para {selectedTeamForMatches.name}
                        </p>
                        <p className="text-xs text-slate-400 max-w-sm mx-auto">
                          Empieza un partido oficial o amistoso con este equipo para registrar estadísticas, faltas y minutos de juego en tiempo real.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const team = selectedTeamForMatches;
                            setSelectedTeamForMatches(null);
                            onCreateMatchForTeam(team);
                          }}
                          className="px-4 py-2 rounded-xl bg-[#D4AF37] hover:bg-[#F5C542] text-[#0B1C3D] text-xs font-black inline-flex items-center gap-1.5 transition shadow-lg"
                        >
                          <Play className="w-3.5 h-3.5 fill-[#0B1C3D]" />
                          <span>Crear Primer Partido</span>
                        </button>
                      </div>
                    ) : (
                      teamMatches.map(match => {
                        const isHome = isSelectedTeamHome(match);
                        const myScore = isHome ? match.homeScore : match.awayScore;
                        const oppScore = isHome ? match.awayScore : match.homeScore;
                        const oppName = isHome ? match.awayTeamName : match.homeTeamName;
                        const isFinished = match.status === 'finished';
                        const isWin = isFinished && myScore > oppScore;
                        const isTie = isFinished && myScore === oppScore;

                        return (
                          <div
                            key={match.id}
                            className="p-3.5 rounded-xl bg-[#0E224A] border border-[#203a70] hover:border-[#D4AF37]/50 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                                    !isFinished
                                      ? 'bg-amber-950/80 text-amber-300 border border-amber-500/40'
                                      : isWin
                                      ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-600/40'
                                      : isTie
                                      ? 'bg-[#071328] text-slate-300 border border-[#203a70]'
                                      : 'bg-rose-950/80 text-rose-300 border border-rose-600/40'
                                  }`}
                                >
                                  {!isFinished ? 'En Juego' : isWin ? 'Victoria' : isTie ? 'Empate' : 'Derrota'}
                                </span>
                                <span className="text-xs font-bold text-white">
                                  vs {oppName}
                                </span>
                                <span className="text-xs font-mono font-bold text-orange-400 bg-neutral-900 px-2 py-0.5 rounded border border-gray-800">
                                  {match.homeScore} - {match.awayScore}
                                </span>
                              </div>

                              <div className="flex items-center gap-3 text-[11px] font-mono text-gray-400 flex-wrap">
                                <span>Fecha: {match.date}</span>
                                <span>Cuarto {match.currentQuarter}</span>
                                <span>{match.events?.length || 0} acciones registradas</span>
                                {match.category && <span>Categoría: {match.category}</span>}
                                {pendingCloudIds.has(match.id) ? (
                                  <button
                                    type="button"
                                    disabled={retryingCloudMatchId === match.id}
                                    onClick={async e => {
                                      e.stopPropagation();
                                      setRetryingCloudMatchId(match.id);
                                      await syncEngine.saveAndSyncMatchNow(match);
                                      setPendingCloudIds(syncEngine.getPendingCloudMatchIds());
                                      setRetryingCloudMatchId(null);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-950/90 hover:bg-amber-900 text-amber-300 border border-amber-500/60 font-bold text-[10px] transition active:scale-95"
                                    title="Pendiente de confirmar subida a Firestore. Toca para reintentar ahora."
                                  >
                                    {retryingCloudMatchId === match.id ? (
                                      <RefreshCw className="w-3 h-3 animate-spin text-amber-400" />
                                    ) : (
                                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                                    )}
                                    <span>{retryingCloudMatchId === match.id ? 'Subiendo...' : 'Pendiente Nube · Subir'}</span>
                                  </button>
                                ) : isFinished ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-700/50 text-[10px] font-bold">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    <span>En Nube</span>
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedTeamForMatches(null);
                                  if (onLoadGame) {
                                    onLoadGame(match);
                                  } else if (onLoadCloudGame) {
                                    onLoadCloudGame(match.id);
                                  } else {
                                    onResumeGame();
                                  }
                                }}
                                className="px-3 py-1.5 rounded-lg bg-orange-600/20 hover:bg-orange-600/30 text-orange-300 border border-orange-500/40 text-xs font-bold font-mono transition flex items-center gap-1 active:scale-95"
                                title="Abrir y visualizar este partido en modo marcador/pista"
                              >
                                <Play className="w-3 h-3 fill-orange-300" />
                                <span>Ver / Abrir</span>
                              </button>

                              {onDeleteGame && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMatchToDelete(match);
                                  }}
                                  className="p-1.5 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/80 transition active:scale-95"
                                  title="Eliminar este partido permanentemente de la biblioteca y la nube"
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Error / Warning Toast */}
      {errorNotification && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-3 bg-amber-950/95 border-2 border-amber-500 rounded-xl shadow-2xl text-amber-200 text-xs font-mono font-bold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-4">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{errorNotification}</span>
        </div>
      )}

      {/* Confirmation Modal: Delete Team */}
      {teamToDelete && (
        <div
          className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain animate-in fade-in"
          onClick={() => setTeamToDelete(null)}
        >
          <div
            className="bg-[#0B1C3D] border-2 border-rose-500/60 rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto p-5 shadow-2xl space-y-4 animate-in zoom-in-95 text-[#FFFDF7]"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-rose-400">
              <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-600/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">¿Eliminar Equipo?</h3>
                <p className="text-[11px] text-gray-400">Esta acción se sincronizará en todos tus dispositivos</p>
              </div>
            </div>

            <div className="p-3 bg-[#071228]/70 border border-rose-900/40 rounded-xl text-xs space-y-1">
              <p className="font-bold text-white text-sm">{teamToDelete.name}</p>
              <p className="text-[11px] text-slate-300">Categoría: {teamToDelete.category || 'General'}</p>
              <p className="text-[10px] text-gray-400 pt-1 border-t border-gray-800">
                Los partidos asociados seguirán guardados en la biblioteca general.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTeamToDelete(null)}
                className="px-3.5 py-2 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 rounded-lg text-xs font-bold font-mono border border-[#203a70] transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = teamToDelete.id;
                  setTeamToDelete(null);
                  playSound('click', soundEnabled);
                  triggerHaptic('medium', true);
                  onDeleteTeam(id);
                }}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold font-mono shadow-md flex items-center gap-1.5 transition active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Sí, Eliminar Equipo</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Delete Match */}
      {matchToDelete && (
        <div
          className="fixed inset-0 z-50 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain animate-in fade-in"
          onClick={() => setMatchToDelete(null)}
        >
          <div
            className="bg-[#0B1C3D] border-2 border-rose-500/60 rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto p-5 shadow-2xl space-y-4 animate-in zoom-in-95 text-[#FFFDF7]"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-rose-400">
              <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-600/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">¿Eliminar Partido?</h3>
                <p className="text-[11px] text-gray-400">Se eliminará de la biblioteca y de la nube</p>
              </div>
            </div>

            <div className="p-3 bg-[#071228]/70 border border-rose-900/40 rounded-xl text-xs space-y-1">
              <p className="font-bold text-white text-sm">
                {matchToDelete.homeTeamName || 'Local'} ({matchToDelete.homeScore ?? 0}) vs {matchToDelete.awayTeamName || 'Visitante'} ({matchToDelete.awayScore ?? 0})
              </p>
              <p className="text-[11px] text-slate-300">
                {matchToDelete.title || 'Partido'} · {matchToDelete.date || ''}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setMatchToDelete(null)}
                className="px-3.5 py-2 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 rounded-lg text-xs font-bold font-mono border border-[#203a70] transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = matchToDelete.id;
                  setMatchToDelete(null);
                  playSound('click', soundEnabled);
                  triggerHaptic('medium', true);
                  onDeleteGame?.(id);
                }}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold font-mono shadow-md flex items-center gap-1.5 transition active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Sí, Eliminar Partido</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Official Acta Modal (PDF / Photo) */}
      {showActaImportModal && (
        <ActaImportModal
          isOpen={showActaImportModal}
          onClose={() => setShowActaImportModal(false)}
          recordedTeams={teams}
          defaultTeamId={actaDefaultTeamId || activeTeamId}
          onImported={(_savedGame, allGames, allTeams) => {
            onMatchesUpdated?.(allGames, allTeams);
            setPendingCloudIds(syncEngine.getPendingCloudMatchIds());
            setShowActaImportModal(false);
          }}
        />
      )}
    </div>
  );
};
