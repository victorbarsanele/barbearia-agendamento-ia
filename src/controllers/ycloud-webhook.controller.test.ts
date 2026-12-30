import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
    mensagemFoiProcessada,
    registrarMensagemProcessada,
} from '../services/processed-whatsapp-message.service';
import { processarMensagemRecebida } from '../services/whatsapp-incoming-message.service';
import { processarStatusReativacao } from '../services/reativacao-status.service';
import {
    buscarClientePorTelefoneVariantes,
    registrarRespostaHumanaIdempotente,
    sendWhatsAppText,
} from '../services/gemini.service';
import { avisarBarbeiroUsuarioSemTelefone } from '../services/ycloud-username-notification.service';
import { numeroEstaIgnorado } from '../services/numero-ignorado-whatsapp.service';
import { receberYCloudWebhook } from './ycloud-webhook.controller';
import { processarCliqueLembrete } from '../services/lembrete-agendamento.service';
import { createYCloudSignature } from '../whatsapp/ycloud-signature';
import {
    REATIVACAO_PAYLOAD_AGENDAR,
    REATIVACAO_PAYLOAD_OPTOUT,
    REATIVACAO_TEXTO_CONFIRMACAO_OPTOUT,
    REATIVACAO_TEXTO_SINTETICO,
} from '../whatsapp/ycloud-reativacao';

const geminiMocks = vi.hoisted(() => ({
    buscarClientePorTelefoneVariantes: vi.fn(),
    sendWhatsAppText: vi.fn(),
}));
const reativacaoMocks = vi.hoisted(() => ({
    registrarOptOutMarketing: vi.fn(),
}));
const statusReativacaoMock = vi.hoisted(() => ({
    processarStatusReativacao: vi.fn(),
}));
const lembreteMock = vi.hoisted(() => ({ processarCliqueLembrete: vi.fn() }));

vi.mock('../services/processed-whatsapp-message.service', () => ({
    mensagemFoiProcessada: vi.fn(),
    registrarMensagemProcessada: vi.fn(),
}));
vi.mock('../services/reativacao-status.service', () => statusReativacaoMock);
vi.mock('../services/lembrete-agendamento.service', () => lembreteMock);
const filaMock = vi.hoisted(() => ({ processarCliqueOferta: vi.fn() }));
vi.mock('../services/fila-espera-atendimento.service', () => filaMock);
const cancelarMock = vi.hoisted(() => ({
    pedirCancelamentoPeloLembrete: vi.fn(),
}));
vi.mock('../services/interactive-my-appointments.service', () => cancelarMock);
vi.mock('../services/whatsapp-incoming-message.service', () => ({
    processarMensagemRecebida: vi.fn(),
}));
vi.mock('../services/gemini.service', () => ({
    registrarRespostaHumanaIdempotente: vi.fn(),
    buscarClientePorTelefoneVariantes:
        geminiMocks.buscarClientePorTelefoneVariantes,
    sendWhatsAppText: geminiMocks.sendWhatsAppText,
}));
vi.mock('../repositories/reativacao.repository', () => ({
    getReativacaoRepository: vi.fn(() => ({
        registrarOptOutMarketing: reativacaoMocks.registrarOptOutMarketing,
    })),
}));
vi.mock('../services/ycloud-username-notification.service', () => ({
    avisarBarbeiroUsuarioSemTelefone: vi.fn(),
}));
vi.mock('../services/numero-ignorado-whatsapp.service', () => ({
    numeroEstaIgnorado: vi.fn(),
}));

const registerMock = vi.mocked(registrarMensagemProcessada);
const processedMock = vi.mocked(mensagemFoiProcessada);
const processMock = vi.mocked(processarMensagemRecebida);
const takeoverMock = vi.mocked(registrarRespostaHumanaIdempotente);
const findClientMock = vi.mocked(buscarClientePorTelefoneVariantes);
const sendTextMock = vi.mocked(sendWhatsAppText);
const usernameMock = vi.mocked(avisarBarbeiroUsuarioSemTelefone);
const ignoredMock = vi.mocked(numeroEstaIgnorado);
const optOutMock = vi.mocked(reativacaoMocks.registrarOptOutMarketing);
const statusMock = vi.mocked(processarStatusReativacao);
const reminderMock = vi.mocked(processarCliqueLembrete);
const webhookSecret = 'ycloud-test-secret';

function makeReply() {
    return {
        status: vi.fn().mockReturnThis(),
        send: vi.fn().mockReturnThis(),
    } as unknown as FastifyReply;
}

function makeRequest(body: unknown, signature?: string | null) {
    const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
    return {
        body: rawBody,
        headers: {
            ...(signature === null
                ? {}
                : {
                      'ycloud-signature':
                          signature ??
                          createYCloudSignature(rawBody, webhookSecret),
                  }),
        },
    } as unknown as FastifyRequest;
}

function inboundBody(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
            wamid: 'wamid-1',
            from: '+5511999999999',
            type: 'text',
            text: { body: 'Olá' },
            ...overrides,
        },
    });
}

function buttonBody(
    payload: string,
    text: string,
    wamid = 'button-wamid-1',
    from = '+5511999999999',
) {
    return {
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
            wamid,
            from,
            type: 'button',
            button: { payload, text },
            context: { id: 'template-wamid-1' },
        },
    };
}

function interactiveReplyBody(
    replyType: 'button' | 'list',
    replyId = 'interactive-reply-id',
    wamid = 'interactive-reply-wamid',
    from = '+5511999999999',
) {
    const subtype = `${replyType}_reply`;
    return {
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
            wamid,
            from,
            type: 'interactive',
            interactive: {
                type: subtype,
                [subtype]: { id: replyId, title: 'Escolha' },
            },
        },
    };
}

beforeEach(() => {
    vi.stubEnv('YCLOUD_WEBHOOK_SECRET', webhookSecret);
    vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
    vi.stubEnv('WHATSAPP_ALLOWLIST', '');
    vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '');
    vi.clearAllMocks();
    registerMock.mockResolvedValue(true);
    processedMock.mockResolvedValue(false);
    processMock.mockResolvedValue();
    takeoverMock.mockResolvedValue(true);
    findClientMock.mockResolvedValue({ id: 'cliente-1' } as never);
    sendTextMock.mockResolvedValue();
    optOutMock.mockResolvedValue(undefined);
    statusMock.mockResolvedValue(undefined);
    reminderMock.mockResolvedValue('Certo! Estaremos no seu aguardo!');
    usernameMock.mockResolvedValue();
    ignoredMock.mockResolvedValue(false);
});

describe('YCloud webhook controller', () => {
    it('handles reminder quick reply before unknown discard and records only after response succeeds', async () => {
        const reply = makeReply();
        const order: string[] = [];
        sendTextMock.mockImplementation(async () => {
            order.push('reply');
        });
        registerMock.mockImplementation(async () => {
            order.push('processed');
            return true;
        });

        await receberYCloudWebhook(
            makeRequest(
                buttonBody('lembrete:confirmar:agendamento-1', 'Confirmar'),
            ),
            reply,
        );

        expect(reminderMock).toHaveBeenCalledWith('5511999999999', {
            type: 'lembrete',
            action: 'confirmar',
            agendamentoId: 'agendamento-1',
        });
        expect(order).toEqual(['reply', 'processed']);
        expect(processMock).not.toHaveBeenCalled();
        expect(reply.status).toHaveBeenCalledWith(200);
    });

    it('routes waitlist template clicks once, without the message service', async () => {
        const clicar = () =>
            receberYCloudWebhook(
                makeRequest(buttonBody('fila:quero:oferta-1', 'Quero a vaga')),
                makeReply(),
            );
        await clicar();

        expect(filaMock.processarCliqueOferta).toHaveBeenCalledWith(
            '5511999999999',
            { type: 'fila-espera', action: 'quero', ofertaId: 'oferta-1' },
        );
        expect(reminderMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(registerMock).toHaveBeenCalledOnce();

        processedMock.mockResolvedValueOnce(true);
        await clicar();
        expect(filaMock.processarCliqueOferta).toHaveBeenCalledOnce();
    });

    it('routes the reminder cancel button once, without confirming or replying twice', async () => {
        const clicar = () =>
            receberYCloudWebhook(
                makeRequest(
                    buttonBody('lembrete:cancelar:agendamento-1', 'Cancelar'),
                ),
                makeReply(),
            );
        await clicar();

        expect(cancelarMock.pedirCancelamentoPeloLembrete).toHaveBeenCalledWith(
            '5511999999999',
            'agendamento-1',
        );
        expect(reminderMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
        expect(registerMock).toHaveBeenCalledOnce();

        processedMock.mockResolvedValueOnce(true);
        await clicar();
        expect(
            cancelarMock.pedirCancelamentoPeloLembrete,
        ).toHaveBeenCalledOnce();
    });

    it('leaves reminder click reprocessable when fixed response fails', async () => {
        sendTextMock.mockRejectedValueOnce(new Error('send failed'));
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(
                    'lembrete:remarcar:agendamento-1',
                    'Preciso remarcar',
                ),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(registerMock).not.toHaveBeenCalled();
    });

    it('does not repeat an already processed reminder click', async () => {
        processedMock.mockResolvedValueOnce(true);
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody('lembrete:confirmar:agendamento-1', 'Confirmar'),
            ),
            reply,
        );

        expect(reminderMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
        expect(reply.status).toHaveBeenCalledWith(200);
    });

    it('applies allowlist and ignored-number filters to reminder clicks', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const outsideReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                buttonBody('lembrete:confirmar:agendamento-1', 'Confirmar'),
            ),
            outsideReply,
        );
        expect(reminderMock).not.toHaveBeenCalled();

        vi.stubEnv('WHATSAPP_ALLOWLIST', '');
        ignoredMock.mockResolvedValueOnce(true);
        const ignoredReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                buttonBody('lembrete:confirmar:agendamento-1', 'Confirmar'),
            ),
            ignoredReply,
        );
        expect(reminderMock).not.toHaveBeenCalled();
        expect(registerMock).not.toHaveBeenCalled();
    });

    it('retorna 401 para assinatura ausente, malformada, inválida, expirada ou segredo ausente', async () => {
        const absentHeader = makeReply();
        await receberYCloudWebhook(
            makeRequest(inboundBody(), null),
            absentHeader,
        );
        expect(absentHeader.status).toHaveBeenCalledWith(401);

        const malformedHeader = makeReply();
        await receberYCloudWebhook(
            makeRequest(inboundBody(), 'malformed'),
            malformedHeader,
        );
        expect(malformedHeader.status).toHaveBeenCalledWith(401);

        const invalidHeader = makeReply();
        const validRawBody = inboundBody();
        await receberYCloudWebhook(
            makeRequest(
                validRawBody,
                createYCloudSignature('different body', webhookSecret),
            ),
            invalidHeader,
        );
        expect(invalidHeader.status).toHaveBeenCalledWith(401);

        const expiredHeader = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                inboundBody(),
                createYCloudSignature(
                    inboundBody(),
                    webhookSecret,
                    Math.floor(Date.now() / 1000) - 301,
                ),
            ),
            expiredHeader,
        );
        expect(expiredHeader.status).toHaveBeenCalledWith(401);

        const missingSecret = makeReply();
        vi.stubEnv('YCLOUD_WEBHOOK_SECRET', '');
        await receberYCloudWebhook(makeRequest(inboundBody()), missingSecret);
        expect(missingSecret.status).toHaveBeenCalledWith(401);

        const invalidStatusSignature = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                {
                    type: 'whatsapp.message.updated',
                    whatsappMessage: { id: 'ycloud-id', status: 'delivered' },
                },
                null,
            ),
            invalidStatusSignature,
        );
        expect(invalidStatusSignature.status).toHaveBeenCalledWith(401);
        expect(registerMock).not.toHaveBeenCalled();
    });

    it('processes repeated wamid once and ACKs duplicate', async () => {
        const reply = makeReply();
        const duplicateReply = makeReply();
        registerMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);
        await receberYCloudWebhook(makeRequest(inboundBody()), duplicateReply);

        expect(registerMock).toHaveBeenCalledWith('ycloud', 'wamid-1');
        expect(reply.status).toHaveBeenCalledWith(200);
        expect(duplicateReply.status).toHaveBeenCalledWith(200);
        expect(processMock).toHaveBeenCalledTimes(1);
    });

    it('ignores inbound messages while Evolution is active', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Mensagem recebida ignorada: provedor ativo não é ycloud',
        );
        log.mockRestore();
    });

    it('accepts the inbound message when YCloud is active', async () => {
        const reply = makeReply();

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).toHaveBeenCalledWith('ycloud', 'wamid-1');
        expect(ignoredMock).toHaveBeenCalledWith('5511999999999');
        expect(processMock).toHaveBeenCalledTimes(1);
    });

    it('ignores disallowed inbound before claim and processing', async () => {
        ignoredMock.mockResolvedValueOnce(true);
        const reply = makeReply();

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
    });

    it('returns 500 when disallow lookup fails before ACK', async () => {
        ignoredMock.mockRejectedValueOnce(new Error('database unavailable'));
        const reply = makeReply();

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
    });

    it('registra mídia não textual e despacha após ACK', async () => {
        const reply = makeReply();
        const order: string[] = [];
        processMock.mockImplementation(async () => {
            order.push('processamento');
        });
        vi.mocked(reply.send).mockImplementation(() => {
            order.push('ack');
            return reply;
        });

        await receberYCloudWebhook(
            makeRequest(
                inboundBody({
                    wamid: 'image-1',
                    type: 'image',
                    text: undefined,
                    image: { id: 'media-1' },
                }),
            ),
            reply,
        );

        expect(registerMock).toHaveBeenCalledWith('ycloud', 'image-1');
        expect(order).toEqual(['ack', 'processamento']);
        expect(processMock).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'non_text',
                rawType: 'image',
                text: null,
            }),
        );
    });

    it('ignora tipo YCloud desconhecido dentro da allowlist sem registrar ID', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511999999999');
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                inboundBody({
                    wamid: 'reaction-1',
                    type: 'reaction',
                    reaction: { message_id: 'wamid-old', emoji: '👍' },
                }),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Tipo de mensagem ignorado',
            {
                provider: 'ycloud',
                rawType: 'reaction',
                motivo: 'tipo_ignorado',
            },
        );
        log.mockRestore();
    });

    it('keeps interactive replies ignored when the feature flag is off', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', '');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(interactiveReplyBody('button')),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Tipo de mensagem ignorado',
            {
                provider: 'ycloud',
                rawType: 'interactive',
                motivo: 'tipo_ignorado',
            },
        );
        info.mockRestore();
    });

    it('does not deduplicate or forward replies outside the interactive allowlist', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '5511888888888');
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(interactiveReplyBody('button')),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
    });

    it('deduplicates enabled interactive replies and dispatches only to the no-handler path', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(interactiveReplyBody('list', 'row-id', 'reply-wamid')),
            reply,
        );

        expect(ignoredMock).toHaveBeenCalledWith('5511999999999');
        expect(registerMock).toHaveBeenCalledWith('ycloud', 'reply-wamid');
        expect(processMock).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'interactive_reply',
                interactiveReply: {
                    replyType: 'list',
                    replyId: 'row-id',
                    replyTitle: 'Escolha',
                },
            }),
            { ativo: true, motivo: 'todos' },
        );
        expect(sendTextMock).not.toHaveBeenCalled();
        expect(optOutMock).not.toHaveBeenCalled();
        expect(reply.status).toHaveBeenCalledWith(200);
    });

    it('does not dispatch duplicate enabled interactive replies', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        registerMock.mockResolvedValueOnce(false);
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(interactiveReplyBody('button')),
            reply,
        );

        expect(registerMock).toHaveBeenCalledWith(
            'ycloud',
            'interactive-reply-wamid',
        );
        expect(processMock).not.toHaveBeenCalled();
    });

    it('não registra log de tipo desconhecido fora da allowlist', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                inboundBody({
                    wamid: 'reaction-outside',
                    type: 'reaction',
                }),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(ignoredMock).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Tipo de mensagem ignorado',
            expect.anything(),
        );
        log.mockRestore();
    });

    it('does not query disallow list for inbound outside active allowlist', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const reply = makeReply();

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(ignoredMock).not.toHaveBeenCalled();
        expect(registerMock).not.toHaveBeenCalled();
    });

    it('ACKs before processing promise finishes', async () => {
        const reply = makeReply();
        const order: string[] = [];
        let finish!: () => void;
        vi.mocked(reply.send).mockImplementation(() => {
            order.push('ack');
            return reply;
        });
        processMock.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    order.push('processing');
                    finish = resolve;
                }),
        );

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(order).toEqual(['ack', 'processing']);
        finish();
    });

    it('returns 200 for unknown events and echoes without database processing', async () => {
        const unknownReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(JSON.stringify({ type: 'whatsapp.message.deleted' })),
            unknownReply,
        );
        expect(unknownReply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();

        const echoReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.smb.message.echoes',
                    whatsappSMBMessage: { wamid: 'echo-1' },
                }),
            ),
            echoReply,
        );
        expect(echoReply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
    });

    it('processes status events without allowlist or disallow-list filtering', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const reply = makeReply();
        const event = {
            type: 'whatsapp.message.updated',
            whatsappMessage: {
                id: 'ycloud-message-id',
                wamid: 'wamid-message-id',
                status: 'delivered',
            },
        };

        await receberYCloudWebhook(makeRequest(event), reply);

        expect(statusMock).toHaveBeenCalledWith({
            kind: 'status',
            id: 'ycloud-message-id',
            wamid: 'wamid-message-id',
            status: 'delivered',
            errorCode: null,
            errorMessage: null,
        });
        expect(ignoredMock).not.toHaveBeenCalled();
        expect(reply.status).toHaveBeenCalledWith(200);
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it('returns 500 when status persistence fails transiently', async () => {
        statusMock.mockRejectedValueOnce(new Error('database unavailable'));
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.message.updated',
                whatsappMessage: { id: 'ycloud-id', status: 'read' },
            }),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Falha ao processar status de mensagem.',
        );
        log.mockRestore();
    });

    it('logs and acknowledges echo even when Evolution is active', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.smb.message.echoes',
                    whatsappSMBMessage: { wamid: 'echo-2' },
                }),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Estrutura de eco recebida',
            expect.objectContaining({
                eventKeys: ['type', 'whatsappSMBMessage'],
                messageKeys: ['wamid'],
                messageIdPresent: true,
            }),
        );
        log.mockRestore();
    });

    it('deduplicates real YCloud echo and registers takeover once', async () => {
        const body = {
            id: 'event-1',
            type: 'whatsapp.smb.message.echoes',
            apiVersion: 'v1',
            createTime: '2026-10-12T21:00:00.000Z',
            whatsappMessage: {
                id: 'message-1',
                wamid: 'wamid-real-1',
                status: 'sent',
                from: '+5511888888888',
                to: '+5511999999999',
                type: 'text',
                text: { body: 'não deve ser usado' },
                sendTime: '2026-10-12T21:00:01.000Z',
            },
        };
        const firstReply = makeReply();
        await receberYCloudWebhook(makeRequest(body), firstReply);

        expect(takeoverMock).toHaveBeenCalledWith(
            '5511999999999',
            'wamid-real-1',
            new Date('2026-10-12T21:00:01.000Z'),
        );

        takeoverMock.mockResolvedValueOnce(false);
        const retryReply = makeReply();
        await receberYCloudWebhook(makeRequest(body), retryReply);

        expect(takeoverMock).toHaveBeenCalledTimes(2);
        expect(takeoverMock).toHaveBeenLastCalledWith(
            '5511999999999',
            'wamid-real-1',
            new Date('2026-10-12T21:00:01.000Z'),
        );
        expect(retryReply.status).toHaveBeenCalledWith(200);
    });

    it('ignora eco fora da allowlist e eco sem destinatário', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const outsideReply = makeReply();
        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: {
                    wamid: 'outside-1',
                    to: '5511999999999',
                    type: 'text',
                },
            }),
            outsideReply,
        );
        expect(registerMock).not.toHaveBeenCalled();
        expect(takeoverMock).not.toHaveBeenCalled();
        expect(ignoredMock).not.toHaveBeenCalled();
        expect(outsideReply.status).toHaveBeenCalledWith(200);

        vi.stubEnv('WHATSAPP_ALLOWLIST', '');
        const noToReply = makeReply();
        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: { wamid: 'without-to', toUserId: 'user-1' },
            }),
            noToReply,
        );
        expect(takeoverMock).not.toHaveBeenCalled();
        expect(noToReply.status).toHaveBeenCalledWith(200);
    });

    it('ignores disallowed echo before takeover transaction', async () => {
        ignoredMock.mockResolvedValueOnce(true);
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: {
                    wamid: 'ignored-echo',
                    to: '+5511999999999',
                    type: 'text',
                },
            }),
            reply,
        );

        expect(ignoredMock).toHaveBeenCalledWith('5511999999999');
        expect(reply.status).toHaveBeenCalledWith(200);
        expect(takeoverMock).not.toHaveBeenCalled();
    });

    it('returns 500 when disallow lookup for echo fails', async () => {
        ignoredMock.mockRejectedValueOnce(new Error('database unavailable'));
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: {
                    wamid: 'failed-lookup-echo',
                    to: '+5511999999999',
                    type: 'text',
                },
            }),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(takeoverMock).not.toHaveBeenCalled();
    });

    it('responde 500 quando takeover transacional falha', async () => {
        takeoverMock.mockRejectedValueOnce(new Error('falha de banco'));
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: {
                    wamid: 'failed-takeover',
                    to: '5511999999999',
                    type: 'text',
                },
            }),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(500);
    });

    it('does not run Gemini for username-only sender', async () => {
        const reply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'wamid-username',
                        fromUserId: 'username-123',
                        type: 'text',
                        text: { body: 'Olá' },
                    },
                }),
            ),
            reply,
        );

        expect(usernameMock).toHaveBeenCalledWith('username-123');
        expect(processMock).not.toHaveBeenCalled();
    });

    it('allows listed phone and ignores unlisted phone before idempotency', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '+55 (11) 99999-9999, 5511888888888');
        const listedReply = makeReply();
        await receberYCloudWebhook(makeRequest(inboundBody()), listedReply);

        expect(registerMock).toHaveBeenCalledWith('ycloud', 'wamid-1');
        expect(processMock).toHaveBeenCalledTimes(1);

        vi.clearAllMocks();
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const unlistedReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'unlisted-id',
                        from: '5511777777777',
                        type: 'text',
                        text: { body: 'Olá' },
                    },
                }),
            ),
            unlistedReply,
        );

        expect(unlistedReply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(usernameMock).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Mensagem ignorada pela lista de teste',
        );
        log.mockRestore();
    });

    it('canonicalizes legacy mobile allowlist entry and ignores username-only sender', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '551198765432');
        const listedReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'legacy-mobile',
                        from: '5511998765432',
                        type: 'text',
                        text: { body: 'Olá' },
                    },
                }),
            ),
            listedReply,
        );
        expect(registerMock).toHaveBeenCalledWith('ycloud', 'legacy-mobile');
        expect(processMock).toHaveBeenCalledTimes(1);

        vi.clearAllMocks();
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const usernameReply = makeReply();
        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'username-id',
                        fromUserId: 'username-private',
                        type: 'text',
                        text: { body: 'Olá' },
                    },
                }),
            ),
            usernameReply,
        );

        expect(usernameReply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(usernameMock).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Mensagem ignorada pela lista de teste',
        );
        log.mockRestore();
    });

    it('keeps username handling when allowlist is disabled', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '  ');

        await receberYCloudWebhook(
            makeRequest(
                JSON.stringify({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'username-id',
                        fromUserId: 'username-123',
                        type: 'text',
                        text: { body: 'Olá' },
                    },
                }),
            ),
            makeReply(),
        );

        expect(registerMock).toHaveBeenCalledWith('ycloud', 'username-id');
        expect(usernameMock).toHaveBeenCalledWith('username-123');
    });

    it('returns 500 and skips processing when idempotency registration fails', async () => {
        const errorLog = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const reply = makeReply();
        registerMock.mockRejectedValue(new Error('database error'));

        await receberYCloudWebhook(makeRequest(inboundBody()), reply);

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(processMock).not.toHaveBeenCalled();
        expect(errorLog).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Falha ao registrar ID da mensagem processada.',
        );
        errorLog.mockRestore();
    });

    it('records opt-out before claim and sends confirmation outside Gemini/escalation flow', async () => {
        const order: string[] = [];
        findClientMock.mockImplementation(async () => {
            order.push('lookup');
            return { id: 'cliente-1' } as never;
        });
        optOutMock.mockImplementation(async () => {
            order.push('optout');
        });
        registerMock.mockImplementation(async () => {
            order.push('claim');
            return true;
        });
        const reply = makeReply();
        vi.mocked(reply.send).mockImplementation(() => {
            order.push('ack');
            return reply;
        });
        sendTextMock.mockImplementation(async () => {
            order.push('confirmation');
        });

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais'),
            ),
            reply,
        );

        expect(order).toEqual([
            'lookup',
            'optout',
            'claim',
            'ack',
            'confirmation',
        ]);
        expect(optOutMock).toHaveBeenCalledWith('cliente-1', expect.any(Date));
        expect(registerMock).toHaveBeenCalledWith('ycloud', 'button-wamid-1');
        expect(sendTextMock).toHaveBeenCalledWith(
            '5511999999999',
            REATIVACAO_TEXTO_CONFIRMACAO_OPTOUT,
        );
        expect(processMock).not.toHaveBeenCalled();
    });

    it('persists opt-out even when customer is absent and still confirms', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        findClientMock.mockResolvedValue(null);
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais'),
            ),
            reply,
        );

        expect(optOutMock).not.toHaveBeenCalled();
        expect(registerMock).toHaveBeenCalledWith('ycloud', 'button-wamid-1');
        expect(sendTextMock).toHaveBeenCalledWith(
            '5511999999999',
            REATIVACAO_TEXTO_CONFIRMACAO_OPTOUT,
        );
        expect(warn).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Opt-out recebido para telefone sem cliente cadastrado.',
            { telefone: '*********9999' },
        );
        warn.mockRestore();
    });

    it('does not confirm opt-out when persistence fails', async () => {
        const errorLog = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        optOutMock.mockRejectedValueOnce(new Error('database unavailable'));
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais'),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(500);
        expect(registerMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
        expect(errorLog).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Falha ao registrar opt-out de marketing.',
            { telefone: '*********9999' },
        );
        errorLog.mockRestore();
    });

    it('does not send a second opt-out confirmation when claim is duplicate', async () => {
        registerMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        const body = buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais');

        await receberYCloudWebhook(makeRequest(body), makeReply());
        await receberYCloudWebhook(makeRequest(body), makeReply());

        expect(optOutMock).toHaveBeenCalledTimes(2);
        expect(registerMock).toHaveBeenCalledTimes(2);
        expect(sendTextMock).toHaveBeenCalledTimes(1);
    });

    it('routes reactivation booking reply as synthetic text with original wamid', async () => {
        const reply = makeReply();
        const order: string[] = [];
        vi.mocked(reply.send).mockImplementation(() => {
            order.push('ack');
            return reply;
        });
        processMock.mockImplementation(async () => {
            order.push('process');
        });

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_AGENDAR, 'Quero agendar'),
            ),
            reply,
        );

        expect(registerMock).toHaveBeenCalledWith('ycloud', 'button-wamid-1');
        expect(order).toEqual(['ack', 'process']);
        expect(processMock).toHaveBeenCalledWith(
            expect.objectContaining({
                messageId: 'button-wamid-1',
                kind: 'text',
                text: REATIVACAO_TEXTO_SINTETICO,
            }),
        );
        expect(sendTextMock).not.toHaveBeenCalled();
    });

    it('lets disallow list block reactivation buttons before opt-out or claim', async () => {
        ignoredMock.mockResolvedValueOnce(true);
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais'),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(findClientMock).not.toHaveBeenCalled();
        expect(optOutMock).not.toHaveBeenCalled();
        expect(registerMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
    });

    it('lets allowlist block reactivation buttons before disallow lookup', async () => {
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(
                buttonBody(REATIVACAO_PAYLOAD_OPTOUT, 'Não receber mais'),
            ),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(ignoredMock).not.toHaveBeenCalled();
        expect(findClientMock).not.toHaveBeenCalled();
        expect(registerMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
    });

    it('discards unknown button without claim or response', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const reply = makeReply();

        await receberYCloudWebhook(
            makeRequest(buttonBody('future:payload', 'Outro botão')),
            reply,
        );

        expect(reply.status).toHaveBeenCalledWith(200);
        expect(registerMock).not.toHaveBeenCalled();
        expect(processMock).not.toHaveBeenCalled();
        expect(optOutMock).not.toHaveBeenCalled();
        expect(sendTextMock).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(
            '[YCLOUD WEBHOOK] Tipo de mensagem ignorado',
            expect.objectContaining({
                rawType: 'button',
                motivo: 'tipo_ignorado',
            }),
        );
        info.mockRestore();
    });
});
