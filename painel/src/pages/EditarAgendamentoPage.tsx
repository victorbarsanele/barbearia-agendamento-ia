import { Checkbox } from '../components/ui/Checkbox';
import { adicionalDisponivel } from '../utils/servicoAdicional';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import {
    ApiError,
    atualizarAgendamento,
    buscarAgendamentoPorId,
    desvincularPacoteAgendamento,
    vincularPacoteAgendamento,
    type Agendamento,
    type AtualizarAgendamentoPayload,
} from '../services/agendamentos.service';
import {
    listarPacotes,
    type PacoteCatalogo,
} from '../services/pacotes.service';
import {
    buscarPacoteAtivoDoCliente,
    type PacoteClienteAtivo,
} from '../services/pacoteCliente.service';
import {
    listarFilaEsperaOuVazia,
    type EntradaFilaEspera,
} from '../services/filaEspera.service';
import { listarServicos, type Servico } from '../services/servicos.service';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DateTimePicker } from '../components/DateTimePicker';
import { SelecaoPacoteCatalogo } from '../components/SelecaoPacoteCatalogo';
import { PageHeader } from '../components/ui/PageHeader';
import { getBrazilDateParts } from '../utils/dateTime';
import { buscarSaldoPorServico } from '../utils/pacoteCliente';
import {
    filtrarPacotesCatalogoPorServico,
    resolverPacoteCatalogoAposTrocaServico,
} from '../utils/pacoteCatalogo';
import {
    acumularPermissaoOverride,
    classificarErroOverride,
    MENSAGEM_LIMITE_ENCAIXE,
    permissaoOverrideJaConcedida,
    PERMISSOES_OVERRIDE_VAZIAS,
    montarPayloadReenvio,
    type ErroOverrideAgendamento,
    type PermissoesOverrideAgendamento,
} from '../utils/overrideAgendamento';
import {
    horarioAgendamentoAlterado,
    montarDataHoraInicioParaSalvar,
    type PartesHorarioAgendamento,
} from '../utils/horarioAgendamento.js';
import { horarioRepresentavelNoSeletor } from '../utils/timePicker.js';

const TIME_ZONE = 'America/Sao_Paulo';

type ErroComDialogoOverride = Exclude<
    ErroOverrideAgendamento,
    { tipo: 'LIMITE_ENCAIXE' }
>;

interface OverridePendenteEdicao {
    payload: AtualizarAgendamentoPayload;
    permissoes: PermissoesOverrideAgendamento;
    erro: ErroComDialogoOverride;
}
function toIsoWithBrasiliaOffset(data: string, hora: string): string {
    return `${data}T${hora}:00-03:00`;
}

function getDateTimePartsEmBrasilia(isoDate: string): {
    data: string;
    hora: string;
} {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(new Date(isoDate));

    const year = parts.find((part) => part.type === 'year')?.value ?? '1970';
    const month = parts.find((part) => part.type === 'month')?.value ?? '01';
    const day = parts.find((part) => part.type === 'day')?.value ?? '01';
    const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
    const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';

    return {
        data: `${year}-${month}-${day}`,
        hora: `${hour}:${minute}`,
    };
}

function formatarDataHoraEmBrasilia(isoDate: string): string {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(new Date(isoDate));
}

function formatarHorarioSelecionado(partes: PartesHorarioAgendamento): string {
    const [, mes = '', dia = ''] = partes.data.split('-');
    return `${dia}/${mes} às ${partes.hora}:${partes.minuto}`;
}

function formatarPreco(valor: string | null): string {
    if (valor === null) {
        return 'Consultar';
    }

    const numero = Number(valor);
    if (!Number.isFinite(numero)) {
        return 'Consultar';
    }

    return new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL',
    }).format(numero);
}

function mensagemErroAtualizarAgendamento(error: unknown): string {
    if (error instanceof ApiError && error.body?.code === 'PACOTE_ARQUIVADO') {
        return 'Este pacote foi arquivado e não está mais disponível. Escolha outro pacote.';
    }

    return error instanceof Error
        ? error.message
        : 'Não foi possível atualizar o agendamento.';
}

export function EditarAgendamentoPage() {
    const navigate = useNavigate();
    const { id = '' } = useParams<{ id: string }>();

    const [agendamento, setAgendamento] = useState<Agendamento | null>(null);
    const [servicos, setServicos] = useState<Servico[]>([]);

    const [servicoId, setServicoId] = useState('');
    const [comAdicional, setComAdicional] = useState(false);
    const [data, setData] = useState('');
    const [horaSelecionada, setHoraSelecionada] = useState('');
    const [minutoSelecionado, setMinutoSelecionado] = useState('');
    const [horarioOriginal, setHorarioOriginal] = useState<{
        dataHoraInicio: string;
        partes: PartesHorarioAgendamento;
    } | null>(null);
    const [notificarCliente, setNotificarCliente] = useState(false);
    const [fila, setFila] = useState<EntradaFilaEspera[]>([]);
    const [oferecerFila, setOferecerFila] = useState(false);

    const [pacoteAtivo, setPacoteAtivo] = useState<PacoteClienteAtivo | null>(
        null,
    );
    const [consultaPacoteAtivoConcluida, setConsultaPacoteAtivoConcluida] =
        useState(false);
    const [pacotesCatalogo, setPacotesCatalogo] = useState<PacoteCatalogo[]>(
        [],
    );
    const [pacoteCatalogoId, setPacoteCatalogoId] = useState('');
    const [catalogoCarregado, setCatalogoCarregado] = useState(false);
    const [erroCatalogo, setErroCatalogo] = useState<string | null>(null);
    const [tentativaCatalogo, setTentativaCatalogo] = useState(0);
    const [processandoPacote, setProcessandoPacote] = useState(false);
    const [erroPacote, setErroPacote] = useState<string | null>(null);

    const [loading, setLoading] = useState(true);
    const [submetendo, setSubmetendo] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [sucesso, setSucesso] = useState<string | null>(null);
    const [overridePendente, setOverridePendente] =
        useState<OverridePendenteEdicao | null>(null);

    const fieldClassName =
        'h-11 w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-secondary)] focus:border-[var(--color-gold)]';

    const redirectTimeoutRef = useRef<number | null>(null);
    const submitLatchRef = useRef(false);

    const dataHoraSelecionada = useMemo(
        () =>
            data && horaSelecionada && minutoSelecionado
                ? new Date(
                      `${data}T${horaSelecionada}:${minutoSelecionado}:00-03:00`,
                  )
                : null,
        [data, horaSelecionada, minutoSelecionado],
    );
    const hora = useMemo(() => {
        if (!horaSelecionada || !minutoSelecionado) {
            return '';
        }

        return `${horaSelecionada}:${minutoSelecionado}`;
    }, [horaSelecionada, minutoSelecionado]);
    const partesSelecionadas: PartesHorarioAgendamento = {
        data,
        hora: horaSelecionada,
        minuto: minutoSelecionado,
    };
    const horarioAlterado =
        horarioOriginal !== null &&
        horarioAgendamentoAlterado(horarioOriginal.partes, partesSelecionadas);
    const esperandoNoDia = fila.filter(
        (entrada) => entrada.data === horarioOriginal?.partes.data,
    ).length;
    const mostrarOfertaFila = horarioAlterado && esperandoNoDia > 0;

    useEffect(() => {
        let ativo = true;
        void listarFilaEsperaOuVazia().then((resultado) => {
            if (ativo) setFila(resultado);
        });
        return () => {
            ativo = false;
        };
    }, []);

    const horarioOriginalRepresentavel =
        horarioOriginal !== null &&
        horarioRepresentavelNoSeletor(
            horarioOriginal.partes.hora,
            horarioOriginal.partes.minuto,
        );

    useEffect(() => {
        return () => {
            if (redirectTimeoutRef.current !== null) {
                window.clearTimeout(redirectTimeoutRef.current);
            }
        };
    }, []);

    useEffect(() => {
        window.scrollTo(0, 0);
    }, [id]);

    useEffect(() => {
        let ativo = true;

        const carregarDados = async () => {
            if (!id) {
                if (ativo) {
                    setErro('ID do agendamento inválido.');
                    setLoading(false);
                }
                return;
            }

            setLoading(true);
            setErro(null);
            setSucesso(null);
            setConsultaPacoteAtivoConcluida(false);
            setPacoteAtivo(null);
            setPacotesCatalogo([]);
            setPacoteCatalogoId('');
            setCatalogoCarregado(false);
            setErroCatalogo(null);

            try {
                const [agendamentoResponse, servicosResponse] =
                    await Promise.all([
                        buscarAgendamentoPorId(id),
                        listarServicos(),
                    ]);

                if (!ativo) {
                    return;
                }

                const { data: dataInicial, hora: horaInicial } =
                    getDateTimePartsEmBrasilia(
                        agendamentoResponse.dataHoraInicio,
                    );

                setAgendamento(agendamentoResponse);
                setServicos(servicosResponse);
                setServicoId(agendamentoResponse.servico.id);
                setComAdicional(
                    Boolean(agendamentoResponse.servicoAdicionalId),
                );
                setData(dataInicial);
                const [horaOnly, minutoOnly] = horaInicial.split(':');
                setHoraSelecionada(horaOnly ?? '');
                setMinutoSelecionado(minutoOnly ?? '');
                setHorarioOriginal({
                    dataHoraInicio: agendamentoResponse.dataHoraInicio,
                    partes: {
                        data: dataInicial,
                        hora: horaOnly ?? '',
                        minuto: minutoOnly ?? '',
                    },
                });

                try {
                    const pacoteResponse = await buscarPacoteAtivoDoCliente(
                        agendamentoResponse.cliente.id,
                    );
                    if (ativo) {
                        setPacoteAtivo(pacoteResponse);
                        setConsultaPacoteAtivoConcluida(true);
                    }
                } catch {
                    if (ativo) {
                        setPacoteAtivo(null);
                        setConsultaPacoteAtivoConcluida(false);
                    }
                }
            } catch (error) {
                if (!ativo) {
                    return;
                }

                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível carregar o agendamento.';
                setErro(message);
            } finally {
                if (ativo) {
                    setLoading(false);
                }
            }
        };

        void carregarDados();

        return () => {
            ativo = false;
        };
    }, [id]);

    const adicional = adicionalDisponivel(servicos, servicoId);
    const adicionalMarcado = comAdicional ? adicional : null;
    const podeSalvar = useMemo(() => {
        return !!agendamento && !!servicoId && !!data && !!hora && !submetendo;
    }, [agendamento, servicoId, data, hora, submetendo]);

    const statusPermiteVinculo =
        !!agendamento &&
        agendamento.status !== 'CONCLUIDO' &&
        agendamento.status !== 'CANCELADO';

    const podeOferecerPacoteCatalogo =
        !!agendamento &&
        consultaPacoteAtivoConcluida &&
        statusPermiteVinculo &&
        !agendamento.pacoteClienteId &&
        !pacoteAtivo;

    const pacotesElegiveis = useMemo(
        () => filtrarPacotesCatalogoPorServico(pacotesCatalogo, servicoId),
        [pacotesCatalogo, servicoId],
    );
    const clienteId = agendamento?.cliente.id;
    const carregandoCatalogo =
        podeOferecerPacoteCatalogo && !catalogoCarregado && !erroCatalogo;

    useEffect(() => {
        if (!podeOferecerPacoteCatalogo || !clienteId) {
            return;
        }

        let ativo = true;

        void listarPacotes()
            .then((pacotes) => {
                if (ativo) {
                    setPacotesCatalogo(pacotes);
                }
            })
            .catch((error: unknown) => {
                if (ativo) {
                    setErroCatalogo(
                        error instanceof Error
                            ? error.message
                            : 'Não foi possível carregar os pacotes do catálogo.',
                    );
                }
            })
            .finally(() => {
                if (ativo) {
                    setCatalogoCarregado(true);
                }
            });

        return () => {
            ativo = false;
        };
    }, [clienteId, podeOferecerPacoteCatalogo, tentativaCatalogo]);

    const pacoteCompativelComServico = useMemo(() => {
        const saldo = buscarSaldoPorServico(pacoteAtivo, servicoId);
        return (
            pacoteAtivo?.status === 'ATIVO' &&
            saldo !== null &&
            saldo.quantidadeRestante > 0
        );
    }, [pacoteAtivo, servicoId]);

    const saldoServicoSelecionado = useMemo(
        () => buscarSaldoPorServico(pacoteAtivo, servicoId),
        [pacoteAtivo, servicoId],
    );

    const handleVincularPacote = async () => {
        if (!id || !pacoteAtivo) {
            return;
        }

        setProcessandoPacote(true);
        setErroPacote(null);

        try {
            const atualizado = await vincularPacoteAgendamento(
                id,
                pacoteAtivo.id,
            );
            setAgendamento(atualizado);
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : 'Não foi possível vincular o pacote.';
            setErroPacote(message);
        } finally {
            setProcessandoPacote(false);
        }
    };

    const handleDesvincularPacote = async () => {
        if (!id) {
            return;
        }

        setProcessandoPacote(true);
        setErroPacote(null);

        try {
            const atualizado = await desvincularPacoteAgendamento(id);
            setAgendamento(atualizado);
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : 'Não foi possível desvincular o pacote.';
            setErroPacote(message);
        } finally {
            setProcessandoPacote(false);
        }
    };

    const finalizarAtualizacao = async (
        payload: AtualizarAgendamentoPayload,
    ) => {
        if (payload.pacoteId) {
            const [agendamentoAtualizado, pacoteAtivoAtualizado] =
                await Promise.all([
                    buscarAgendamentoPorId(id),
                    buscarPacoteAtivoDoCliente(payload.clienteId),
                ]);
            setAgendamento(agendamentoAtualizado);
            setPacoteAtivo(pacoteAtivoAtualizado);
            setPacoteCatalogoId('');
            setSucesso('Agendamento atualizado com sucesso!');
            return;
        }

        setSucesso('Agendamento atualizado com sucesso! Redirecionando...');
        redirectTimeoutRef.current = window.setTimeout(() => {
            navigate('/');
        }, 1200);
    };

    const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submitLatchRef.current) {
            return;
        }
        submitLatchRef.current = true;

        try {
            if (!agendamento || !id) {
                setErro('Agendamento inválido para edição.');
                return;
            }

            if (!servicoId || !data || !hora) {
                setErro('Preencha serviço, data e hora para remarcar.');
                return;
            }

            const payload: AtualizarAgendamentoPayload = {
                clienteId: agendamento.cliente.id,
                servicoId,
                dataHoraInicio: horarioOriginal
                    ? montarDataHoraInicioParaSalvar(
                          horarioOriginal.dataHoraInicio,
                          horarioOriginal.partes,
                          partesSelecionadas,
                      )
                    : toIsoWithBrasiliaOffset(data, hora),
                status: agendamento.status,
                notificarCliente,
                ...(mostrarOfertaFila && oferecerFila
                    ? { oferecerFila: true }
                    : {}),
                // Sem caixa visível e sem trocar o serviço, o backend mantém o atual.
                ...(adicionalMarcado
                    ? { servicoAdicionalId: adicionalMarcado.id }
                    : agendamento.servicoAdicionalId &&
                        (adicional || servicoId !== agendamento.servico.id)
                      ? { servicoAdicionalId: null }
                      : {}),
                ...(podeOferecerPacoteCatalogo &&
                pacotesElegiveis.some(
                    (pacote) => pacote.id === pacoteCatalogoId,
                )
                    ? { pacoteId: pacoteCatalogoId }
                    : {}),
            };

            await enviarAtualizacao(payload);
        } finally {
            submitLatchRef.current = false;
        }
    };

    const enviarAtualizacao = async (
        payload: AtualizarAgendamentoPayload,
        permissoes: PermissoesOverrideAgendamento = PERMISSOES_OVERRIDE_VAZIAS,
    ) => {
        if (!id) {
            return;
        }

        setSubmetendo(true);
        setErro(null);
        setSucesso(null);
        try {
            await atualizarAgendamento(
                id,
                montarPayloadReenvio(payload, permissoes),
            );
            setOverridePendente(null);
            await finalizarAtualizacao(payload);
        } catch (error) {
            const erroOverride = classificarErroOverride(error);
            if (erroOverride?.tipo === 'LIMITE_ENCAIXE') {
                setOverridePendente(null);
                setErro(MENSAGEM_LIMITE_ENCAIXE);
                setSucesso(null);
                return;
            }
            if (erroOverride) {
                if (
                    permissaoOverrideJaConcedida(permissoes, erroOverride.tipo)
                ) {
                    setOverridePendente(null);
                    setErro(mensagemErroAtualizarAgendamento(error));
                    setSucesso(null);
                    return;
                }

                setOverridePendente({
                    payload,
                    permissoes,
                    erro: erroOverride,
                });
                return;
            }

            setOverridePendente(null);
            setErro(mensagemErroAtualizarAgendamento(error));
            setSucesso(null);
        } finally {
            setSubmetendo(false);
        }
    };

    const confirmarOverridePendente = async () => {
        if (!overridePendente || !id || submitLatchRef.current) {
            return;
        }

        submitLatchRef.current = true;
        const permissoes = acumularPermissaoOverride(
            overridePendente.permissoes,
            overridePendente.erro.tipo,
        );
        try {
            await enviarAtualizacao(overridePendente.payload, permissoes);
        } finally {
            submitLatchRef.current = false;
        }
    };

    return (
        <main className="mx-auto min-h-screen w-full max-w-[600px] bg-[var(--color-bg)] p-4 sm:p-6">
            <PageHeader title="Editar agendamento" backTo="/" />

            {loading && (
                <Card className="bg-[var(--color-surface-elevated)]">
                    <p className="text-sm text-[var(--color-text-secondary)]">
                        Carregando agendamento...
                    </p>
                </Card>
            )}

            {!loading && (
                <Card>
                    <form
                        onSubmit={(event) => {
                            void handleSubmit(event);
                        }}
                        className="space-y-5"
                    >
                        {agendamento && (
                            <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm">
                                <p className="font-semibold text-[var(--color-gold)]">
                                    Cliente: {agendamento.cliente.nome}
                                </p>
                                <p className="mt-1 text-[var(--color-text-secondary)]">
                                    Horario atual:{' '}
                                    {formatarDataHoraEmBrasilia(
                                        agendamento.dataHoraInicio,
                                    )}
                                </p>
                            </div>
                        )}

                        {agendamento &&
                            statusPermiteVinculo &&
                            (agendamento.pacoteClienteId || pacoteAtivo) && (
                                <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm">
                                    {agendamento.pacoteClienteId ? (
                                        <>
                                            <p className="font-semibold text-[var(--color-gold)]">
                                                Pacote vinculado a este
                                                agendamento
                                            </p>
                                            <p className="mt-1 text-[var(--color-text-secondary)]">
                                                {pacoteAtivo &&
                                                pacoteAtivo.id ===
                                                    agendamento.pacoteClienteId
                                                    ? `${pacoteAtivo.pacote.nome} — ${saldoServicoSelecionado?.quantidadeRestante ?? 0} de ${saldoServicoSelecionado?.quantidadeTotal ?? 0} usos de ${saldoServicoSelecionado?.servico.nome ?? 'serviço selecionado'}`
                                                    : 'O uso será debitado do pacote ao concluir o agendamento.'}
                                            </p>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                className="mt-2"
                                                disabled={processandoPacote}
                                                onClick={() => {
                                                    void handleDesvincularPacote();
                                                }}
                                            >
                                                {processandoPacote
                                                    ? 'Desvinculando...'
                                                    : 'Desvincular pacote deste agendamento'}
                                            </Button>
                                        </>
                                    ) : pacoteAtivo ? (
                                        <>
                                            <p className="font-semibold text-[var(--color-gold)]">
                                                Pacote ativo do cliente
                                            </p>
                                            <p className="mt-1 text-[var(--color-text-secondary)]">
                                                {pacoteAtivo.pacote.nome} —{' '}
                                                {saldoServicoSelecionado
                                                    ? `${saldoServicoSelecionado.quantidadeRestante} de ${saldoServicoSelecionado.quantidadeTotal} usos de ${saldoServicoSelecionado.servico.nome}`
                                                    : 'serviço não incluso'}
                                            </p>
                                            {pacoteCompativelComServico ? (
                                                <Button
                                                    type="button"
                                                    variant="primary"
                                                    className="mt-2"
                                                    disabled={processandoPacote}
                                                    onClick={() => {
                                                        void handleVincularPacote();
                                                    }}
                                                >
                                                    {processandoPacote
                                                        ? 'Vinculando...'
                                                        : 'Vincular pacote a este agendamento'}
                                                </Button>
                                            ) : (
                                                <p className="mt-2 text-[var(--color-text-secondary)]">
                                                    {!saldoServicoSelecionado ||
                                                    saldoServicoSelecionado.quantidadeRestante <=
                                                        0
                                                        ? 'Pacote esgotado.'
                                                        : 'O serviço selecionado não está incluso neste pacote.'}
                                                </p>
                                            )}
                                        </>
                                    ) : null}

                                    {erroPacote && (
                                        <p className="mt-2 text-[var(--color-danger)]">
                                            {erroPacote}
                                        </p>
                                    )}
                                </div>
                            )}

                        <div>
                            <label
                                htmlFor="servico"
                                className="mb-2 block text-sm font-medium text-[var(--color-text-secondary)]"
                            >
                                Serviço
                            </label>
                            <select
                                id="servico"
                                value={servicoId}
                                onChange={(event) => {
                                    setOverridePendente(null);
                                    const proximoServicoId = event.target.value;
                                    setServicoId(proximoServicoId);
                                    setPacoteCatalogoId((atual) =>
                                        resolverPacoteCatalogoAposTrocaServico(
                                            atual,
                                            filtrarPacotesCatalogoPorServico(
                                                pacotesCatalogo,
                                                proximoServicoId,
                                            ),
                                        ),
                                    );
                                }}
                                disabled={servicos.length === 0}
                                className={`${fieldClassName} disabled:cursor-not-allowed disabled:opacity-60`}
                            >
                                {servicos.length === 0 ? (
                                    <option value="">
                                        Sem serviços disponíveis
                                    </option>
                                ) : (
                                    servicos.map((servico) => (
                                        <option
                                            key={servico.id}
                                            value={servico.id}
                                        >
                                            {servico.nome} (
                                            {servico.duracaoMinutos} min) —{' '}
                                            {formatarPreco(servico.preco)}
                                        </option>
                                    ))
                                )}
                            </select>
                            {adicional && (
                                <div className="mt-3">
                                    <Checkbox
                                        checked={comAdicional}
                                        onChange={(marcado) => {
                                            setOverridePendente(null);
                                            setComAdicional(marcado);
                                        }}
                                    >
                                        Com {adicional.nome} (
                                        {formatarPreco(adicional.preco)})
                                    </Checkbox>
                                </div>
                            )}
                            {pacoteAtivo && (
                                <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
                                    {saldoServicoSelecionado
                                        ? `${saldoServicoSelecionado.quantidadeRestante} de ${saldoServicoSelecionado.quantidadeTotal} usos de ${saldoServicoSelecionado.servico.nome}`
                                        : 'Serviço selecionado não está incluso no pacote.'}
                                </p>
                            )}
                        </div>

                        {podeOferecerPacoteCatalogo && carregandoCatalogo && (
                            <p
                                className="text-sm text-[var(--color-text-secondary)]"
                                role="status"
                            >
                                Carregando pacotes...
                            </p>
                        )}

                        {podeOferecerPacoteCatalogo && erroCatalogo && (
                            <div
                                className="space-y-2 rounded-[8px] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]"
                                role="alert"
                            >
                                <p>{erroCatalogo}</p>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() => {
                                        setErroCatalogo(null);
                                        setCatalogoCarregado(false);
                                        setTentativaCatalogo(
                                            (atual) => atual + 1,
                                        );
                                    }}
                                >
                                    Tentar novamente
                                </Button>
                            </div>
                        )}

                        {podeOferecerPacoteCatalogo &&
                            pacotesElegiveis.length > 0 && (
                                <SelecaoPacoteCatalogo
                                    pacotes={pacotesElegiveis}
                                    value={pacoteCatalogoId}
                                    onChange={setPacoteCatalogoId}
                                />
                            )}

                        <div>
                            <label
                                htmlFor="data-hora"
                                className="mb-2 block text-sm font-medium text-[var(--color-text-secondary)]"
                            >
                                Data e hora
                            </label>
                            <DateTimePicker
                                value={dataHoraSelecionada}
                                onChange={(nextDate: Date) => {
                                    setOverridePendente(null);
                                    const parts = getBrazilDateParts(nextDate);

                                    setData(
                                        `${String(parts.year).padStart(4, '0')}-${String(parts.monthIndex + 1).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`,
                                    );
                                    setHoraSelecionada(parts.hour);
                                    setMinutoSelecionado(parts.minute);
                                }}
                                labels={{
                                    dateTitle: 'SELECIONE UMA NOVA DATA',
                                    timeTitle: 'SELECIONE UM NOVO HORÁRIO',
                                }}
                            />
                            {horarioOriginal && (
                                <div className="mt-2 space-y-1 text-sm">
                                    <p className="text-[var(--color-text-secondary)]">
                                        Atual:{' '}
                                        {formatarHorarioSelecionado(
                                            horarioOriginal.partes,
                                        )}
                                    </p>
                                    {horarioAlterado && (
                                        <p
                                            className="font-semibold text-[var(--color-gold)]"
                                            aria-live="polite"
                                        >
                                            Novo:{' '}
                                            {formatarHorarioSelecionado(
                                                partesSelecionadas,
                                            )}
                                        </p>
                                    )}
                                    {!horarioOriginalRepresentavel && (
                                        <p className="text-[var(--color-text-secondary)]">
                                            Horário atual fora das opções do
                                            seletor; será mantido se você não
                                            escolher outro.
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>

                        <label className="flex items-start gap-3 text-sm text-[var(--color-text-secondary)]">
                            <input
                                type="checkbox"
                                checked={notificarCliente}
                                onChange={(event) =>
                                    setNotificarCliente(event.target.checked)
                                }
                                className="peer sr-only"
                            />
                            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[var(--color-gold)]/30 bg-[var(--color-surface)] peer-checked:border-[var(--color-gold)] peer-checked:bg-[var(--color-gold)] peer-checked:[&>svg]:opacity-100">
                                <Check
                                    className="h-3 w-3 text-black opacity-0"
                                    strokeWidth={3}
                                />
                            </span>
                            <span>
                                Notificar cliente sobre a mudança via WhatsApp
                            </span>
                        </label>

                        {mostrarOfertaFila && (
                            <Checkbox
                                checked={oferecerFila}
                                onChange={setOferecerFila}
                            >
                                {`Oferecer o horário antigo à fila de espera (${esperandoNoDia})`}
                            </Checkbox>
                        )}

                        {erro && (
                            <div
                                className="rounded-md border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]"
                                role="alert"
                            >
                                {erro}
                            </div>
                        )}

                        {sucesso && (
                            <div className="rounded-md border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 p-3 text-sm text-[var(--color-success)]">
                                {sucesso}
                            </div>
                        )}

                        <Button
                            id="editar-agendamento-submit"
                            type="submit"
                            variant="primary"
                            fullWidth
                            disabled={!podeSalvar}
                            className="min-h-12"
                        >
                            {submetendo ? 'Salvando...' : 'Salvar alterações'}
                        </Button>
                    </form>
                </Card>
            )}
            <ConfirmDialog
                open={overridePendente !== null}
                alertDialog
                title={
                    overridePendente?.erro.tipo === 'CONFLITO_HORARIO'
                        ? 'Registrar como encaixe?'
                        : 'Encaixar fora do expediente?'
                }
                description={
                    overridePendente?.erro.tipo === 'CONFLITO_HORARIO'
                        ? 'Já existe um agendamento nesse horário. O limite é de dois atendimentos simultâneos.'
                        : 'O horário selecionado está fora da disponibilidade configurada:'
                }
                descriptionItems={
                    overridePendente?.erro.tipo === 'FORA_DO_EXPEDIENTE'
                        ? overridePendente.erro.motivos
                        : undefined
                }
                confirmText="Encaixar mesmo assim"
                loadingText={
                    overridePendente?.erro.tipo === 'CONFLITO_HORARIO'
                        ? 'Registrando...'
                        : 'Encaixando...'
                }
                confirmVariant="primary"
                cancelVariant="outline"
                restoreFocusId="editar-agendamento-submit"
                loading={submetendo}
                onConfirm={() => void confirmarOverridePendente()}
                onCancel={() => setOverridePendente(null)}
            />
        </main>
    );
}
