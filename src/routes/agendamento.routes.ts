import { StatusAgendamento } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import * as agendamentoController from '../controllers/agendamento.controller';

export async function agendamentoRoutes(app: FastifyInstance): Promise<void> {
    app.post(
        '/agendamentos',
        {
            schema: {
                body: {
                    type: 'object',
                    required: ['clienteId', 'servicoId', 'dataHoraInicio'],
                    additionalProperties: false,
                    properties: {
                        clienteId: { type: 'string', minLength: 1 },
                        servicoId: { type: 'string', minLength: 1 },
                        servicoAdicionalId: { type: ['string', 'null'] },
                        pacoteId: { type: 'string', minLength: 1 },
                        pacoteClienteId: { type: 'string', minLength: 1 },
                        dataHoraInicio: { type: 'string', format: 'date-time' },
                        registroRetroativo: { type: 'boolean', default: false },
                        permitirForaDoExpediente: { type: 'boolean' },
                        permitirEncaixe: { type: 'boolean' },
                    },
                },
            },
        },
        agendamentoController.criar,
    );

    app.get(
        '/agendamentos',
        {
            schema: {
                querystring: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        de: { type: 'string', format: 'date-time' },
                        ate: { type: 'string', format: 'date-time' },
                        clienteId: { type: 'string', minLength: 1 },
                    },
                },
            },
        },
        agendamentoController.listarTodos,
    );

    app.post(
        '/agendamentos/:id/lembrete',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
            },
        },
        agendamentoController.enviarLembrete,
    );

    app.get(
        '/agendamentos/:id',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
            },
        },
        agendamentoController.buscarPorId,
    );

    app.put(
        '/agendamentos/:id',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
                body: {
                    type: 'object',
                    required: [
                        'clienteId',
                        'servicoId',
                        'dataHoraInicio',
                        'status',
                    ],
                    additionalProperties: false,
                    properties: {
                        clienteId: { type: 'string', minLength: 1 },
                        servicoId: { type: 'string', minLength: 1 },
                        servicoAdicionalId: { type: ['string', 'null'] },
                        pacoteId: { type: 'string', minLength: 1 },
                        dataHoraInicio: { type: 'string', format: 'date-time' },
                        status: {
                            type: 'string',
                            enum: [
                                StatusAgendamento.AGENDADO,
                                StatusAgendamento.CONFIRMADO,
                                StatusAgendamento.CANCELADO,
                                StatusAgendamento.CONCLUIDO,
                            ],
                        },
                        notificarCliente: { type: 'boolean' },
                        oferecerFila: { type: 'boolean' },
                        permitirForaDoExpediente: { type: 'boolean' },
                        permitirEncaixe: { type: 'boolean' },
                    },
                },
            },
        },
        agendamentoController.atualizar,
    );

    app.delete(
        '/agendamentos/:id',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
                body: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        notificarCliente: { type: 'boolean' },
                        oferecerFila: { type: 'boolean' },
                        aplicarParaLote: { type: 'boolean' },
                    },
                },
            },
        },
        agendamentoController.cancelar,
    );

    app.patch(
        '/agendamentos/:id/concluir',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
                body: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        aplicarParaLote: { type: 'boolean' },
                    },
                },
            },
        },
        agendamentoController.concluir,
    );

    app.patch(
        '/agendamentos/:id/pacote',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
                body: {
                    type: 'object',
                    required: ['pacoteClienteId'],
                    additionalProperties: false,
                    properties: {
                        pacoteClienteId: { type: 'string', minLength: 1 },
                    },
                },
            },
        },
        agendamentoController.vincularPacote,
    );

    app.delete(
        '/agendamentos/:id/pacote',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', minLength: 1 },
                    },
                },
            },
        },
        agendamentoController.desvincularPacote,
    );

    const agendamentoParamsSchema = {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: { type: 'string', minLength: 1 },
        },
    } as const;

    app.get(
        '/agendamentos/:id/numeros-pacote',
        { schema: { params: agendamentoParamsSchema } },
        agendamentoController.listarNumerosDoPacote,
    );

    app.patch(
        '/agendamentos/:id/numero-pacote',
        {
            schema: {
                params: agendamentoParamsSchema,
                body: {
                    type: 'object',
                    required: ['numero'],
                    additionalProperties: false,
                    properties: {
                        numero: { type: 'integer', minimum: 1 },
                    },
                },
            },
        },
        agendamentoController.trocarNumeroNoPacote,
    );

    const slotLoteSchema = {
        type: 'object',
        required: ['data', 'horario'],
        additionalProperties: false,
        properties: {
            data: { type: 'string', minLength: 1 },
            horario: { type: 'string', minLength: 1 },
        },
    } as const;

    const loteBodySchema = {
        type: 'object',
        required: ['clienteId', 'servicoId', 'slots'],
        additionalProperties: false,
        not: {
            anyOf: [
                { required: ['pacoteId', 'pacoteClienteId'] },
                { required: ['permitirForaDoExpediente'] },
            ],
        },
        properties: {
            clienteId: { type: 'string', minLength: 1 },
            servicoId: { type: 'string', minLength: 1 },
            pacoteId: { type: 'string', minLength: 1 },
            pacoteClienteId: { type: 'string', minLength: 1 },
            permitirForaDoExpediente: { type: 'boolean' },
            slots: { type: 'array', items: slotLoteSchema, minItems: 1 },
        },
    } as const;

    app.post(
        '/agendamentos/lote/simular',
        { schema: { body: loteBodySchema } },
        agendamentoController.simularLote,
    );

    app.post(
        '/agendamentos/lote',
        { schema: { body: loteBodySchema } },
        agendamentoController.criarLote,
    );
}
