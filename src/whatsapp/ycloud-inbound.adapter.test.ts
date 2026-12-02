import { describe, expect, it } from 'vitest';
import {
    canonicalizeYCloudPhone,
    parseYCloudWebhookEvent,
} from './ycloud-inbound.adapter';
import {
    REATIVACAO_PAYLOAD_AGENDAR,
    REATIVACAO_PAYLOAD_OPTOUT,
} from './ycloud-reativacao';

describe('YCloud inbound adapter', () => {
    it('parses inbound text and canonicalizes phone with or without plus', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-1',
                    from: '+5511999999999',
                    type: 'text',
                    text: { body: 'Olá' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                provider: 'ycloud',
                messageId: 'wamid-1',
                phone: '5511999999999',
                kind: 'text',
                rawType: 'text',
                text: 'Olá',
                isGroup: false,
                isFromMe: false,
            },
        });
        expect(canonicalizeYCloudPhone('5511999999999')).toBe('5511999999999');
        expect(canonicalizeYCloudPhone('+19999999999')).toBe('5519999999999');
    });

    it('falls back from wamid to id and leaves non-text messages without text', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    id: 'fallback-id',
                    from: '5511999999999',
                    type: 'image',
                    image: {},
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                messageId: 'fallback-id',
                kind: 'non_text',
                rawType: 'image',
                text: null,
                media: null,
            },
        });
    });

    it('preserves YCloud audio metadata without changing non-text classification', () => {
        const result = parseYCloudWebhookEvent({
            type: 'whatsapp.inbound_message.received',
            whatsappInboundMessage: {
                wamid: 'wamid-audio',
                from: '5511999999999',
                type: 'audio',
                audio: {
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/audio-1?sig=synthetic&payload=test',
                    id: 'audio-1',
                    sha256: 'c2ludGhldGljLXNoYTI1Ng==',
                    mime_type: 'audio/ogg; codecs=opus',
                },
            },
        });

        expect(result).toMatchObject({
            kind: 'message',
            message: {
                kind: 'non_text',
                rawType: 'audio',
                text: null,
                media: {
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/audio-1?sig=synthetic&payload=test',
                    id: 'audio-1',
                    sha256: 'c2ludGhldGljLXNoYTI1Ng==',
                    mimeType: 'audio/ogg; codecs=opus',
                },
            },
        });
    });

    it('preserves full image metadata including link and caption', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-image',
                    from: '5511999999999',
                    type: 'image',
                    image: {
                        id: 'img-1',
                        link: 'https://api.ycloud.com/v2/whatsapp/media/download/img-1?sig=x',
                        mime_type: 'image/jpeg',
                        sha256: 'abc',
                        caption: 'segue o pix',
                    },
                },
            }),
        ).toMatchObject({
            message: {
                kind: 'non_text',
                rawType: 'image',
                text: null,
                media: {
                    id: 'img-1',
                    link: 'https://api.ycloud.com/v2/whatsapp/media/download/img-1?sig=x',
                    mimeType: 'image/jpeg',
                    sha256: 'abc',
                    filename: null,
                    caption: 'segue o pix',
                },
            },
        });
    });

    it('keeps image media with only an id when link and caption are absent', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-image-2',
                    from: '5511999999999',
                    type: 'image',
                    image: { id: 'img-2', mime_type: 'image/png' },
                },
            }),
        ).toMatchObject({
            message: {
                media: {
                    id: 'img-2',
                    link: null,
                    mimeType: 'image/png',
                    sha256: null,
                    caption: null,
                },
            },
        });
    });

    it('preserves full document metadata including filename', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-doc',
                    from: '5511999999999',
                    type: 'document',
                    document: {
                        id: 'doc-1',
                        link: 'https://api.ycloud.com/v2/whatsapp/media/download/doc-1?sig=x',
                        mime_type: 'application/pdf',
                        sha256: 'def',
                        filename: 'comprovante.pdf',
                        caption: 'pago',
                    },
                },
            }),
        ).toMatchObject({
            message: {
                kind: 'non_text',
                rawType: 'document',
                media: {
                    id: 'doc-1',
                    mimeType: 'application/pdf',
                    sha256: 'def',
                    filename: 'comprovante.pdf',
                    caption: 'pago',
                },
            },
        });
    });

    it.each([
        ['button_reply', 'button_reply', 'button', 'reply-button-1'],
        ['list_reply', 'list_reply', 'list', 'reply-row-1'],
    ] as const)(
        'parses interactive %s replies without interpreting their IDs',
        (_name, subtype, replyType, replyId) => {
            expect(
                parseYCloudWebhookEvent({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: 'interactive-reply-1',
                        from: '5511999999999',
                        type: 'interactive',
                        interactive: {
                            type: subtype,
                            [subtype]: { id: replyId, title: 'Escolha' },
                        },
                    },
                }),
            ).toMatchObject({
                kind: 'message',
                message: {
                    kind: 'interactive_reply',
                    rawType: 'interactive',
                    interactiveReply: {
                        replyType,
                        replyId,
                        replyTitle: 'Escolha',
                    },
                },
            });
        },
    );

    it.each(['', '   ', 'x'.repeat(201)])(
        'keeps interactive replies with invalid IDs unknown (%s)',
        (replyId) => {
            const result = parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'interactive-reply-invalid',
                    from: '5511999999999',
                    type: 'interactive',
                    interactive: {
                        type: 'list_reply',
                        list_reply: { id: replyId, title: 'Escolha' },
                    },
                },
            });

            expect(result).toMatchObject({
                kind: 'message',
                message: { kind: 'unknown', rawType: 'interactive' },
            });
        },
    );

    it('accepts a reply ID at the shared 200-character limit', () => {
        const replyId = 'x'.repeat(200);
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'interactive-reply-limit',
                    from: '5511999999999',
                    type: 'interactive',
                    interactive: {
                        type: 'button_reply',
                        button_reply: { id: replyId, title: 'Escolha' },
                    },
                },
            }),
        ).toMatchObject({
            message: {
                kind: 'interactive_reply',
                interactiveReply: { replyId },
            },
        });
    });

    it('keeps unsupported interactive replies unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'interactive-flow-reply',
                    from: '5511999999999',
                    type: 'interactive',
                    interactive: { type: 'nfm_reply', nfm_reply: {} },
                },
            }),
        ).toMatchObject({
            message: { kind: 'unknown', rawType: 'interactive' },
        });
    });

    it('tolerates document without link, filename or caption and ignores invalid field types', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-doc-2',
                    from: '5511999999999',
                    type: 'document',
                    document: {
                        id: 'doc-2',
                        mime_type: 'application/pdf',
                        filename: 42,
                        caption: {},
                    },
                },
            }),
        ).toMatchObject({
            message: {
                kind: 'non_text',
                media: {
                    id: 'doc-2',
                    link: null,
                    filename: null,
                    caption: null,
                },
            },
        });
    });

    it('returns null media for image or document with a non-object payload field', () => {
        for (const [type, value] of [
            ['image', 'x'],
            ['document', null],
        ] as const) {
            expect(
                parseYCloudWebhookEvent({
                    type: 'whatsapp.inbound_message.received',
                    whatsappInboundMessage: {
                        wamid: `wamid-bad-${type}`,
                        from: '5511999999999',
                        type,
                        [type]: value,
                    },
                }),
            ).toMatchObject({ message: { kind: 'non_text', media: null } });
        }
    });

    it('parses reactivation quick replies using payload and original context ID', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-wamid-1',
                    from: '5511999999999',
                    type: 'button',
                    button: {
                        payload: REATIVACAO_PAYLOAD_AGENDAR,
                        text: 'Quero agendar',
                    },
                    context: { id: 'template-wamid-1' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                messageId: 'button-wamid-1',
                kind: 'button_reply',
                buttonReply: {
                    payload: REATIVACAO_PAYLOAD_AGENDAR,
                    text: 'Quero agendar',
                    contextId: 'template-wamid-1',
                    action: 'agendar',
                },
            },
        });
    });

    it.each([
        ['lembrete:confirmar:agendamento-1', 'confirmar'],
        ['lembrete:remarcar:agendamento-2', 'remarcar'],
    ] as const)('parses dynamic reminder payload %s', (payload, action) => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-reminder-1',
                    from: '5511999999999',
                    type: 'button',
                    button: { payload, text: 'label ignorado' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'button_reply',
                buttonReply: {
                    action: {
                        type: 'lembrete',
                        action,
                        agendamentoId: payload.split(':')[2],
                    },
                },
            },
        });
    });

    it.each([
        'lembrete:confirmar:',
        'lembrete:confirmar:id:extra',
        'lembrete:outro:agendamento-1',
    ])('does not parse malformed reminder payload %s', (payload) => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-reminder-invalid',
                    from: '5511999999999',
                    type: 'button',
                    button: { payload, text: 'Confirmar' },
                },
            }),
        ).toMatchObject({ kind: 'message', message: { kind: 'unknown' } });
    });

    it('falls back to trimmed case-insensitive button label when payload is unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-wamid-2',
                    from: '5511999999999',
                    type: 'button',
                    button: {
                        payload: 'future:payload',
                        text: '  QUERO AGENDAR  ',
                    },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'button_reply',
                buttonReply: { action: 'agendar' },
            },
        });
    });

    it('resolves opt-out label when payload is empty', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-wamid-3',
                    from: '5511999999999',
                    type: 'button',
                    button: { payload: '', text: ' Não receber mais ' },
                    context: { id: 'template-wamid-2' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'button_reply',
                buttonReply: {
                    payload: null,
                    contextId: 'template-wamid-2',
                    action: 'optout',
                },
            },
        });
    });

    it('classifies button with unknown payload and label as unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'button-wamid-4',
                    from: '5511999999999',
                    type: 'button',
                    button: { payload: 'future:payload', text: 'Outro botão' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'unknown',
                rawType: 'button',
                buttonReply: { action: null },
            },
        });
    });

    it('normalizes missing or invalid audio metadata to null', () => {
        const result = parseYCloudWebhookEvent({
            type: 'whatsapp.inbound_message.received',
            whatsappInboundMessage: {
                wamid: 'wamid-audio-invalid',
                from: '5511999999999',
                type: 'audio',
                audio: {
                    link: '',
                    id: 123,
                    sha256: {},
                    mime_type: null,
                },
            },
        });

        expect(result).toMatchObject({
            kind: 'message',
            message: {
                kind: 'non_text',
                media: {
                    link: null,
                    id: null,
                    sha256: null,
                    mimeType: null,
                },
            },
        });
    });

    it.each([
        'image',
        'video',
        'audio',
        'document',
        'sticker',
        'location',
        'contacts',
        'contact',
    ])('classifies YCloud %s as non-text', (type) => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: `wamid-${type}`,
                    from: '5511999999999',
                    type,
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'non_text',
                rawType: type,
                text: null,
            },
        });
    });

    it.each([
        'reaction',
        'interactive',
        'order',
        'system',
        'request_welcome',
        'future_type',
    ])('classifies YCloud %s as unknown', (type) => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: `wamid-${type}`,
                    from: '5511999999999',
                    type,
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'unknown',
                rawType: type,
                text: null,
                media: null,
            },
        });
    });

    it('preserves unsupported subtype while classifying as unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-unsupported',
                    from: '5511999999999',
                    type: 'unsupported',
                    unsupported: { type: 'poll_update' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                kind: 'unknown',
                rawType: 'unsupported',
                rawSubtype: 'poll_update',
            },
        });
    });

    it('classifies text without valid body as unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-empty-text',
                    from: '5511999999999',
                    type: 'text',
                    text: {},
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: { kind: 'unknown', rawType: 'text', text: null },
        });
    });

    it('classifies missing YCloud type as unknown', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-unknown',
                    from: '5511999999999',
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: { kind: 'unknown', rawType: null, text: null },
        });
    });

    it('keeps alternate user identifier when phone is absent', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.inbound_message.received',
                whatsappInboundMessage: {
                    wamid: 'wamid-2',
                    fromUserId: 'username-123',
                    type: 'text',
                    text: { body: 'Olá' },
                },
            }),
        ).toMatchObject({
            kind: 'message',
            message: {
                phone: null,
                alternateUserId: 'username-123',
                text: 'Olá',
            },
        });
    });

    it('inserts ninth digit for legacy mobile and preserves landline and 13 digits', () => {
        expect(canonicalizeYCloudPhone('551198765432')).toBe('5511998765432');
        expect(canonicalizeYCloudPhone('551123456789')).toBe('551123456789');
        expect(canonicalizeYCloudPhone('5511998765432')).toBe('5511998765432');
    });

    it('parses echoes and status updates, ignoring unknown event types', () => {
        expect(
            parseYCloudWebhookEvent({
                id: 'event-1',
                type: 'whatsapp.smb.message.echoes',
                apiVersion: 'v1',
                createTime: '2026-10-12T21:00:00.000Z',
                whatsappMessage: {
                    id: 'echo-id',
                    wamid: 'wamid-echo-id',
                    status: 'sent',
                    from: '+5511888888888',
                    to: '+5511999999999',
                    type: 'text',
                    text: { body: 'conteúdo não deve ser logado' },
                    sendTime: '2026-10-12T21:00:01.000Z',
                    toUserId: 'username-ignored',
                },
            }),
        ).toMatchObject({
            kind: 'echo',
            messageId: 'wamid-echo-id',
            phone: '5511999999999',
            sendTime: new Date('2026-10-12T21:00:01.000Z'),
            messageType: 'text',
        });
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.smb.message.echoes',
                whatsappSMBMessage: {
                    id: 'fallback-id',
                    to: '5511999999999',
                    type: 'text',
                    sendTime: '2026-10-12T21:00:00.000Z',
                },
            }),
        ).toMatchObject({
            kind: 'echo',
            messageId: 'fallback-id',
            phone: '5511999999999',
        });
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.message.updated',
                whatsappMessage: {
                    id: 'ycloud-message-id',
                    wamid: 'wamid-message-id',
                    status: 'failed',
                    errorCode: 131000,
                    errorMessage: 'Temporary provider error',
                },
            }),
        ).toEqual({
            kind: 'status',
            id: 'ycloud-message-id',
            wamid: 'wamid-message-id',
            status: 'failed',
            errorCode: '131000',
            errorMessage: 'Temporary provider error',
        });
        expect(
            parseYCloudWebhookEvent({ type: 'whatsapp.message.deleted' }),
        ).toEqual({ kind: 'ignored' });
    });

    it('keeps echo without recipient as a no-op payload', () => {
        expect(
            parseYCloudWebhookEvent({
                type: 'whatsapp.smb.message.echoes',
                whatsappMessage: {
                    wamid: 'without-to',
                    toUserId: 'username-only',
                    type: 'text',
                },
            }),
        ).toMatchObject({
            kind: 'echo',
            messageId: 'without-to',
            phone: null,
            sendTime: null,
        });
    });
});
