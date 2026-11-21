import React, { useState, useRef, useEffect } from 'react';
import { Game, TeamProfile } from '../types';
import {
  ExtractedActaDraft,
  ExtractedActaPlayerDraft,
  tryExtractEmbeddedActaFromPdf,
  fileToBase64,
  createDraftFromEmbeddedGame,
  createDraftFromAiResponse,
  buildGameFromExtractedActa,
  matchExtractedPlayerWithRoster,
} from '../utils/actaImportUtils';
import { saveOrUpdateGameInLibrary, getSavedGamesFromStorage } from '../utils/libraryUtils';
import { getRegisteredTeams, ensureTeamsForMatches } from '../utils/teamStorage';
import { syncEngine } from '../lib/syncEngine';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import {
  X,
  Upload,
  FileText,
  Camera,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Plus,
  Trash2,
  Save,
  Cloud,
  Users,
  Shield,
} from 'lucide-react';

interface ActaImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  recordedTeams: TeamProfile[];
  defaultTeamId?: string;
  initialFile?: File | null;
  onImported: (savedGame: Game, allGames: Game[], allTeams: TeamProfile[]) => void;
}

export const ActaImportModal: React.FC<ActaImportModalProps> = ({
  isOpen,
  onClose,
  recordedTeams,
  defaultTeamId,
  initialFile,
  onImported,
}) => {
  const [selectedTeamId, setSelectedTeamId] = useState<string>(defaultTeamId || recordedTeams[0]?.id || '');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [draft, setDraft] = useState<ExtractedActaDraft | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initialFileProcessedRef = useRef<File | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (defaultTeamId) {
        setSelectedTeamId(defaultTeamId);
      } else if (!selectedTeamId && recordedTeams.length > 0) {
        setSelectedTeamId(recordedTeams[0].id);
      }
    } else {
      setDraft(null);
      setErrorMsg(null);
      setStatusMsg(null);
      setFileName(null);
      initialFileProcessedRef.current = null;
    }
  }, [isOpen, defaultTeamId]);

  useEffect(() => {
    if (isOpen && initialFile && initialFileProcessedRef.current !== initialFile) {
      initialFileProcessedRef.current = initialFile;
      processActaFile(initialFile);
    }
  }, [isOpen, initialFile]);

  const processActaFile = async (file: File) => {
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setFileName(file.name);
    setIsAnalyzing(true);

    try {
      // 1. Check for deterministic embedded BasketStats PRO payload inside PDF first
      const embeddedGame = await tryExtractEmbeddedActaFromPdf(file);
      if (embeddedGame) {
        const { draft: embDraft, matchedTeamId } = createDraftFromEmbeddedGame(embeddedGame, recordedTeams);
        if (matchedTeamId) setSelectedTeamId(matchedTeamId);
        setDraft(embDraft);
        playSound('score', true);
        triggerHaptic('medium', true);
        setStatusMsg('¡Acta BasketStats PRO detectada! Todos los datos, notas y mapa de tiro están recuperados al 100%.');
        return;
      }

      // 2. Otherwise run Gemini multimodal extraction via /api/import-acta
      if (file.size > 18 * 1024 * 1024) {
        throw new Error('El archivo es demasiado grande (máx. 18 MB). Reduce la resolución de la foto o comprime el PDF.');
      }

      const targetTeam = recordedTeams.find(t => t.id === selectedTeamId);
      const { base64, mimeType } = await fileToBase64(file);

      const response = await fetch('/api/import-acta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileDataBase64: base64,
          mimeType,
          fileName: file.name,
          targetTeamName: targetTeam?.name || '',
          roster: (targetTeam?.roster || []).map(p => ({ number: p.number, name: p.name })),
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.extractedActa) {
        throw new Error(data?.error || 'No se pudieron extraer las estadísticas del acta.');
      }

      const { draft: aiDraft, matchedTeamId } = createDraftFromAiResponse(
        data.extractedActa,
        targetTeam,
        recordedTeams
      );
      if (matchedTeamId) setSelectedTeamId(matchedTeamId);
      setDraft(aiDraft);
      playSound('score', true);
      triggerHaptic('medium', true);
      setStatusMsg(aiDraft.confidenceNote || 'Acta analizada. Revisa los totales antes de guardar.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al procesar el archivo del acta.');
    } finally {
      setIsAnalyzing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) processActaFile(f);
  };

  const handleTeamSelectionChange = (newTeamId: string) => {
    setSelectedTeamId(newTeamId);
    const team = recordedTeams.find(t => t.id === newTeamId);
    if (!team || !draft) return;

    // Re-match player rows against newly chosen team roster
    setDraft(prev => {
      if (!prev) return prev;
      const updatedPlayers = prev.players.map(dp => {
        const matched = matchExtractedPlayerWithRoster(dp.number, dp.name, team.roster || []);
        return {
          ...dp,
          matchedPlayerId: matched?.id,
          name: matched?.name || dp.name,
        };
      });
      return {
        ...prev,
        homeTeamName: team.name,
        category: team.category || prev.category,
        players: updatedPlayers,
      };
    });
  };

  const handlePlayerFieldChange = (idx: number, field: keyof ExtractedActaPlayerDraft, val: any) => {
    setDraft(prev => {
      if (!prev) return prev;
      const nextPlayers = prev.players.map((p, i) => {
        if (i !== idx) return p;
        const next = { ...p, [field]: val };
        if (field === 'threePointsMade' || field === 'freeThrowsMade' || field === 'twoPointsMade') {
          const calcPts =
            (Number(next.twoPointsMade) || 0) * 2 +
            (Number(next.threePointsMade) || 0) * 3 +
            (Number(next.freeThrowsMade) || 0);
          if (calcPts > (Number(next.points) || 0)) {
            next.points = calcPts;
          }
          next.twoPointsAttempted = Math.max(Number(next.twoPointsMade) || 0, Number(next.twoPointsAttempted) || 0);
          next.threePointsAttempted = Math.max(Number(next.threePointsMade) || 0, Number(next.threePointsAttempted) || 0);
          next.freeThrowsAttempted = Math.max(Number(next.freeThrowsMade) || 0, Number(next.freeThrowsAttempted) || 0);
        }
        return next;
      });
      return { ...prev, players: nextPlayers };
    });
  };

  const handleAddEmptyPlayer = () => {
    setDraft(prev => {
      if (!prev) return prev;
      const nextNum = prev.players.length > 0 ? Math.max(...prev.players.map(p => p.number || 0)) + 1 : 4;
      const added: ExtractedActaPlayerDraft = {
        id: `manual-acta-p-${Date.now()}`,
        number: nextNum,
        name: `Jugador #${nextNum}`,
        starter: prev.players.length < 5,
        minutes: 0,
        points: 0,
        twoPointsMade: 0,
        twoPointsAttempted: 0,
        threePointsMade: 0,
        threePointsAttempted: 0,
        freeThrowsMade: 0,
        freeThrowsAttempted: 0,
        offensiveRebounds: 0,
        defensiveRebounds: 0,
        totalRebounds: 0,
        assists: 0,
        steals: 0,
        turnovers: 0,
        blocks: 0,
        fouls: 0,
      };
      return { ...prev, players: [...prev.players, added] };
    });
  };

  const handleRemovePlayer = (idx: number) => {
    setDraft(prev => {
      if (!prev) return prev;
      return { ...prev, players: prev.players.filter((_, i) => i !== idx) };
    });
  };

  const handleSaveAndSync = async () => {
    if (!draft) return;
    setIsSaving(true);
    setErrorMsg(null);
    playSound('score', true);
    triggerHaptic('heavy', true);

    try {
      const targetTeam = recordedTeams.find(t => t.id === selectedTeamId);
      const newGame = buildGameFromExtractedActa(draft, targetTeam);

      // Persist locally + resolve teams cleanly
      const updatedLib = saveOrUpdateGameInLibrary(newGame);
      const { updatedMatches, teams: updatedTeams } = ensureTeamsForMatches(updatedLib);

      // Push synchronously to Server & Cloud Firestore so user gets real confirmation
      const { serverOk, cloudOk } = await syncEngine.saveAndSyncMatchNow(newGame);

      if (cloudOk) {
        setStatusMsg('¡Acta guardada en el equipo y subida a la Nube (Firestore) con éxito!');
      } else if (serverOk) {
        setStatusMsg('Acta guardada en el equipo y en cola de reintento automático para subir a la Nube.');
      } else {
        setStatusMsg('Acta guardada localmente en el equipo. Se subirá automáticamente en cuanto haya conexión.');
      }

      const finalGames = updatedMatches.length > 0 ? updatedMatches : getSavedGamesFromStorage();
      const finalTeams = updatedTeams.length > 0 ? updatedTeams : getRegisteredTeams();
      onImported(newGame, finalGames, finalTeams);

      setTimeout(() => {
        onClose();
      }, 1100);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al guardar el partido del acta.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const playerPointsTotal = draft ? draft.players.reduce((s, p) => s + (Number(p.points) || 0), 0) : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#060f22]/90 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 overflow-y-auto overscroll-contain animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="bg-[#0e224a] border-2 border-cyan-400/70 rounded-2xl max-w-5xl w-full max-h-[93dvh] my-auto flex flex-col shadow-2xl overflow-hidden text-slate-100"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-3.5 sm:p-4 bg-[#0b1938] border-b border-[#203a70] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center text-cyan-300 shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-black uppercase tracking-wide text-white">
                Importar Acta del Partido (PDF o Foto)
              </h2>
              <p className="text-[11px] text-slate-300 font-mono">
                Sube el PDF del acta (BasketStats o federación) o una foto y carga las estadísticas en el equipo
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-[#16356e] hover:bg-[#1e458e] text-slate-200 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 overscroll-contain">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/80 border border-rose-500/70 text-rose-200 text-xs font-mono flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {statusMsg && (
            <div className="p-3 rounded-xl bg-emerald-950/80 border border-emerald-500/70 text-emerald-200 text-xs font-mono flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          {/* Target team selector */}
          <div className="bg-[#132a58] border border-[#203a70] rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs font-mono font-bold text-amber-300">
              <Shield className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Equipo donde guardar el partido y sus estadísticas:</span>
            </div>
            <select
              value={selectedTeamId}
              onChange={e => handleTeamSelectionChange(e.target.value)}
              className="bg-[#091530] border border-cyan-500/50 rounded-xl px-3 py-2 text-xs font-mono font-bold text-white focus:outline-none focus:border-cyan-400"
            >
              {recordedTeams.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.category || 'General'})
                </option>
              ))}
              <option value="">Detectar / Crear desde el acta</option>
            </select>
          </div>

          {/* Step 1: Upload Box */}
          {!draft && (
            <div
              onDragOver={e => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={e => {
                e.preventDefault();
                setIsDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) processActaFile(f);
              }}
              className={`border-2 border-dashed rounded-2xl p-6 sm:p-8 text-center space-y-4 transition ${
                isDragging
                  ? 'border-cyan-400 bg-cyan-950/40'
                  : 'border-cyan-500/40 bg-[#0b1938]/80'
              }`}
            >
              <input
                id="acta-import-file-input"
                ref={fileInputRef}
                type="file"
                accept=".pdf,image/*"
                onChange={handleFileChange}
                className="sr-only"
              />

              <div className="flex items-center justify-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center text-cyan-300">
                  <FileText className="w-6 h-6" />
                </div>
                <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center text-amber-300">
                  <Camera className="w-6 h-6" />
                </div>
              </div>

              <div className="space-y-1.5 max-w-lg mx-auto">
                <h3 className="text-sm sm:text-base font-black text-white">
                  {isAnalyzing
                    ? `Analizando "${fileName || 'acta'}"...`
                    : 'Adjunta o arrastra aquí el Acta Oficial (PDF o Foto)'}
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Si subes un <strong>PDF generado por BasketStats</strong>, recupera al instante todos los tiros y estadísticas al 100%. Si subes un <strong>PDF federativo o una foto del acta</strong>, la IA extraerá el marcador, parciales y tabla de jugadores para que la verifiques.
                </p>
              </div>

              <label
                htmlFor="acta-import-file-input"
                className={`inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-mono font-black text-xs sm:text-sm uppercase tracking-wider shadow-lg cursor-pointer transition active:scale-95 ${
                  isAnalyzing ? 'opacity-60 pointer-events-none' : ''
                }`}
              >
                {isAnalyzing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Procesando Acta...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    <span>Seleccionar PDF o Foto del Acta</span>
                  </>
                )}
              </label>
            </div>
          )}

          {/* Step 2: Editable Verification Form */}
          {draft && (
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2 bg-[#132a58] border border-cyan-500/40 rounded-xl px-3 py-2">
                <div className="flex items-center gap-2 text-xs font-mono">
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="font-bold text-cyan-200">
                    {draft.source === 'embedded_basketstats_pdf'
                      ? 'Acta Exacta BasketStats PRO (con mapa de tiro)'
                      : 'Vista previa editable extraída del Acta'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setErrorMsg(null);
                    setStatusMsg(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#0a1835] hover:bg-[#16356e] text-slate-300 text-[11px] font-mono font-bold border border-[#203a70]"
                >
                  Cambiar archivo
                </button>
              </div>

              {/* Match Summary Inputs */}
              <div className="bg-[#132a58] border border-[#203a70] rounded-xl p-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs font-mono">
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-1">Equipo Rival</label>
                    <input
                      type="text"
                      value={draft.awayTeamName}
                      onChange={e => setDraft({ ...draft, awayTeamName: e.target.value })}
                      className="w-full bg-[#091530] border border-[#203a70] rounded-lg px-2.5 py-1.5 text-white font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-1">Fecha</label>
                    <input
                      type="text"
                      value={draft.date}
                      onChange={e => setDraft({ ...draft, date: e.target.value })}
                      className="w-full bg-[#091530] border border-[#203a70] rounded-lg px-2.5 py-1.5 text-white font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-1">Categoría</label>
                    <input
                      type="text"
                      value={draft.category}
                      onChange={e => setDraft({ ...draft, category: e.target.value })}
                      className="w-full bg-[#091530] border border-[#203a70] rounded-lg px-2.5 py-1.5 text-white font-bold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-[#091530] border border-amber-500/50 rounded-xl p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono font-bold text-amber-400 uppercase block">
                        {draft.homeTeamName}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        Suma jugadores: <strong className="text-amber-300">{playerPointsTotal}</strong>
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        value={draft.homeScore}
                        onChange={e => setDraft({ ...draft, homeScore: Math.max(0, Number(e.target.value) || 0) })}
                        className="w-16 bg-[#132a58] border border-amber-400 rounded-lg py-1 text-center text-xl font-black text-amber-300"
                      />
                      {playerPointsTotal > 0 && playerPointsTotal !== draft.homeScore && (
                        <button
                          type="button"
                          onClick={() => setDraft({ ...draft, homeScore: playerPointsTotal })}
                          className="px-2 py-1 rounded bg-amber-500 text-slate-950 font-mono font-black text-[9px]"
                        >
                          Igualar
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bg-[#091530] border border-sky-500/50 rounded-xl p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono font-bold text-sky-400 uppercase block">
                        {draft.awayTeamName}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">Marcador Rival</span>
                    </div>
                    <input
                      type="number"
                      min={0}
                      value={draft.awayScore}
                      onChange={e => setDraft({ ...draft, awayScore: Math.max(0, Number(e.target.value) || 0) })}
                      className="w-16 bg-[#132a58] border border-sky-400 rounded-lg py-1 text-center text-xl font-black text-sky-300"
                    />
                  </div>
                </div>

                {/* Quarter breakdown */}
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                  {draft.quarterScores.map((q, qIdx) => (
                    <div key={`${q.quarter}-${qIdx}`} className="bg-[#091530] border border-[#203a70] rounded-lg p-1.5 text-center font-mono">
                      <span className="text-[10px] font-bold text-amber-300 block">{q.quarterLabel}</span>
                      <div className="flex items-center justify-center gap-1 mt-1 text-xs">
                        <input
                          type="number"
                          min={0}
                          value={q.home}
                          onChange={e => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setDraft({
                              ...draft,
                              quarterScores: draft.quarterScores.map((item, i) => (i === qIdx ? { ...item, home: val } : item)),
                            });
                          }}
                          className="w-8 bg-[#132a58] text-center font-bold text-amber-300 rounded border border-amber-500/30 py-0.5"
                        />
                        <span className="text-slate-500">-</span>
                        <input
                          type="number"
                          min={0}
                          value={q.away}
                          onChange={e => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setDraft({
                              ...draft,
                              quarterScores: draft.quarterScores.map((item, i) => (i === qIdx ? { ...item, away: val } : item)),
                            });
                          }}
                          className="w-8 bg-[#132a58] text-center font-bold text-sky-300 rounded border border-sky-500/30 py-0.5"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Player Box Score Editable Table */}
              <div className="bg-[#132a58] border border-[#203a70] rounded-xl p-3 space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-emerald-300 uppercase">
                    <Users className="w-4 h-4 text-emerald-400" />
                    <span>Estadísticas por Jugador ({draft.players.length})</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddEmptyPlayer}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600/30 hover:bg-emerald-600/50 border border-emerald-500/50 text-emerald-200 text-[11px] font-mono font-bold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Añadir Jugador</span>
                  </button>
                </div>

                <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-xl border border-[#203a70]">
                  <table className="w-full text-left text-[11px] font-mono border-collapse bg-[#091530]">
                    <thead className="bg-[#060f24] text-slate-300 uppercase text-[10px] sticky top-0 z-10 border-b border-[#203a70]">
                      <tr>
                        <th className="p-2">#</th>
                        <th className="p-2">Jugador</th>
                        <th className="p-2 text-center text-amber-300">PTS</th>
                        <th className="p-2 text-center">T2</th>
                        <th className="p-2 text-center">T3</th>
                        <th className="p-2 text-center">TL</th>
                        <th className="p-2 text-center">REB</th>
                        <th className="p-2 text-center">AST</th>
                        <th className="p-2 text-center">ROB</th>
                        <th className="p-2 text-center">PER</th>
                        <th className="p-2 text-center">TAP</th>
                        <th className="p-2 text-center text-rose-300">FAL</th>
                        <th className="p-2 text-center">MIN</th>
                        <th className="p-2"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#203a70]/50">
                      {draft.players.map((p, idx) => (
                        <tr key={p.id || idx} className="hover:bg-[#132a58]/50">
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              max={99}
                              value={p.number}
                              onChange={e => handlePlayerFieldChange(idx, 'number', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-amber-500/40 rounded px-1 py-1 text-center font-black text-amber-300"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={p.name}
                              onChange={e => handlePlayerFieldChange(idx, 'name', e.target.value)}
                              className="w-32 bg-[#132a58] border border-[#203a70] rounded px-1.5 py-1 text-white font-bold"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.points}
                              onChange={e => handlePlayerFieldChange(idx, 'points', Math.max(0, Number(e.target.value) || 0))}
                              className="w-11 bg-[#132a58] border border-amber-400/60 rounded px-1 py-1 text-center font-black text-amber-300"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.twoPointsMade}
                              onChange={e => handlePlayerFieldChange(idx, 'twoPointsMade', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-white"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.threePointsMade}
                              onChange={e => handlePlayerFieldChange(idx, 'threePointsMade', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-emerald-300"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.freeThrowsMade}
                              onChange={e => handlePlayerFieldChange(idx, 'freeThrowsMade', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-sky-300"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.totalRebounds}
                              onChange={e => handlePlayerFieldChange(idx, 'totalRebounds', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.assists}
                              onChange={e => handlePlayerFieldChange(idx, 'assists', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.steals}
                              onChange={e => handlePlayerFieldChange(idx, 'steals', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.turnovers}
                              onChange={e => handlePlayerFieldChange(idx, 'turnovers', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              value={p.blocks}
                              onChange={e => handlePlayerFieldChange(idx, 'blocks', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={5}
                              value={p.fouls}
                              onChange={e => handlePlayerFieldChange(idx, 'fouls', Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
                              className="w-10 bg-[#132a58] border border-rose-500/40 rounded px-1 py-1 text-center font-bold text-rose-300"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={60}
                              value={p.minutes}
                              onChange={e => handlePlayerFieldChange(idx, 'minutes', Math.max(0, Number(e.target.value) || 0))}
                              className="w-10 bg-[#132a58] border border-[#203a70] rounded px-1 py-1 text-center text-slate-300"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemovePlayer(idx)}
                              className="p-1 rounded bg-rose-950/60 hover:bg-rose-900 text-rose-300"
                              title="Quitar fila"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-[#0b1938] border-t border-[#203a70] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[#16356e] hover:bg-[#1e458e] text-slate-200 font-mono font-bold text-xs transition"
          >
            Cancelar
          </button>

          {draft && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveAndSync}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 active:scale-95 disabled:opacity-50 text-slate-950 font-mono font-black text-xs sm:text-sm flex items-center gap-2 shadow-lg transition"
            >
              {isSaving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Cloud className="w-4 h-4" />}
              <span>{isSaving ? 'Guardando y Subiendo a Nube...' : 'Guardar Partido en Equipo y Sincronizar'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
