import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Calendar, Eye, EyeOff } from 'lucide-react';
import { AgendamentoItem } from '../components/AgendamentoItem';
import { CalendarGrid } from '../components/CalendarGrid.tsx';
import { LoteAgendamentoModal } from '../components/LoteAgendamentoModal/LoteAgendamentoModal';
import { SkeletonCard } from '../components/SkeletonCard';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { createBrazilDate } from '../utils/dateTime';
import {
    cancelarAgendamento,
    concluirAgendamento,
    enviarLembreteAgendamento,
    listarAgendamentos,
    type AgendamentoLista,
} from '../services/agendamentos.service';
import {
    listarFilaEsperaOuVazia,
    type EntradaFilaEspera,
} from '../services/filaEspera.service';

const TIME_ZONE = 'America/Sao_Paulo';

function getDateKeyEmBrasilia(date: Date): string {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });

    return formatter.format(date);
}

function isMesmaDataEmBrasilia(
    isoDate: string,
    selectedDateKey: string,
): boolean {
    return getDateKeyEmBrasilia(new Date(isoDate)) === selectedDateKey;
}

function addDaysToDateKey(dateKey: string, days: number): string {
    const [year, month, day] = dateKey.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + days));

    const nextYear = date.getUTCFullYear();
    const nextMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
    const nextDay = String(date.getUTCDate()).padStart(2, '0');

    return `${nextYear}-${nextMonth}-${nextDay}`;
}

function filtrosDoDia(dataKey: string) {
    const [year, month, day] = dataKey.split('-').map(Number);
    const [nextYear, nextMonth, nextDay] = addDaysToDateKey(dataKey, 1)
        .split('-')
        .map(Number);

    return {
        de: createBrazilDate(year, month - 1, day, 0, 0).toISOString(),
        ate: createBrazilDate(
            nextYear,
            nextMonth - 1,
            nextDay,
            0,
            0,
        ).toISOString(),
    };
}

function formatarDataCompleta(dateKey: string): string {
    const [year, month, day] = dateKey.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

    const formatter = new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
    });

    const text = formatter.format(date);

    return text.charAt(0).toUpperCase() + text.slice(1);
}

function getHojeDateKey(): string {
    return getDateKeyEmBrasilia(new Date());
}

function isDateKeyValida(value: string | null): value is string {
    if (!value) {
        return false;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));

    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() + 1 === month &&
        date.getUTCDate() === day
    );
}

export function AgendamentosPage() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();

    const dataParam = searchParams.get('data');
    const dataInicial = isDateKeyValida(dataParam)
        ? dataParam
        : getHojeDateKey();

    const [agendamentos, setAgendamentos] = useState<AgendamentoLista[]>([]);
    const [fila, setFila] = useState<EntradaFilaEspera[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [agora, setAgora] = useState(() => Date.now());
    const [erro, setErro] = useState<string | null>(null);
    const [cancelandoId, setCancelandoId] = useState<string | null>(null);
    const [concluindoId, setConcluindoId] = useState<string | null>(null);
    const [enviandoLembreteId, setEnviandoLembreteId] = useState<string | null>(
        null,
    );
    const [dataSelecionadaKey, setDataSelecionadaKey] =
        useState<string>(dataInicial);
    const [calendarioAberto, setCalendarioAberto] = useState(false);
    const [loteModalAberto, setLoteModalAberto] = useState(false);
    const [valoresVisiveis, setValoresVisiveis] = useState(true);

    useEffect(() => {
        const timer = window.setInterval(() => setAgora(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        let isMounted = true;

        const carregarPorData = async () => {
            setLoading(true);
            setErro(null);

            try {
                const data = await listarAgendamentos(
                    filtrosDoDia(dataSelecionadaKey),
                );
                if (isMounted) {
                    setAgendamentos(data);
                }
            } catch (error) {
                if (!isMounted) {
                    return;
                }

                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível carregar os agendamentos.';
                setErro(message);
            } finally {
                if (isMounted) {
                    setLoading(false);
                }
            }
        };

        void carregarPorData();

        return () => {
            isMounted = false;
        };
    }, [dataSelecionadaKey]);

    useEffect(() => {
        let ativo = true;
        void listarFilaEsperaOuVazia().then((resultado) => {
            if (ativo) setFila(resultado);
        });
        return () => {
            ativo = false;
        };
    }, [dataSelecionadaKey]);

    const esperandoNoDia = fila.filter(
        (entrada) => entrada.data === dataSelecionadaKey,
    ).length;

    const dataSelecionadaLabel = useMemo(
        () => formatarDataCompleta(dataSelecionadaKey),
        [dataSelecionadaKey],
    );

    const agendamentosDoDia = useMemo(() => {
        return agendamentos
            .filter((item) =>
                isMesmaDataEmBrasilia(item.dataHoraInicio, dataSelecionadaKey),
            )
            .sort(
                (a, b) =>
                    new Date(a.dataHoraInicio).getTime() -
                    new Date(b.dataHoraInicio).getTime(),
            );
    }, [agendamentos, dataSelecionadaKey]);

    const handleCancelar = useCallback(
        async (
            id: string,
            notificarCliente: boolean,
            aplicarParaLote: boolean,
            oferecerFila: boolean,
        ) => {
            setCancelandoId(id);
            setErro(null);

            try {
                await cancelarAgendamento(id, {
                    notificarCliente,
                    aplicarParaLote,
                    ...(oferecerFila ? { oferecerFila: true } : {}),
                });
                const listaAtualizada = await listarAgendamentos(
                    filtrosDoDia(dataSelecionadaKey),
                );
                setAgendamentos(listaAtualizada);
            } catch (error) {
                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível cancelar o agendamento.';
                setErro(message);
            } finally {
                setCancelandoId(null);
            }
        },
        [dataSelecionadaKey],
    );

    const handleConcluir = useCallback(
        async (id: string, aplicarParaLote: boolean) => {
            setConcluindoId(id);
            setErro(null);

            try {
                await concluirAgendamento(id, aplicarParaLote);
                const listaAtualizada = await listarAgendamentos(
                    filtrosDoDia(dataSelecionadaKey),
                );
                setAgendamentos(listaAtualizada);
            } catch (error) {
                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível concluir o agendamento.';
                setErro(message);
            } finally {
                setConcluindoId(null);
            }
        },
        [dataSelecionadaKey],
    );

    const handleEnviarLembrete = useCallback(
        async (id: string) => {
            setEnviandoLembreteId(id);
            setErro(null);

            try {
                await enviarLembreteAgendamento(id);
                setAgendamentos(
                    await listarAgendamentos(filtrosDoDia(dataSelecionadaKey)),
                );
            } catch (error) {
                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível enviar o lembrete.';
                setErro(message);
                try {
                    setAgendamentos(
                        await listarAgendamentos(
                            filtrosDoDia(dataSelecionadaKey),
                        ),
                    );
                } catch {
                    // Mantém a falha principal visível se a atualização também falhar.
                }
            } finally {
                setEnviandoLembreteId(null);
            }
        },
        [dataSelecionadaKey],
    );

    // Recarrega sem skeleton para não desmontar o modal aberto no card.
    const handleNumeroAlterado = useCallback(() => {
        listarAgendamentos(filtrosDoDia(dataSelecionadaKey))
            .then(setAgendamentos)
            .catch(() => {
                setErro('Não foi possível atualizar a agenda.');
            });
    }, [dataSelecionadaKey]);

    const handleDiaAnterior = useCallback(() => {
        setDataSelecionadaKey((current) => addDaysToDateKey(current, -1));
    }, []);

    const handleProximoDia = useCallback(() => {
        setDataSelecionadaKey((current) => addDaysToDateKey(current, 1));
    }, []);

    const handleIrParaHoje = useCallback(() => {
        setDataSelecionadaKey(getHojeDateKey());
    }, []);

    const handleSelecionarData = useCallback((dateKey: string) => {
        setDataSelecionadaKey(dateKey);
        setCalendarioAberto(false);
    }, []);

    const handleEditar = useCallback(
        (id: string) => {
            navigate(`/editar/${id}`);
        },
        [navigate],
    );

    return (
        <main className="mx-auto min-h-screen w-full max-w-[600px] px-4 py-5 pb-20 sm:px-6 sm:py-6 sm:pb-24">
            <header className="mb-5 space-y-4">
                <div className="relative">
                    <div className="flex items-center justify-between gap-3">
                        <h1
                            className="text-[34px] font-bold leading-none text-[var(--color-gold)]"
                            style={{ fontFamily: 'var(--font-title)' }}
                        >
                            Agenda
                        </h1>

                        <div className="flex items-center gap-2">
                            <IconButton
                                ariaLabel={
                                    valoresVisiveis
                                        ? 'Ocultar valores da agenda'
                                        : 'Mostrar valores da agenda'
                                }
                                title={
                                    valoresVisiveis
                                        ? 'Ocultar valores da agenda'
                                        : 'Mostrar valores da agenda'
                                }
                                aria-pressed={valoresVisiveis}
                                onClick={() =>
                                    setValoresVisiveis((current) => !current)
                                }
                            >
                                {valoresVisiveis ? (
                                    <EyeOff
                                        aria-hidden="true"
                                        className="h-4 w-4"
                                    />
                                ) : (
                                    <Eye
                                        aria-hidden="true"
                                        className="h-4 w-4"
                                    />
                                )}
                            </IconButton>
                            <Button
                                variant="primary"
                                className="px-4 text-sm font-semibold"
                                onClick={() => navigate('/novo')}
                            >
                                Novo
                            </Button>
                            <Button
                                variant="ghost"
                                className="px-4 text-sm font-semibold"
                                onClick={() => setLoteModalAberto(true)}
                            >
                                Lote
                            </Button>
                        </div>
                    </div>

                    {calendarioAberto && (
                        <div className="absolute left-0 right-0 top-full z-20 mt-3">
                            <div className="rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 shadow-[0_18px_40px_rgba(0,0,0,0.42)]">
                                <CalendarGrid
                                    key={dataSelecionadaKey}
                                    valueKey={dataSelecionadaKey}
                                    onChange={handleSelecionarData}
                                    labels={{ title: 'Selecione uma data' }}
                                />
                            </div>
                        </div>
                    )}
                </div>

                <div className="rounded-[16px] border border-[var(--color-border)]/50 bg-[var(--color-surface-elevated)] p-4 shadow-[0_8px_24px_rgba(0,0,0,0.28)]">
                    <button
                        type="button"
                        onClick={() =>
                            setCalendarioAberto((current) => !current)
                        }
                        aria-label="Abrir calendário"
                        className="-my-3 flex w-full items-center gap-2.5 rounded-[8px] py-3 text-left text-sm font-semibold text-[var(--color-text-primary)] transition hover:text-[var(--color-gold)] focus:outline-none"
                    >
                        <Calendar className="h-5 w-5 shrink-0 text-[var(--color-gold)] transition-transform hover:scale-110" />
                        <span className="min-w-0 flex-1 truncate">
                            {dataSelecionadaLabel}
                        </span>
                    </button>

                    <div className="mt-3 grid grid-cols-[1fr_1.4fr_1fr] gap-2">
                        <button
                            type="button"
                            className="flex min-h-11 items-center justify-center rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] transition-all hover:border-[var(--color-gold)] hover:bg-[var(--color-surface-elevated)] hover:text-[var(--color-gold)] active:scale-95"
                            onClick={handleDiaAnterior}
                            aria-label="Dia anterior"
                        >
                            <ArrowLeft className="h-4 w-4 transition-transform hover:-translate-x-0.5" />
                        </button>
                        <button
                            type="button"
                            className="flex min-h-11 items-center justify-center rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] text-sm font-semibold text-[var(--color-text-primary)] transition-all hover:border-[var(--color-gold)] hover:bg-[var(--color-surface-elevated)] hover:text-[var(--color-gold)] active:scale-95"
                            onClick={handleIrParaHoje}
                        >
                            Hoje
                        </button>
                        <button
                            type="button"
                            className="flex min-h-11 items-center justify-center rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] transition-all hover:border-[var(--color-gold)] hover:bg-[var(--color-surface-elevated)] hover:text-[var(--color-gold)] active:scale-95"
                            onClick={handleProximoDia}
                            aria-label="Próximo dia"
                        >
                            <ArrowRight className="h-4 w-4 transition-transform hover:translate-x-0.5" />
                        </button>
                    </div>
                </div>
            </header>

            {loading && <SkeletonCard count={4} variant="agendamento" />}

            {erro && (
                <div className="mb-4 rounded-[12px] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-4 text-sm text-[var(--color-danger-text)]">
                    {erro}
                </div>
            )}

            {!loading && agendamentosDoDia.length === 0 && (
                <div className="rounded-[12px] bg-[var(--color-surface-elevated)] p-4 text-sm text-[var(--color-text-secondary)] shadow-[0_8px_24px_rgba(0,0,0,0.28)]">
                    Nenhum agendamento para a data selecionada.
                </div>
            )}

            {!loading && agendamentosDoDia.length > 0 && (
                <ul className="space-y-3">
                    {agendamentosDoDia.map((agendamento) => (
                        <AgendamentoItem
                            key={agendamento.id}
                            agendamento={agendamento}
                            onEditar={handleEditar}
                            onCancelar={handleCancelar}
                            esperandoNoDia={esperandoNoDia}
                            haFila={fila.length > 0}
                            cancelando={cancelandoId === agendamento.id}
                            onConcluir={handleConcluir}
                            concluindo={concluindoId === agendamento.id}
                            onEnviarLembrete={handleEnviarLembrete}
                            onNumeroAlterado={handleNumeroAlterado}
                            enviandoLembrete={
                                enviandoLembreteId === agendamento.id
                            }
                            agora={agora}
                            valorVisivel={valoresVisiveis}
                        />
                    ))}
                </ul>
            )}

            <LoteAgendamentoModal
                aberto={loteModalAberto}
                onFechar={() => setLoteModalAberto(false)}
                onSucesso={() => {
                    listarAgendamentos(filtrosDoDia(dataSelecionadaKey))
                        .then(setAgendamentos)
                        .catch(() => undefined);
                }}
            />
        </main>
    );
}
