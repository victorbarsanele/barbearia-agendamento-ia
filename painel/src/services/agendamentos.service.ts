import { apiFetch } from './api.js';

export type StatusAgendamento =
    | 'AGENDADO'
    | 'CONFIRMADO'
    | 'CANCELADO'
    | 'CONCLUIDO';

export interface UltimoLembreteAgendamento {
    status: 'PENDENTE' | 'ACEITO' | 'FALHOU';
    criadoEm: string;
    aceitoEm: string | null;
    motivoFalha: string | null;
}

export interface Agendamento {
    id: string;
    encaixe: boolean;
    origem?: 'PAINEL' | 'WHATSAPP_IA' | null;
    dataHoraInicio: string;
    dataHoraFim: string;
    status: StatusAgendamento;
    pacoteClienteId: string | null;
    numeroNoPacote: number | null;
    totalServicoNoPacote: number | null;
    loteId: string | null;
    concluido: boolean;
    concluidoEm: string | null;
    concluidoPor: 'MANUAL' | 'AUTOMATICO' | null;
    estornavel: boolean;
    autoConclusaoPendente: boolean;
    ultimoLembrete?: UltimoLembreteAgendamento | null;
    cliente: {
        id: string;
        nome: string;
        telefone: string;
    };
    servico: {
        id: string;
        nome: string;
        duracaoMinutos: number;
        preco: string;
    };
    servicoAdicionalId?: string | null;
    servicoAdicional?: { nome: string; preco: string | null } | null;
}

export type AgendamentoLista = Omit<Agendamento, 'cliente' | 'servico'> & {
    servicoId: string;
    // Opcional: o painel pode ser publicado antes do backend que envia o telefone.
    cliente: Pick<Agendamento['cliente'], 'id' | 'nome'> &
        Partial<Pick<Agendamento['cliente'], 'telefone'>>;
    servico: Pick<Agendamento['servico'], 'nome' | 'duracaoMinutos' | 'preco'>;
};

export interface FiltrosListagemAgendamentos {
    de?: string;
    ate?: string;
    clienteId?: string;
}

export interface CriarAgendamentoBasePayload {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    dataHoraInicio: string;
    registroRetroativo?: boolean;
    permitirForaDoExpediente?: boolean;
    permitirEncaixe?: boolean;
}

export type CriarAgendamentoPayload = CriarAgendamentoBasePayload &
    (
        | { pacoteId: string; pacoteClienteId?: never }
        | { pacoteClienteId: string; pacoteId?: never }
        | { pacoteId?: never; pacoteClienteId?: never }
    );

export class ApiError extends Error {
    readonly status: number;
    readonly body: ApiErrorBody | null;

    constructor(
        message: string,
        status: number,
        body: ApiErrorBody | null = null,
    ) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.body = body;
    }
}

export interface AtualizarAgendamentoPayload {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    dataHoraInicio: string;
    status: StatusAgendamento;
    pacoteId?: string;
    notificarCliente?: boolean;
    oferecerFila?: boolean;
    permitirForaDoExpediente?: boolean;
    permitirEncaixe?: boolean;
}

export interface CancelarAgendamentoPayload {
    notificarCliente?: boolean;
    oferecerFila?: boolean;
    aplicarParaLote?: boolean;
}

export interface SlotLote {
    data: string;
    horario: string;
}

export interface SimularLoteBasePayload {
    clienteId: string;
    servicoId: string;
    slots: SlotLote[];
}

export type SimularLotePayload = SimularLoteBasePayload &
    (
        | { pacoteId: string; pacoteClienteId?: never }
        | { pacoteClienteId: string; pacoteId?: never }
        | { pacoteId?: never; pacoteClienteId?: never }
    );

export interface SimularLoteResultado {
    disponiveis: SlotLote[];
    conflitos: (SlotLote & { motivo: string })[];
}

export interface CriarLoteResultado {
    loteId: string;
    criados: { agendamentoId: string; data: string; horario: string }[];
    falhados: (SlotLote & { motivo: string })[];
    pacoteClienteId?: string;
}

export interface ApiErrorBody {
    message?: string;
    code?: string;
    motivos?: unknown;
    slot?: SlotLote;
    motivo?: string;
    [key: string]: unknown;
}

async function handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = (await response
            .json()
            .catch(() => null)) as ApiErrorBody | null;
        throw new ApiError(
            body?.message ?? 'Erro ao processar requisição.',
            response.status,
            body,
        );
    }

    return (await response.json()) as T;
}

export function listarAgendamentos(): Promise<Agendamento[]>;
export function listarAgendamentos(
    filtros: FiltrosListagemAgendamentos,
): Promise<AgendamentoLista[]>;
export async function listarAgendamentos(
    filtros: FiltrosListagemAgendamentos = {},
): Promise<(Agendamento | AgendamentoLista)[]> {
    const query = new URLSearchParams();
    if (filtros.de) query.set('de', filtros.de);
    if (filtros.ate) query.set('ate', filtros.ate);
    if (filtros.clienteId) query.set('clienteId', filtros.clienteId);
    const queryString = query.toString();
    const response = await apiFetch(
        `/api/agendamentos${queryString ? `?${queryString}` : ''}`,
    );
    return handleResponse<(Agendamento | AgendamentoLista)[]>(response);
}

export async function buscarAgendamentoPorId(id: string): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}`);
    return handleResponse<Agendamento>(response);
}

export async function cancelarAgendamento(
    id: string,
    payload: CancelarAgendamentoPayload = {},
): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}`, {
        method: 'DELETE',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    return handleResponse<Agendamento>(response);
}

export async function excluirAgendamento(id: string): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}`, {
        method: 'DELETE',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
    });

    return handleResponse<Agendamento>(response);
}

export async function criarAgendamento(
    payload: CriarAgendamentoPayload,
): Promise<Agendamento> {
    const response = await apiFetch('/api/agendamentos', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    return handleResponse<Agendamento>(response);
}

export async function atualizarAgendamento(
    id: string,
    payload: AtualizarAgendamentoPayload,
): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}`, {
        method: 'PUT',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    return handleResponse<Agendamento>(response);
}

export async function enviarLembreteAgendamento(
    id: string,
): Promise<{ status: 'ACEITO'; aceitoEm: string }> {
    const response = await apiFetch(`/api/agendamentos/${id}/lembrete`, {
        method: 'POST',
    });

    return handleResponse<{ status: 'ACEITO'; aceitoEm: string }>(response);
}

export async function concluirAgendamento(
    id: string,
    aplicarParaLote = false,
): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}/concluir`, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ aplicarParaLote }),
    });

    return handleResponse<Agendamento>(response);
}

export async function vincularPacoteAgendamento(
    id: string,
    pacoteClienteId: string,
): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}/pacote`, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pacoteClienteId }),
    });

    return handleResponse<Agendamento>(response);
}

export async function desvincularPacoteAgendamento(
    id: string,
): Promise<Agendamento> {
    const response = await apiFetch(`/api/agendamentos/${id}/pacote`, {
        method: 'DELETE',
    });

    return handleResponse<Agendamento>(response);
}

export interface UsoNumerado {
    id: string;
    numeroNoPacote: number;
    dataHoraInicio: string;
    concluido: boolean;
}

export interface NumerosDoPacote {
    agendamentoId: string;
    pacoteClienteId: string;
    servicoId: string;
    statusPacote: 'ATIVO' | 'FINALIZADO' | 'CANCELADO';
    total: number;
    usosAnteriores: number;
    quantidadeRestante: number;
    usos: UsoNumerado[];
}

export async function listarNumerosDoPacote(
    id: string,
): Promise<NumerosDoPacote> {
    const response = await apiFetch(`/api/agendamentos/${id}/numeros-pacote`);
    return handleResponse<NumerosDoPacote>(response);
}

export async function trocarNumeroNoPacote(
    id: string,
    numero: number,
): Promise<NumerosDoPacote> {
    const response = await apiFetch(`/api/agendamentos/${id}/numero-pacote`, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ numero }),
    });

    return handleResponse<NumerosDoPacote>(response);
}

export async function simularLoteAgendamentos(
    payload: SimularLotePayload,
): Promise<SimularLoteResultado> {
    const response = await apiFetch('/api/agendamentos/lote/simular', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    return handleResponse<SimularLoteResultado>(response);
}

export async function criarLoteAgendamentos(
    payload: SimularLotePayload,
): Promise<CriarLoteResultado> {
    const response = await apiFetch('/api/agendamentos/lote', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    return handleResponse<CriarLoteResultado>(response);
}
