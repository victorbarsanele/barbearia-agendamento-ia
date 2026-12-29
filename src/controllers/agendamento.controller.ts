import { StatusAgendamento } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../lib/app-error';
import { notificarFilaEspera } from '../lib/fila-espera-events';
import * as agendamentoService from '../services/agendamento.service';
import { enviarLembreteAgendamento } from '../services/lembrete-agendamento.service';

interface CriarAgendamentoBody {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    pacoteId?: string;
    pacoteClienteId?: string;
    dataHoraInicio: string;
    registroRetroativo?: boolean;
    permitirForaDoExpediente?: boolean;
    permitirEncaixe?: boolean;
}

interface AtualizarAgendamentoBody {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    pacoteId?: string;
    dataHoraInicio: string;
    status: StatusAgendamento;
    notificarCliente?: boolean;
    oferecerFila?: boolean;
    permitirForaDoExpediente?: boolean;
    permitirEncaixe?: boolean;
}

interface CancelarAgendamentoBody {
    notificarCliente?: boolean;
    oferecerFila?: boolean;
    aplicarParaLote?: boolean;
}

interface VincularPacoteBody {
    pacoteClienteId: string;
}

interface AgendamentoParams {
    id: string;
}

interface ListarAgendamentosQuery {
    de?: string;
    ate?: string;
    clienteId?: string;
}

interface SlotLoteBody {
    data: string;
    horario: string;
}

interface SimularLoteBody {
    clienteId: string;
    servicoId: string;
    pacoteId?: string;
    pacoteClienteId?: string;
    slots: SlotLoteBody[];
}

interface CriarLoteBody {
    clienteId: string;
    servicoId: string;
    pacoteId?: string;
    pacoteClienteId?: string;
    slots: SlotLoteBody[];
}

interface ConcluirAgendamentoBody {
    aplicarParaLote?: boolean;
}

function handleError(error: unknown, reply: FastifyReply): void {
    if (error instanceof AppError) {
        void reply.status(error.statusCode).send({
            message: error.message,
            ...(error.details ?? {}),
        });
    } else {
        console.error('[AGENDAMENTO] Erro interno inesperado:', error);
        void reply.status(500).send({ message: 'Erro interno do servidor.' });
    }
}

function oferecerHorarioParaFila(agendamento: {
    dataHoraInicio: Date;
    dataHoraFim: Date;
}): void {
    if (agendamento.dataHoraInicio.getTime() <= Date.now()) {
        return;
    }
    notificarFilaEspera({
        tipo: 'vaga-aberta',
        inicio: agendamento.dataHoraInicio,
        fim: agendamento.dataHoraFim,
    });
}

/** O cancelamento já foi gravado: falha aqui não pode virar erro para o barbeiro. */
async function oferecerLoteParaFila(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
        try {
            oferecerHorarioParaFila(await agendamentoService.buscarPorId(id));
        } catch {
            console.error('[FILA ESPERA] Falha ao oferecer vaga do lote.', {
                agendamentoId: id,
            });
        }
    }
}

function complementarAgendamento<
    T extends {
        pacoteClienteId: string | null;
        status: StatusAgendamento;
        concluido: boolean;
        concluidoEm?: Date | null;
        concluidoPor?:
            | import('@prisma/client').OrigemConclusaoAgendamento
            | null;
        dataHoraInicio: Date;
        dataHoraFim: Date;
    },
>(agendamento: T) {
    return {
        ...agendamento,
        ...agendamentoService.obterEstadoConclusao(agendamento),
    };
}

export async function criar(
    request: FastifyRequest<{ Body: CriarAgendamentoBody }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.criar({
            clienteId: request.body.clienteId,
            servicoId: request.body.servicoId,
            ...(request.body.servicoAdicionalId !== undefined
                ? { servicoAdicionalId: request.body.servicoAdicionalId }
                : {}),
            pacoteId: request.body.pacoteId,
            pacoteClienteId: request.body.pacoteClienteId,
            dataHoraInicio: request.body.dataHoraInicio,
            registroRetroativo: request.body.registroRetroativo === true,
            permitirForaDoExpediente:
                request.body.permitirForaDoExpediente === true,
            permitirEncaixe: request.body.permitirEncaixe === true,
            origem: 'PAINEL',
        });
        void reply.status(201).send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function listarTodos(
    request: FastifyRequest<{ Querystring: ListarAgendamentosQuery }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const { de, ate, clienteId } = request.query;
        if (de || ate || clienteId) {
            if (
                de &&
                ate &&
                new Date(de).getTime() >= new Date(ate).getTime()
            ) {
                throw new AppError(
                    'O parâmetro de deve ser anterior a ate.',
                    400,
                );
            }

            const agendamentos = await agendamentoService.listarComFiltros({
                ...(de ? { de: new Date(de) } : {}),
                ...(ate ? { ate: new Date(ate) } : {}),
                ...(clienteId ? { clienteId } : {}),
            });
            void reply.send(agendamentos.map(complementarAgendamento));
            return;
        }

        const agendamentos = await agendamentoService.listarTodos();
        void reply.send(agendamentos.map(complementarAgendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function buscarPorId(
    request: FastifyRequest<{ Params: AgendamentoParams }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.buscarPorId(
            request.params.id,
        );
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function enviarLembrete(
    request: FastifyRequest<{ Params: AgendamentoParams }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const resultado = await enviarLembreteAgendamento(request.params.id);
        void reply.status(202).send(resultado);
    } catch (error) {
        handleError(error, reply);
    }
}

export async function atualizar(
    request: FastifyRequest<{
        Params: AgendamentoParams;
        Body: AtualizarAgendamentoBody;
    }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const { oferecerFila, ...dados } = request.body;
        // O horário antigo só existe antes da gravação.
        const anterior =
            oferecerFila === true
                ? await agendamentoService.buscarPorId(request.params.id)
                : null;
        const agendamento = await agendamentoService.atualizar(
            request.params.id,
            {
                ...dados,
                permitirForaDoExpediente:
                    request.body.permitirForaDoExpediente === true,
                permitirEncaixe: request.body.permitirEncaixe === true,
                origem: 'PAINEL',
            },
        );
        if (
            anterior &&
            anterior.dataHoraInicio.getTime() !==
                agendamento.dataHoraInicio.getTime()
        ) {
            oferecerHorarioParaFila(anterior);
        }
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function cancelar(
    request: FastifyRequest<{
        Params: AgendamentoParams;
        Body: CancelarAgendamentoBody;
    }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.cancelar(
            request.params.id,
            request.body?.notificarCliente === true,
            request.body?.aplicarParaLote === true,
        );
        if (request.body?.oferecerFila === true) {
            oferecerHorarioParaFila(agendamento);
            await oferecerLoteParaFila(agendamento.agendamentosAfetados);
        }
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function concluir(
    request: FastifyRequest<{
        Params: AgendamentoParams;
        Body: ConcluirAgendamentoBody;
    }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.concluir(
            request.params.id,
            request.body?.aplicarParaLote === true,
        );
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function simularLote(
    request: FastifyRequest<{ Body: SimularLoteBody }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const resultado = await agendamentoService.simularLote({
            ...request.body,
            origem: 'PAINEL',
        });
        void reply.send(resultado);
    } catch (error) {
        handleError(error, reply);
    }
}

export async function criarLote(
    request: FastifyRequest<{ Body: CriarLoteBody }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const resultado = await agendamentoService.criarLote({
            ...request.body,
            origem: 'PAINEL',
        });
        void reply.status(201).send(resultado);
    } catch (error) {
        handleError(error, reply);
    }
}

export async function vincularPacote(
    request: FastifyRequest<{
        Params: AgendamentoParams;
        Body: VincularPacoteBody;
    }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.vincularPacote(
            request.params.id,
            request.body.pacoteClienteId,
        );
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function listarNumerosDoPacote(
    request: FastifyRequest<{ Params: AgendamentoParams }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        void reply.send(
            await agendamentoService.listarNumerosDoPacote(request.params.id),
        );
    } catch (error) {
        handleError(error, reply);
    }
}

export async function trocarNumeroNoPacote(
    request: FastifyRequest<{
        Params: AgendamentoParams;
        Body: { numero: number };
    }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        void reply.send(
            await agendamentoService.trocarNumeroNoPacote(
                request.params.id,
                request.body.numero,
            ),
        );
    } catch (error) {
        handleError(error, reply);
    }
}

export async function desvincularPacote(
    request: FastifyRequest<{ Params: AgendamentoParams }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        const agendamento = await agendamentoService.desvincularPacote(
            request.params.id,
        );
        void reply.send(complementarAgendamento(agendamento));
    } catch (error) {
        handleError(error, reply);
    }
}
