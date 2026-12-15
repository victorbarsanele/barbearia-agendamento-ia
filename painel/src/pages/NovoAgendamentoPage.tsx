import {
    adicionalDisponivel,
    nomeDoAtendimento,
    somarPrecos,
} from '../utils/servicoAdicional';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
    ApiError,
    criarAgendamento,
    type CriarAgendamentoBasePayload,
    type CriarAgendamentoPayload,
} from '../services/agendamentos.service';
import {
    buscarClientesPorNome,
    type Cliente,
} from '../services/clientes.service';
import {
    buscarPacoteAtivoDoCliente,
    type PacoteClienteAtivo,
} from '../services/pacoteCliente.service';
import { listarPacotes, type Pacote } from '../services/pacotes.service';
import { listarServicos, type Servico } from '../services/servicos.service';
import { useMinAntecedenciaMinutos } from '../hooks/useMinAntecedenciaMinutos';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/ui/PageHeader';
import { DateTimePicker } from '../components/DateTimePicker';
import { getBrazilDateKey, getBrazilDateParts } from '../utils/dateTime';
import { calcularPisoAntecedencia } from '../utils/antecedenciaAgendamento';
import { getAgendaUrlForAgendamento } from '../utils/agendamentoNavigation';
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
    buscarSaldoPorServico,
    filtrarServicosPorPacoteAtivo,
} from '../utils/pacoteCliente';
import {
    filtrarServicosPorPacoteCatalogo,
    formatarLinhaPrecoPacote,
    formatarPreco,
    montarPayloadAgendamento,
    resolverServicoAposTrocaCliente,
    resolverServicoAposTrocaPacote,
} from '../utils/pacoteCatalogo';

const DEBOUNCE_MS = 300;
const RETROATIVO_MAX_DIAS = 90; // Keep aligned with backend RETROATIVO_MAX_DIAS.

type ErroComDialogoOverride = Exclude<
    ErroOverrideAgendamento,
    { tipo: 'LIMITE_ENCAIXE' }
>;

interface OverridePendenteCriacao {
    payload: CriarAgendamentoPayload;
    permissoes: PermissoesOverrideAgendamento;
    erro: ErroComDialogoOverride;
}
const TIME_ZONE = 'America/Sao_Paulo';
const MENSAGEM_PACOTE_ATIVO_DIVERGENTE =
    'Cliente já possui pacote ativo diferente do pacote selecionado.';

type ResultadoConsultaPacoteAtivo =
    | {
          clienteId: string;
          tentativa: number;
          status: 'sucesso';
          pacote: PacoteClienteAtivo | null;
      }
    | {
          clienteId: string;
          tentativa: number;
          status: 'erro';
          mensagem: string;
      };

type ResultadoCatalogo =
    | {
          clienteId: string;
          tentativa: number;
          status: 'sucesso';
          pacotes: Pacote[];
      }
    | {
          clienteId: string;
          tentativa: number;
          status: 'erro';
          mensagem: string;
      };

function toIsoWithBrasiliaOffset(data: string, hora: string): string {
    return `${data}T${hora}:00-03:00`;
}

function subtrairDiasDaData(data: string, dias: number): string {
    const [ano, mes, dia] = data.split('-').map(Number);
    const resultado = new Date(Date.UTC(ano, mes - 1, dia));
    resultado.setUTCDate(resultado.getUTCDate() - dias);

    return `${String(resultado.getUTCFullYear()).padStart(4, '0')}-${String(
        resultado.getUTCMonth() + 1,
    ).padStart(2, '0')}-${String(resultado.getUTCDate()).padStart(2, '0')}`;
}

function calcularDataHoraNoPassado(data: string, hora: string): boolean {
    if (!data || !hora) {
        return false;
    }

    const timestamp = new Date(toIsoWithBrasiliaOffset(data, hora)).getTime();
    if (Number.isNaN(timestamp)) {
        return false;
    }

    return timestamp < Date.now();
}

function formatarDataHoraResumo(data: string, hora: string): string {
    const [ano = '', mes = '', dia = ''] = data.split('-');
    return `${dia.padStart(2, '0')}/${mes.padStart(2, '0')}/${ano} às ${hora}`;
}

function formatarDataHoraCompleta(data: string, hora: string): string {
    const dataHora = new Date(toIsoWithBrasiliaOffset(data, hora));
    const dataFormatada = new Intl.DateTimeFormat('pt-BR', {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        timeZone: TIME_ZONE,
    }).format(dataHora);

    return `${dataFormatada} às ${hora}`;
}

function obterMensagemErroRetroativo(error: unknown): string | null {
    if (!(error instanceof ApiError)) {
        return null;
    }

    if (error.body?.code === 'RETROATIVO_FORA_DO_LIMITE') {
        const limiteDias =
            typeof error.body.limiteDias === 'number'
                ? error.body.limiteDias
                : RETROATIVO_MAX_DIAS;
        return `O registro retroativo ultrapassa o limite de ${limiteDias} dias. Escolha uma data mais recente.`;
    }

    if (error.body?.code === 'RETROATIVO_NAO_PERMITE_VENDA_PACOTE') {
        return 'Venda de pacote do catálogo não está disponível em data passada. Selecione um pacote ativo ou deixe sem pacote.';
    }

    return null;
}

export function NovoAgendamentoPage() {
    const navigate = useNavigate();
    const minAntecedenciaMinutos = useMinAntecedenciaMinutos();

    const [queryCliente, setQueryCliente] = useState('');
    const [clienteSelecionado, setClienteSelecionado] =
        useState<Cliente | null>(null);
    const [clientesSugeridos, setClientesSugeridos] = useState<Cliente[]>([]);
    const [buscandoClientes, setBuscandoClientes] = useState(false);

    const [servicos, setServicos] = useState<Servico[]>([]);
    const [servicoId, setServicoId] = useState('');
    const [comAdicional, setComAdicional] = useState(false);

    const [resultadoConsultaPacoteAtivo, setResultadoConsultaPacoteAtivo] =
        useState<ResultadoConsultaPacoteAtivo | null>(null);
    const [tentativaConsultaPacoteAtivo, setTentativaConsultaPacoteAtivo] =
        useState(0);
    const [usarPacoteAtivo, setUsarPacoteAtivo] = useState(false);
    const [pacoteCatalogoId, setPacoteCatalogoId] = useState('');
    const [resultadoCatalogo, setResultadoCatalogo] =
        useState<ResultadoCatalogo | null>(null);
    const [tentativaCatalogo, setTentativaCatalogo] = useState(0);

    const [data, setData] = useState('');
    const [horaSelecionada, setHoraSelecionada] = useState('');
    const [minutoSelecionado, setMinutoSelecionado] = useState('');
    const [agora, setAgora] = useState(() => new Date().getTime());
    const [avisoCatalogoRetroativo, setAvisoCatalogoRetroativo] =
        useState(false);

    const [loadingServicos, setLoadingServicos] = useState(true);
    const [submetendo, setSubmetendo] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [sucesso, setSucesso] = useState<string | null>(null);
    const [retroativoPendente, setRetroativoPendente] = useState<{
        payload: CriarAgendamentoPayload;
        pacoteSeraConcluido: boolean;
    } | null>(null);
    const [overridePendente, setOverridePendente] =
        useState<OverridePendenteCriacao | null>(null);
    const submitLatchRef = useRef(false);

    const clienteIdSelecionado = clienteSelecionado?.id ?? null;
    const resultadoConsultaPacoteAtivoAtual =
        resultadoConsultaPacoteAtivo?.clienteId === clienteIdSelecionado &&
        resultadoConsultaPacoteAtivo.tentativa === tentativaConsultaPacoteAtivo
            ? resultadoConsultaPacoteAtivo
            : null;
    const carregandoPacoteAtivo =
        !!clienteIdSelecionado && !resultadoConsultaPacoteAtivoAtual;
    const consultaPacoteAtivoConcluida =
        !!clienteIdSelecionado && !!resultadoConsultaPacoteAtivoAtual;
    const erroConsultaPacoteAtivo =
        resultadoConsultaPacoteAtivoAtual?.status === 'erro'
            ? resultadoConsultaPacoteAtivoAtual.mensagem
            : null;
    const pacoteAtivoDoCliente =
        resultadoConsultaPacoteAtivoAtual?.status === 'sucesso'
            ? resultadoConsultaPacoteAtivoAtual.pacote
            : null;
    const resultadoCatalogoAtual =
        resultadoCatalogo?.clienteId === clienteIdSelecionado &&
        resultadoCatalogo.tentativa === tentativaCatalogo
            ? resultadoCatalogo
            : null;
    const carregandoPacotesCatalogo =
        consultaPacoteAtivoConcluida &&
        !erroConsultaPacoteAtivo &&
        !pacoteAtivoDoCliente &&
        !resultadoCatalogoAtual;
    const erroPacotesCatalogo =
        carregandoPacotesCatalogo === false &&
        resultadoCatalogoAtual?.status === 'erro'
            ? resultadoCatalogoAtual.mensagem
            : null;
    const pacotesCatalogo =
        resultadoCatalogoAtual?.status === 'sucesso'
            ? resultadoCatalogoAtual.pacotes
            : [];

    const fieldClassName =
        'h-11 w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none transition placeholder:text-[var(--color-text-secondary)] focus:border-[var(--color-gold)]';

    const redirectTimeoutRef = useRef<number | null>(null);
    const hoje = useMemo(() => getBrazilDateKey(new Date(agora)), [agora]);
    const minData = useMemo(
        () => subtrairDiasDaData(hoje, RETROATIVO_MAX_DIAS),
        [hoje],
    );
    const minDataDate = useMemo(
        () => new Date(`${minData}T12:00:00-03:00`),
        [minData],
    );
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
    const dataHoraNoPassado = Boolean(
        data &&
        hora &&
        new Date(toIsoWithBrasiliaOffset(data, hora)).getTime() < agora,
    );
    const registroRetroativo = dataHoraNoPassado;
    const minDateTime = useMemo(
        () =>
            data === hoje
                ? calcularPisoAntecedencia(agora, minAntecedenciaMinutos)
                : undefined,
        [agora, data, hoje, minAntecedenciaMinutos],
    );

    useEffect(() => {
        const timerId = window.setInterval(() => {
            setAgora(new Date().getTime());
        }, 30_000);

        return () => window.clearInterval(timerId);
    }, []);

    useEffect(() => {
        let ativo = true;

        const carregarServicos = async () => {
            try {
                const lista = await listarServicos();
                if (!ativo) {
                    return;
                }

                setServicos(lista);
                if (lista.length > 0) {
                    setServicoId(lista[0].id);
                }
            } catch (error) {
                if (!ativo) {
                    return;
                }

                const message =
                    error instanceof Error
                        ? error.message
                        : 'Não foi possível carregar os serviços.';
                setErro(message);
            } finally {
                if (ativo) {
                    setLoadingServicos(false);
                }
            }
        };

        void carregarServicos();

        return () => {
            ativo = false;
        };
    }, []);

    useEffect(() => {
        const termo = queryCliente.trim().toLowerCase();
        let ativo = true;

        if (!termo) {
            return;
        }

        const timeoutId = window.setTimeout(() => {
            const buscar = async () => {
                setBuscandoClientes(true);

                try {
                    const lista = await buscarClientesPorNome(termo);
                    if (!ativo) {
                        return;
                    }

                    setClientesSugeridos(lista);
                } catch (error) {
                    if (!ativo) {
                        return;
                    }

                    const message =
                        error instanceof Error
                            ? error.message
                            : 'Não foi possível buscar clientes.';
                    setErro(message);
                    setClientesSugeridos([]);
                } finally {
                    if (ativo) {
                        setBuscandoClientes(false);
                    }
                }
            };

            void buscar();
        }, DEBOUNCE_MS);

        return () => {
            ativo = false;
            window.clearTimeout(timeoutId);
        };
    }, [queryCliente]);

    useEffect(() => {
        return () => {
            if (redirectTimeoutRef.current !== null) {
                window.clearTimeout(redirectTimeoutRef.current);
            }
        };
    }, []);

    useEffect(() => {
        const clienteId = clienteSelecionado?.id;
        if (!clienteId) {
            return;
        }

        let ativo = true;

        const carregarPacoteAtivo = async () => {
            try {
                const pacote = await buscarPacoteAtivoDoCliente(clienteId);
                if (ativo) {
                    setResultadoConsultaPacoteAtivo({
                        clienteId,
                        tentativa: tentativaConsultaPacoteAtivo,
                        status: 'sucesso',
                        pacote,
                    });
                }
            } catch (error) {
                if (ativo) {
                    setResultadoConsultaPacoteAtivo({
                        clienteId,
                        tentativa: tentativaConsultaPacoteAtivo,
                        status: 'erro',
                        mensagem:
                            error instanceof Error
                                ? error.message
                                : 'Não foi possível consultar o pacote ativo.',
                    });
                }
            }
        };

        void carregarPacoteAtivo();

        return () => {
            ativo = false;
        };
    }, [clienteSelecionado?.id, tentativaConsultaPacoteAtivo]);

    useEffect(() => {
        const clienteId = clienteIdSelecionado;
        if (
            !clienteId ||
            !consultaPacoteAtivoConcluida ||
            erroConsultaPacoteAtivo ||
            pacoteAtivoDoCliente
        ) {
            return;
        }

        if (
            resultadoCatalogoAtual?.clienteId === clienteId &&
            resultadoCatalogoAtual.tentativa === tentativaCatalogo
        ) {
            return;
        }

        let ativo = true;

        const carregarPacotes = async () => {
            try {
                const lista = await listarPacotes();
                if (ativo) {
                    setResultadoCatalogo({
                        clienteId,
                        tentativa: tentativaCatalogo,
                        status: 'sucesso',
                        pacotes: lista,
                    });
                }
            } catch (error) {
                if (ativo) {
                    setResultadoCatalogo({
                        clienteId,
                        tentativa: tentativaCatalogo,
                        status: 'erro',
                        mensagem:
                            error instanceof Error
                                ? error.message
                                : 'Não foi possível carregar os pacotes.',
                    });
                }
            }
        };

        void carregarPacotes();

        return () => {
            ativo = false;
        };
    }, [
        clienteIdSelecionado,
        consultaPacoteAtivoConcluida,
        erroConsultaPacoteAtivo,
        pacoteAtivoDoCliente,
        resultadoCatalogoAtual,
        tentativaCatalogo,
    ]);
    const pacoteCatalogoSelecionado = pacotesCatalogo.find(
        (pacote) => pacote.id === pacoteCatalogoId,
    );

    const servicosDisponiveis = useMemo(() => {
        if (usarPacoteAtivo) {
            return filtrarServicosPorPacoteAtivo(
                servicos,
                pacoteAtivoDoCliente,
                true,
            );
        }

        return filtrarServicosPorPacoteCatalogo(
            servicos,
            pacoteCatalogoSelecionado ?? null,
        );
    }, [
        pacoteAtivoDoCliente,
        pacoteCatalogoSelecionado,
        servicos,
        usarPacoteAtivo,
    ]);

    const saldoServicoSelecionado = useMemo(
        () => buscarSaldoPorServico(pacoteAtivoDoCliente, servicoId),
        [pacoteAtivoDoCliente, servicoId],
    );
    const servicoSelecionado = servicosDisponiveis.find(
        (servico) => servico.id === servicoId,
    );
    const adicional = adicionalDisponivel(servicos, servicoId);
    const adicionalMarcado = comAdicional ? adicional : null;
    const podeEnviar = useMemo(() => {
        return (
            !!clienteSelecionado?.id &&
            !!servicoId &&
            !!data &&
            !!hora &&
            (!registroRetroativo || !pacoteCatalogoSelecionado) &&
            (!usarPacoteAtivo ||
                (saldoServicoSelecionado !== null &&
                    saldoServicoSelecionado.quantidadeRestante > 0)) &&
            !submetendo &&
            !loadingServicos
        );
    }, [
        clienteSelecionado?.id,
        data,
        hora,
        loadingServicos,
        pacoteCatalogoSelecionado,
        registroRetroativo,
        saldoServicoSelecionado,
        servicoId,
        submetendo,
        usarPacoteAtivo,
    ]);

    const handleSelecionarCliente = (cliente: Cliente) => {
        setOverridePendente(null);
        if (clienteSelecionado?.id !== cliente.id) {
            setPacoteCatalogoId('');
            setUsarPacoteAtivo(false);
            setServicoId(resolverServicoAposTrocaCliente());
        }
        setClienteSelecionado(cliente);
        setQueryCliente(cliente.nome);
        setClientesSugeridos([]);
        setErro(null);
        setSucesso(null);
    };

    const handleChangeCliente = (value: string) => {
        setOverridePendente(null);
        setQueryCliente(value);
        setErro(null);
        setSucesso(null);

        if (!value.trim()) {
            setClientesSugeridos([]);
            setBuscandoClientes(false);
        }

        if (clienteSelecionado && clienteSelecionado.nome !== value) {
            setClienteSelecionado(null);
            setPacoteCatalogoId('');
            setUsarPacoteAtivo(false);
            setServicoId(resolverServicoAposTrocaCliente());
        }
    };

    const limparClienteSelecionado = () => {
        setOverridePendente(null);
        setClienteSelecionado(null);
        setPacoteCatalogoId('');
        setUsarPacoteAtivo(false);
        setServicoId(resolverServicoAposTrocaCliente());
        setQueryCliente('');
        setClientesSugeridos([]);
        setBuscandoClientes(false);
        setErro(null);
        setSucesso(null);
    };

    const handlePacoteCatalogoChange = (pacoteId: string) => {
        setOverridePendente(null);
        if (registroRetroativo && pacoteId) {
            setErro(
                'Venda de pacote do catálogo não está disponível em data passada.',
            );
            return;
        }
        const pacote = pacotesCatalogo.find((item) => item.id === pacoteId);
        const servicosDoPacote = filtrarServicosPorPacoteCatalogo(
            servicos,
            pacote ?? null,
        );

        setPacoteCatalogoId(pacoteId);
        setServicoId(
            resolverServicoAposTrocaPacote(servicoId, servicosDoPacote),
        );
        setErro(null);
        setSucesso(null);
        setAvisoCatalogoRetroativo(false);
    };

    const handleUsarPacoteAtivoChange = (checked: boolean) => {
        setOverridePendente(null);
        setUsarPacoteAtivo(checked);
        if (checked) {
            setPacoteCatalogoId('');
        }

        const servicosDisponiveisAposTroca = checked
            ? filtrarServicosPorPacoteAtivo(
                  servicos,
                  pacoteAtivoDoCliente,
                  true,
              )
            : servicos;
        setServicoId(
            resolverServicoAposTrocaPacote(
                servicoId,
                servicosDisponiveisAposTroca,
            ),
        );
    };

    const handleChangeDataHora = (nextDate: Date) => {
        setOverridePendente(null);
        const parts = getBrazilDateParts(nextDate);
        const nextData = `${String(parts.year).padStart(4, '0')}-${String(
            parts.monthIndex + 1,
        ).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
        const nextRegistroRetroativo = nextDate.getTime() < Date.now();

        setData(nextData);
        setHoraSelecionada(parts.hour);
        setMinutoSelecionado(parts.minute);

        if (nextRegistroRetroativo && pacoteCatalogoId) {
            setPacoteCatalogoId('');
            setAvisoCatalogoRetroativo(true);
        } else if (!nextRegistroRetroativo) {
            setAvisoCatalogoRetroativo(false);
        }
        setErro(null);
        setSucesso(null);
    };

    const enviarAgendamento = async (
        payload: CriarAgendamentoPayload,
        permissoes: PermissoesOverrideAgendamento = PERMISSOES_OVERRIDE_VAZIAS,
    ) => {
        setSubmetendo(true);
        setErro(null);
        setSucesso(null);
        try {
            await criarAgendamento(montarPayloadReenvio(payload, permissoes));
            setOverridePendente(null);
            setSucesso('Agendamento criado com sucesso! Redirecionando...');
            redirectTimeoutRef.current = window.setTimeout(() => {
                navigate(getAgendaUrlForAgendamento(payload.dataHoraInicio));
            }, 1200);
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
                    setErro(
                        error instanceof Error
                            ? error.message
                            : 'Não foi possível criar o agendamento.',
                    );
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
            if (
                error instanceof ApiError &&
                error.status === 409 &&
                error.body?.code === 'PACOTE_ARQUIVADO' &&
                pacoteCatalogoSelecionado
            ) {
                setPacoteCatalogoId('');
                setErro(
                    'Este pacote foi arquivado e não está mais disponível. Escolha outro pacote.',
                );
                setSucesso(null);
                setTentativaCatalogo((atual) => atual + 1);
                return;
            }

            if (
                error instanceof ApiError &&
                error.status === 409 &&
                error.message === MENSAGEM_PACOTE_ATIVO_DIVERGENTE &&
                pacoteCatalogoSelecionado
            ) {
                setPacoteCatalogoId('');
                setUsarPacoteAtivo(false);
                setServicoId((atual) =>
                    resolverServicoAposTrocaPacote(atual, servicos),
                );
                setErro(
                    'Este cliente agora possui outro pacote ativo. Consultamos novamente; escolha como deseja vincular o agendamento.',
                );
                setSucesso(null);
                setTentativaConsultaPacoteAtivo((atual) => atual + 1);
                return;
            }

            const mensagemRetroativa = obterMensagemErroRetroativo(error);
            const message =
                mensagemRetroativa ??
                (error instanceof Error
                    ? error.message
                    : 'Não foi possível criar o agendamento.');
            setErro(message);
            setSucesso(null);
        } finally {
            setSubmetendo(false);
        }
    };

    const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submitLatchRef.current) {
            return;
        }
        submitLatchRef.current = true;

        try {
            if (!clienteSelecionado?.id) {
                setErro('Selecione um cliente da lista de sugestões.');
                return;
            }

            if (!servicoId || !data || !hora) {
                setErro('Preencha todos os campos obrigatórios.');
                return;
            }

            if (
                usarPacoteAtivo &&
                (!saldoServicoSelecionado ||
                    saldoServicoSelecionado.quantidadeRestante <= 0)
            ) {
                setErro('Serviço selecionado não possui saldo no pacote.');
                return;
            }

            const retroativo = calcularDataHoraNoPassado(data, hora);
            if (retroativo && pacoteCatalogoSelecionado) {
                setPacoteCatalogoId('');
                setAvisoCatalogoRetroativo(true);
                setErro(
                    'Venda de pacote do catálogo não está disponível em data passada.',
                );
                return;
            }

            const payloadBase: CriarAgendamentoBasePayload = {
                clienteId: clienteSelecionado.id,
                servicoId,
                ...(adicionalMarcado
                    ? { servicoAdicionalId: adicionalMarcado.id }
                    : {}),
                dataHoraInicio: toIsoWithBrasiliaOffset(data, hora),
                ...(retroativo ? { registroRetroativo: true } : {}),
            };
            const payload: CriarAgendamentoPayload = montarPayloadAgendamento(
                payloadBase,
                usarPacoteAtivo && pacoteAtivoDoCliente
                    ? {
                          tipo: 'ativo',
                          pacoteClienteId: pacoteAtivoDoCliente.id,
                      }
                    : pacoteCatalogoSelecionado
                      ? {
                            tipo: 'catalogo',
                            pacoteId: pacoteCatalogoSelecionado.id,
                        }
                      : { tipo: 'nenhum' },
            );

            if (retroativo) {
                const pacoteSeraConcluido = Boolean(
                    usarPacoteAtivo &&
                    servicoSelecionado &&
                    dataHoraSelecionada &&
                    dataHoraSelecionada.getTime() +
                        servicoSelecionado.duracaoMinutos * 60_000 <=
                        Date.now(),
                );
                setRetroativoPendente({ payload, pacoteSeraConcluido });
                return;
            }

            await enviarAgendamento(payload);
        } finally {
            submitLatchRef.current = false;
        }
    };

    const confirmarRegistroRetroativo = async () => {
        if (!retroativoPendente || submitLatchRef.current) {
            return;
        }

        submitLatchRef.current = true;
        const payload = retroativoPendente.payload;
        setRetroativoPendente(null);
        try {
            await enviarAgendamento(payload);
        } finally {
            submitLatchRef.current = false;
        }
    };

    const confirmarOverridePendente = async () => {
        if (!overridePendente || submitLatchRef.current) {
            return;
        }

        submitLatchRef.current = true;
        const permissoes = acumularPermissaoOverride(
            overridePendente.permissoes,
            overridePendente.erro.tipo,
        );
        try {
            await enviarAgendamento(overridePendente.payload, permissoes);
        } finally {
            submitLatchRef.current = false;
        }
    };

    return (
        <main className="mx-auto min-h-screen w-full max-w-[600px] bg-[var(--color-bg)] p-4 sm:p-6">
            <PageHeader title="Novo agendamento" backTo="/" />

            <Card className="bg-[var(--color-surface-elevated)]">
                <form
                    onSubmit={(event) => {
                        void handleSubmit(event);
                    }}
                    className="space-y-5"
                >
                    <div>
                        <label
                            htmlFor="cliente"
                            className="mb-2 block text-sm font-medium text-[var(--color-text-secondary)]"
                        >
                            Buscar cliente
                        </label>
                        <input
                            id="cliente"
                            type="text"
                            value={queryCliente}
                            onChange={(event) =>
                                handleChangeCliente(event.target.value)
                            }
                            placeholder="Digite o nome do cliente"
                            autoComplete="off"
                            className={fieldClassName}
                        />

                        {buscandoClientes && (
                            <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
                                Buscando clientes...
                            </p>
                        )}

                        {clienteSelecionado && (
                            <div className="mt-3 flex items-center justify-between gap-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                                <div className="min-w-0">
                                    <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                                        Cliente selecionado
                                    </p>
                                    <p className="truncate text-sm font-semibold text-[var(--color-gold)]">
                                        {clienteSelecionado.nome}
                                    </p>
                                    <p className="truncate text-sm text-[var(--color-text-secondary)]">
                                        {clienteSelecionado.telefone}
                                    </p>
                                </div>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={limparClienteSelecionado}
                                    className="shrink-0 px-2.5 text-sm"
                                >
                                    Trocar
                                </Button>
                            </div>
                        )}

                        {clienteSelecionado &&
                            !consultaPacoteAtivoConcluida && (
                                <p
                                    className="mt-3 text-sm text-[var(--color-text-secondary)]"
                                    role="status"
                                >
                                    Verificando pacote ativo...
                                </p>
                            )}

                        {clienteSelecionado &&
                            consultaPacoteAtivoConcluida &&
                            erroConsultaPacoteAtivo && (
                                <div
                                    className="mt-3 space-y-2 rounded-[8px] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]"
                                    role="alert"
                                >
                                    <p>
                                        Não foi possível verificar o pacote
                                        ativo: {erroConsultaPacoteAtivo}
                                    </p>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        onClick={() =>
                                            setTentativaConsultaPacoteAtivo(
                                                (atual) => atual + 1,
                                            )
                                        }
                                    >
                                        Tentar novamente
                                    </Button>
                                </div>
                            )}

                        {clienteSelecionado &&
                            consultaPacoteAtivoConcluida &&
                            !erroConsultaPacoteAtivo &&
                            !pacoteAtivoDoCliente && (
                                <div className="mt-3 space-y-2">
                                    <label
                                        htmlFor="pacote-catalogo"
                                        className="block text-sm font-medium text-[var(--color-text-secondary)]"
                                    >
                                        Pacote do catálogo (opcional)
                                    </label>
                                    {carregandoPacotesCatalogo ? (
                                        <p
                                            className="text-sm text-[var(--color-text-secondary)]"
                                            role="status"
                                        >
                                            Carregando pacotes...
                                        </p>
                                    ) : erroPacotesCatalogo ? (
                                        <div
                                            className="space-y-2 rounded-[8px] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]"
                                            role="alert"
                                        >
                                            <p>{erroPacotesCatalogo}</p>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                onClick={() =>
                                                    setTentativaCatalogo(
                                                        (atual) => atual + 1,
                                                    )
                                                }
                                            >
                                                Tentar novamente
                                            </Button>
                                        </div>
                                    ) : (
                                        <>
                                            <select
                                                id="pacote-catalogo"
                                                value={pacoteCatalogoId}
                                                onChange={(event) =>
                                                    handlePacoteCatalogoChange(
                                                        event.target.value,
                                                    )
                                                }
                                                disabled={loadingServicos}
                                                title={
                                                    registroRetroativo
                                                        ? 'Venda de pacote não está disponível em data passada.'
                                                        : undefined
                                                }
                                                className={fieldClassName}
                                            >
                                                <option value="">
                                                    Sem pacote
                                                </option>
                                                {pacotesCatalogo.map(
                                                    (pacote) => (
                                                        <option
                                                            key={pacote.id}
                                                            value={pacote.id}
                                                            disabled={
                                                                registroRetroativo
                                                            }
                                                        >
                                                            {pacote.nome}
                                                        </option>
                                                    ),
                                                )}
                                            </select>
                                            {registroRetroativo && (
                                                <p
                                                    className="text-sm text-[var(--color-text-secondary)]"
                                                    role="status"
                                                >
                                                    Venda de pacote não está
                                                    disponível em data passada.
                                                    {avisoCatalogoRetroativo &&
                                                        ' A seleção anterior foi removida.'}
                                                </p>
                                            )}
                                            {pacoteCatalogoSelecionado && (
                                                <p className="text-sm font-semibold text-[var(--color-gold)]">
                                                    {formatarLinhaPrecoPacote(
                                                        pacoteCatalogoSelecionado.preco,
                                                    )}
                                                </p>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}

                        {!carregandoPacoteAtivo &&
                            pacoteAtivoDoCliente &&
                            pacoteAtivoDoCliente.servicos.some(
                                (saldo) => saldo.quantidadeRestante > 0,
                            ) && (
                                <Checkbox
                                    checked={usarPacoteAtivo}
                                    onChange={handleUsarPacoteAtivoChange}
                                    className="mt-3 items-start gap-3 rounded-[8px] border border-[var(--color-gold)]/35 bg-[var(--color-gold-muted)] p-3 text-[var(--color-text-primary)]"
                                >
                                    <span>
                                        Usar pacote ativo ({' '}
                                        {pacoteAtivoDoCliente.servicos
                                            .filter(
                                                (saldo) =>
                                                    saldo.quantidadeRestante >
                                                    0,
                                            )
                                            .map(
                                                (saldo) =>
                                                    `${saldo.quantidadeRestante} de ${saldo.quantidadeTotal} ${saldo.servico.nome}`,
                                            )
                                            .join(', ')}{' '}
                                        ) —{' '}
                                        <span className="font-semibold text-[var(--color-gold)]">
                                            {pacoteAtivoDoCliente.pacote.nome}
                                        </span>
                                    </span>
                                </Checkbox>
                            )}

                        {!carregandoPacoteAtivo &&
                            pacoteAtivoDoCliente &&
                            !pacoteAtivoDoCliente.servicos.some(
                                (saldo) => saldo.quantidadeRestante > 0,
                            ) && (
                                <p className="mt-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm text-[var(--color-text-secondary)]">
                                    Este cliente tem pacote ativo sem saldo
                                    utilizável. Encerre-o em Clientes para
                                    vender outro pacote.
                                </p>
                            )}

                        {!buscandoClientes &&
                            queryCliente.trim() &&
                            !clienteSelecionado && (
                                <ul className="mt-2 max-h-56 overflow-auto rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                                    {clientesSugeridos.map((cliente) => (
                                        <li key={cliente.id}>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    handleSelecionarCliente(
                                                        cliente,
                                                    )
                                                }
                                                className="min-h-11 w-full px-3 py-2 text-left text-sm text-[var(--color-text-primary)] transition hover:bg-[var(--color-gold)]/15"
                                            >
                                                <span className="font-medium text-[var(--color-gold)]">
                                                    {cliente.nome}
                                                </span>
                                                <span className="ml-2 text-[var(--color-text-secondary)]">
                                                    {cliente.telefone}
                                                </span>
                                            </button>
                                        </li>
                                    ))}

                                    {clientesSugeridos.length === 0 && (
                                        <li className="px-3 py-2 text-sm text-[var(--color-text-secondary)]">
                                            Nenhum cliente encontrado.
                                        </li>
                                    )}
                                </ul>
                            )}
                    </div>

                    <div>
                        <p
                            id="servico-label"
                            className="mb-2 block text-sm font-medium text-[var(--color-text-secondary)]"
                        >
                            Serviço
                        </p>
                        {loadingServicos ? (
                            <p className="text-sm text-[var(--color-text-secondary)]">
                                Carregando serviços...
                            </p>
                        ) : servicosDisponiveis.length === 0 ? (
                            <p className="text-sm text-[var(--color-text-secondary)]">
                                Sem serviços disponíveis
                            </p>
                        ) : (
                            <div
                                role="radiogroup"
                                aria-labelledby="servico-label"
                                className="space-y-2"
                            >
                                {servicosDisponiveis.map((servico) => {
                                    const selecionado =
                                        servico.id === servicoId;
                                    const preco = formatarPreco(servico.preco);

                                    return (
                                        <label
                                            key={servico.id}
                                            className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border p-3 focus-within:ring-2 focus-within:ring-[var(--color-gold)] ${selecionado ? 'border-[var(--color-gold)] bg-[var(--color-gold-muted)]' : 'border-[var(--color-border)] bg-[var(--color-surface-inset)]'}`}
                                        >
                                            <input
                                                type="radio"
                                                name="servico"
                                                value={servico.id}
                                                checked={selecionado}
                                                onChange={() => {
                                                    setOverridePendente(null);
                                                    setServicoId(servico.id);
                                                }}
                                                className="sr-only"
                                            />
                                            <div className="min-w-0 flex-1 break-words">
                                                <p className="text-base font-semibold text-[var(--color-text-primary)]">
                                                    {servico.nome}
                                                </p>
                                                <p className="flex items-center gap-1 text-sm text-[var(--color-text-secondary)]">
                                                    <Clock
                                                        size={14}
                                                        aria-hidden="true"
                                                    />
                                                    {servico.duracaoMinutos} min
                                                </p>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-2">
                                                {!usarPacoteAtivo &&
                                                    !pacoteCatalogoSelecionado && (
                                                        <span
                                                            className={`font-bold ${preco === 'Consultar' ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-gold)]'}`}
                                                        >
                                                            {preco}
                                                        </span>
                                                    )}
                                                {selecionado ? (
                                                    <CheckCircle2
                                                        size={20}
                                                        aria-hidden="true"
                                                        className="text-[var(--color-gold)]"
                                                    />
                                                ) : (
                                                    <span
                                                        aria-hidden="true"
                                                        className="h-5 w-5 rounded-full border border-[var(--color-border)]"
                                                    />
                                                )}
                                            </div>
                                        </label>
                                    );
                                })}
                            </div>
                        )}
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
                        {usarPacoteAtivo && pacoteAtivoDoCliente && (
                            <p
                                className={`mt-2 text-sm ${
                                    saldoServicoSelecionado?.quantidadeRestante
                                        ? 'text-[var(--color-gold)]'
                                        : 'text-[var(--color-danger)]'
                                }`}
                            >
                                {saldoServicoSelecionado
                                    ? `${saldoServicoSelecionado.quantidadeRestante} de ${saldoServicoSelecionado.quantidadeTotal} usos de ${saldoServicoSelecionado.servico.nome}`
                                    : 'Serviço não incluso no pacote.'}
                            </p>
                        )}
                    </div>

                    <div>
                        <label
                            htmlFor="data-hora"
                            className="mb-2 block text-sm font-medium text-[var(--color-text-secondary)]"
                        >
                            Data e hora
                        </label>
                        <DateTimePicker
                            value={dataHoraSelecionada}
                            onChange={handleChangeDataHora}
                            minDate={minDataDate}
                            minDateTime={minDateTime}
                            currentTime={agora}
                            allowPastTimes
                            labels={{
                                dateTitle: 'SELECIONE UMA DATA',
                                timeTitle: 'SELECIONE UM HORÁRIO',
                            }}
                        />
                    </div>

                    {clienteSelecionado &&
                        servicoSelecionado &&
                        data &&
                        hora && (
                            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-inset)] p-3">
                                <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
                                    Resumo do agendamento
                                </h2>
                                <dl className="mt-3 space-y-2">
                                    <div className="flex items-start justify-between gap-3">
                                        <dt className="text-sm text-[var(--color-text-secondary)]">
                                            Cliente
                                        </dt>
                                        <dd className="break-words text-right text-sm font-medium text-[var(--color-text-primary)]">
                                            {clienteSelecionado.nome}
                                        </dd>
                                    </div>
                                    <div className="flex items-start justify-between gap-3">
                                        <dt className="text-sm text-[var(--color-text-secondary)]">
                                            Data e hora
                                        </dt>
                                        <dd className="break-words text-right text-sm font-medium text-[var(--color-text-primary)]">
                                            {formatarDataHoraResumo(data, hora)}
                                        </dd>
                                    </div>
                                    <div className="flex items-start justify-between gap-3">
                                        <dt className="text-sm text-[var(--color-text-secondary)]">
                                            Serviço
                                        </dt>
                                        <dd className="break-words text-right text-sm font-medium text-[var(--color-text-primary)]">
                                            {nomeDoAtendimento({
                                                servico: servicoSelecionado,
                                                servicoAdicional:
                                                    adicionalMarcado,
                                            })}{' '}
                                            ·{' '}
                                            {servicoSelecionado.duracaoMinutos}{' '}
                                            min
                                        </dd>
                                    </div>
                                    <div className="flex items-start justify-between gap-3">
                                        <dt className="text-sm text-[var(--color-text-secondary)]">
                                            Valor
                                        </dt>
                                        <dd
                                            className={`break-words text-right text-sm ${usarPacoteAtivo || pacoteCatalogoSelecionado || formatarPreco(servicoSelecionado.preco) !== 'Consultar' ? 'font-bold text-[var(--color-gold)]' : 'font-medium text-[var(--color-text-secondary)]'}`}
                                        >
                                            {pacoteCatalogoSelecionado
                                                ? formatarLinhaPrecoPacote(
                                                      pacoteCatalogoSelecionado.preco,
                                                  )
                                                : usarPacoteAtivo
                                                  ? 'Pacote ativo'
                                                  : formatarPreco(
                                                        somarPrecos(
                                                            servicoSelecionado.preco,
                                                            adicionalMarcado,
                                                        ),
                                                    )}
                                        </dd>
                                    </div>
                                    {pacoteCatalogoSelecionado && (
                                        <div className="flex items-start justify-between gap-3">
                                            <dt className="text-sm text-[var(--color-text-secondary)]">
                                                Vínculo
                                            </dt>
                                            <dd className="break-words text-right text-sm font-medium text-[var(--color-text-primary)]">
                                                Pacote “
                                                {pacoteCatalogoSelecionado.nome}
                                                ” será criado e vinculado ao
                                                cliente ao salvar.
                                            </dd>
                                        </div>
                                    )}
                                </dl>
                            </div>
                        )}

                    {erro && (
                        <div className="rounded-md border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]">
                            {erro}
                        </div>
                    )}

                    {sucesso && (
                        <div className="rounded-md border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 p-3 text-sm text-[var(--color-success)]">
                            {sucesso}
                        </div>
                    )}

                    <Button
                        id="novo-agendamento-submit"
                        type="submit"
                        variant="primary"
                        fullWidth
                        disabled={!podeEnviar}
                        className="min-h-12"
                    >
                        {submetendo ? 'Salvando...' : 'Salvar agendamento'}
                    </Button>
                </form>
            </Card>
            <ConfirmDialog
                open={retroativoPendente !== null}
                alertDialog
                title="Registrar atendimento no passado?"
                description="Confirme os dados antes de continuar:"
                descriptionItems={
                    retroativoPendente &&
                    clienteSelecionado &&
                    servicoSelecionado &&
                    data &&
                    hora
                        ? [
                              `Data e horário: ${formatarDataHoraCompleta(data, hora)}`,
                              `Serviço: ${nomeDoAtendimento({ servico: servicoSelecionado, servicoAdicional: adicionalMarcado })}`,
                              `Cliente: ${clienteSelecionado.nome}`,
                              ...(retroativoPendente.pacoteSeraConcluido
                                  ? [
                                        'Este atendimento será registrado como realizado e debitará 1 uso do pacote. Se esse uso esgotar o pacote, a renovação deve ser feita manualmente.',
                                    ]
                                  : []),
                          ]
                        : undefined
                }
                confirmText="Registrar atendimento"
                loadingText="Registrando..."
                confirmVariant="primary"
                cancelVariant="outline"
                restoreFocusId="novo-agendamento-submit"
                loading={submetendo}
                onConfirm={() => void confirmarRegistroRetroativo()}
                onCancel={() => setRetroativoPendente(null)}
            />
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
                restoreFocusId="novo-agendamento-submit"
                loading={submetendo}
                onConfirm={() => void confirmarOverridePendente()}
                onCancel={() => setOverridePendente(null)}
            />
        </main>
    );
}
