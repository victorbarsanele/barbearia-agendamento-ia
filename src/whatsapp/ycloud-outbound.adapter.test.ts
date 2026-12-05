import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendYCloudTemplate, sendYCloudText } from './ycloud-outbound.adapter';
import {
    sendWhatsAppInteractive,
    sendWhatsAppText,
} from './whatsapp-outbound.service';
import type { InteractiveButtons, InteractiveList } from './types';

const API_KEY = 'ycloud-api-key-test';

beforeEach(() => {
    vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
    vi.stubEnv('YCLOUD_API_KEY', API_KEY);
    vi.stubEnv('YCLOUD_FROM_NUMBER', '+5511888888888');
    vi.stubEnv('SIMULACAO_WEBHOOK', '');
    vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', '');
    vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '');
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: vi.fn().mockResolvedValue({
                id: 'template-id-1',
                status: 'accepted',
            }),
        }),
    );
});

function buttonMessage(
    overrides: Partial<InteractiveButtons> = {},
): InteractiveButtons {
    return {
        type: 'buttons',
        body: 'Escolha uma opção',
        buttons: [{ id: 'continue', title: 'Continuar' }],
        ...overrides,
    };
}

function listMessage(
    overrides: Partial<InteractiveList> = {},
): InteractiveList {
    return {
        type: 'list',
        body: 'Escolha um horário',
        buttonLabel: 'Ver opções',
        rows: [{ id: 'morning', title: 'Manhã' }],
        ...overrides,
    };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('YCloud outbound adapter', () => {
    it('sends interactive reply buttons with safe metadata-only logs', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await sendWhatsAppInteractive(
            '5511999999999',
            buttonMessage({
                buttons: [
                    { id: 'yes', title: 'Sim' },
                    { id: 'no', title: 'Não' },
                ],
            }),
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toEqual({
            from: '+5511888888888',
            to: '+5511999999999',
            type: 'interactive',
            interactive: {
                type: 'button',
                body: { text: 'Escolha uma opção' },
                action: {
                    buttons: [
                        { type: 'reply', reply: { id: 'yes', title: 'Sim' } },
                        { type: 'reply', reply: { id: 'no', title: 'Não' } },
                    ],
                },
            },
        });
        expect(info).toHaveBeenCalledWith(
            '[YCLOUD] Mensagem interativa aceita',
            { tipo: 'buttons', quantidade: 2, status: 'accepted' },
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain(
            'Escolha uma opção',
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain('5511999999999');
        info.mockRestore();
    });

    it('sends list rows and preserves their IDs exactly', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        const rowId = 'c123456789012345678901234';

        await sendWhatsAppInteractive(
            '5511999999999',
            listMessage({
                buttonLabel: 'Horários',
                sectionTitle: 'Hoje',
                rows: [{ id: rowId, title: '09:00', description: 'Livre' }],
            }),
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toMatchObject({
            type: 'interactive',
            interactive: {
                type: 'list',
                body: { text: 'Escolha um horário' },
                action: {
                    button: 'Horários',
                    sections: [
                        {
                            title: 'Hoje',
                            rows: [
                                {
                                    id: rowId,
                                    title: '09:00',
                                    description: 'Livre',
                                },
                            ],
                        },
                    ],
                },
            },
        });
    });

    it('sanitizes visible text but never rewrites interactive IDs', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        const internalId = 'c123456789012345678901234';

        await sendWhatsAppInteractive(
            '5511999999999',
            buttonMessage({
                body: `Escolha ${internalId} agora`,
                buttons: [{ id: internalId, title: `Continuar ${internalId}` }],
            }),
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toMatchObject({
            interactive: {
                body: { text: 'Escolha agora' },
                action: {
                    buttons: [
                        { reply: { id: internalId, title: 'Continuar' } },
                    ],
                },
            },
        });
    });

    it('rejects interactive sends while disabled before making a request', async () => {
        await expect(
            sendWhatsAppInteractive('5511999999999', buttonMessage()),
        ).rejects.toMatchObject({
            name: 'WhatsAppInteractiveError',
            code: 'disabled',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('enforces the active allowlist before making an interactive request', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_ALLOWLIST', '5511888888888');

        await expect(
            sendWhatsAppInteractive('5511999999999', buttonMessage()),
        ).rejects.toMatchObject({
            name: 'WhatsAppInteractiveError',
            code: 'recipient_not_allowlisted',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('enforces the interactive-only allowlist before making a request', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_ALLOWLIST', '');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '5511888888888');

        await expect(
            sendWhatsAppInteractive('5511999999999', buttonMessage()),
        ).rejects.toMatchObject({
            name: 'WhatsAppInteractiveError',
            code: 'recipient_not_allowlisted',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('rejects unsupported providers and invalid recipients without network calls', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        await expect(
            sendWhatsAppInteractive('5511999999999', buttonMessage()),
        ).rejects.toMatchObject({ code: 'unsupported_provider' });

        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        await expect(
            sendWhatsAppInteractive('invalid', buttonMessage()),
        ).rejects.toMatchObject({ code: 'invalid_recipient' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        ['button body', buttonMessage({ body: 'x'.repeat(1025) })],
        [
            'empty sanitized body',
            buttonMessage({ body: 'c123456789012345678901234' }),
        ],
        [
            'button title',
            buttonMessage({ buttons: [{ id: 'id', title: 'x'.repeat(21) }] }),
        ],
        [
            'button count',
            buttonMessage({
                buttons: Array.from({ length: 4 }, (_, index) => ({
                    id: `id-${index}`,
                    title: `B${index}`,
                })),
            }),
        ],
        [
            'button ID',
            buttonMessage({ buttons: [{ id: 'x'.repeat(201), title: 'Ok' }] }),
        ],
        ['list body', listMessage({ body: 'x'.repeat(1025) })],
        ['list label', listMessage({ buttonLabel: 'x'.repeat(21) })],
        ['section title', listMessage({ sectionTitle: 'x'.repeat(25) })],
        [
            'row title',
            listMessage({ rows: [{ id: 'id', title: 'x'.repeat(25) }] }),
        ],
        [
            'row description',
            listMessage({
                rows: [{ id: 'id', title: 'Ok', description: 'x'.repeat(73) }],
            }),
        ],
        [
            'row count',
            listMessage({
                rows: Array.from({ length: 11 }, (_, index) => ({
                    id: `id-${index}`,
                    title: 'Ok',
                })),
            }),
        ],
    ])(
        'rejects %s above provider limits without sending',
        async (_field, message) => {
            vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
            await expect(
                sendWhatsAppInteractive('5511999999999', message),
            ).rejects.toMatchObject({
                name: 'WhatsAppInteractiveError',
                code: 'invalid_message',
            });
            expect(fetch).not.toHaveBeenCalled();
        },
    );

    it('accepts all documented content and item limits exactly', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        await sendWhatsAppInteractive(
            '5511999999999',
            buttonMessage({
                body: 'b'.repeat(1024),
                buttons: [{ id: 'i'.repeat(200), title: 't'.repeat(20) }],
            }),
        );
        await sendWhatsAppInteractive(
            '5511999999999',
            listMessage({
                body: 'b'.repeat(1024),
                buttonLabel: 'l'.repeat(20),
                sectionTitle: 's'.repeat(24),
                rows: Array.from({ length: 10 }, (_, index) => ({
                    id: `row-${index}`,
                    title: 't'.repeat(24),
                    description: 'd'.repeat(72),
                })),
            }),
        );

        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('sends text to sendDirectly with API key and E.164 sender and recipient', async () => {
        await sendWhatsAppText('5511999999999@s.whatsapp.net', 'Olá');

        expect(fetch).toHaveBeenCalledWith(
            'https://api.ycloud.com/v2/whatsapp/messages/sendDirectly',
            expect.objectContaining({
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-API-Key': API_KEY,
                },
                body: JSON.stringify({
                    from: '+5511888888888',
                    to: '+5511999999999',
                    type: 'text',
                    text: { body: 'Olá', preview_url: false },
                }),
            }),
        );
    });

    it('logs only the YCloud timing phase and duration when enabled', async () => {
        vi.stubEnv('CONFIRMATION_TIMING_ENABLED', 'true');
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await sendWhatsAppText('5511999999999', 'mensagem privada');

        expect(info).toHaveBeenCalledWith(
            'confirmation_timing',
            expect.objectContaining({
                phase: 'envio_ycloud',
                durationMs: expect.any(Number),
            }),
        );
        const timingFields = info.mock.calls.find(
            ([event]) => event === 'confirmation_timing',
        )?.[1] as Record<string, unknown>;
        expect(Object.keys(timingFields).sort()).toEqual([
            'durationMs',
            'phase',
        ]);
        expect(JSON.stringify(timingFields)).not.toContain('5511999999999');
        expect(JSON.stringify(timingFields)).not.toContain('mensagem privada');
    });

    it('sends template parameters in order and uses pt_BR', async () => {
        const result = await sendYCloudTemplate(
            '5511999999999',
            'aviso_reagendamento',
            [
                { type: 'text', text: 'Ana' },
                { type: 'text', text: 'sexta-feira, 10/10 às 15:00' },
            ],
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toEqual({
            from: '+5511888888888',
            to: '+5511999999999',
            type: 'template',
            template: {
                name: 'aviso_reagendamento',
                language: { code: 'pt_BR' },
                components: [
                    {
                        type: 'body',
                        parameters: [
                            { type: 'text', text: 'Ana' },
                            {
                                type: 'text',
                                text: 'sexta-feira, 10/10 às 15:00',
                            },
                        ],
                    },
                ],
            },
        });
        expect(result).toEqual({ id: 'template-id-1', status: 'accepted' });
    });

    it('sends quick reply components without an empty body component', async () => {
        await sendYCloudTemplate(
            '5511999999999',
            'notificar_inativo',
            [],
            [
                {
                    type: 'button',
                    sub_type: 'quick_reply',
                    index: 0,
                    parameters: [
                        { type: 'payload', payload: 'reativacao:agendar' },
                    ],
                },
                {
                    type: 'button',
                    sub_type: 'quick_reply',
                    index: 1,
                    parameters: [
                        { type: 'payload', payload: 'reativacao:optout' },
                    ],
                },
            ],
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toMatchObject({
            type: 'template',
            template: {
                name: 'notificar_inativo',
                language: { code: 'pt_BR' },
                components: [
                    {
                        type: 'button',
                        sub_type: 'quick_reply',
                        index: 0,
                        parameters: [
                            { type: 'payload', payload: 'reativacao:agendar' },
                        ],
                    },
                    {
                        type: 'button',
                        sub_type: 'quick_reply',
                        index: 1,
                        parameters: [
                            { type: 'payload', payload: 'reativacao:optout' },
                        ],
                    },
                ],
            },
        });
        expect(
            JSON.parse(String(init?.body)).template.components,
        ).not.toContainEqual(expect.objectContaining({ type: 'body' }));
    });

    it('returns template response without an ID when provider omits it', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: vi.fn().mockResolvedValue({ status: 'accepted' }),
            }),
        );

        await expect(
            sendYCloudTemplate('5511999999999', 'notificar_inativo', [], []),
        ).resolves.toEqual({ status: 'accepted' });
    });

    it('rejects non-2xx without logging or including the request body', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 400,
                json: vi.fn().mockResolvedValue({
                    code: 'bad_request',
                    message: 'invalid parameter',
                }),
            }),
        );

        const failure = sendYCloudText('5511999999999', 'PRIVATE MESSAGE');
        await expect(failure).rejects.toThrow(
            /HTTP 400; código bad_request; mensagem invalid parameter/,
        );
        await failure.catch((error: Error) => {
            expect(error.message).not.toContain('PRIVATE MESSAGE');
        });
    });

    it('keeps invalid recipient and missing sender configuration errors out of network catch', async () => {
        await expect(sendYCloudText('invalid number', 'text')).rejects.toThrow(
            'Número de WhatsApp inválido.',
        );
        expect(fetch).not.toHaveBeenCalled();

        vi.stubEnv('YCLOUD_FROM_NUMBER', '');
        await expect(sendYCloudText('5511999999999', 'text')).rejects.toThrow(
            'YCLOUD_FROM_NUMBER não configurado.',
        );
        expect(fetch).not.toHaveBeenCalled();
    });

    it('throws on 2xx failed status and masks long digit sequences', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: vi.fn().mockResolvedValue({
                    status: 'failed',
                    code: 'failure',
                    message: 'Rejected for +5511999999999',
                }),
            }),
        );

        await expect(
            sendYCloudText('5511999999999', 'PRIVATE MESSAGE'),
        ).rejects.toThrow(
            'Falha no envio YCloud: status failed; código failure; mensagem Rejected for [número].',
        );
    });

    it('accepts unreadable 2xx body and logs only safe response metadata', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: vi.fn().mockRejectedValue(new Error('unreadable')),
            }),
        );
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
            sendYCloudText('5511999999999', 'PRIVATE MESSAGE'),
        ).resolves.toBeUndefined();

        expect(info).toHaveBeenCalledWith(
            '[YCLOUD] Envio aceito | id: ausente | status: ausente',
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain('5511999999999');
        expect(JSON.stringify(info.mock.calls)).not.toContain(
            'PRIVATE MESSAGE',
        );
        info.mockRestore();
    });

    it('logs accepted ID and status without recipient or message', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: vi.fn().mockResolvedValue({
                    id: 'outbound-id',
                    status: 'sent',
                }),
            }),
        );
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});

        await sendYCloudText('5511999999999', 'PRIVATE MESSAGE');

        expect(info).toHaveBeenCalledWith(
            '[YCLOUD] Envio aceito | id: outbound-id | status: sent',
        );
        expect(JSON.stringify(info.mock.calls)).not.toContain('5511999999999');
        expect(JSON.stringify(info.mock.calls)).not.toContain(
            'PRIVATE MESSAGE',
        );
        info.mockRestore();
    });

    it('aborts request after 15 seconds', async () => {
        vi.useFakeTimers();
        vi.stubGlobal(
            'fetch',
            vi.fn(
                (_url: string | URL | Request, init?: RequestInit) =>
                    new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () =>
                            reject(new Error('aborted')),
                        );
                    }),
            ),
        );

        const pending = sendYCloudText('5511999999999', 'Olá');
        const rejected = expect(pending).rejects.toThrow(
            'Timeout no envio YCloud após 15000 ms.',
        );
        await vi.advanceTimersByTimeAsync(15_000);
        await rejected;
    });

    it('simulation mode does not call API or log message text', async () => {
        vi.stubEnv('SIMULACAO_WEBHOOK', 'true');
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});

        await sendWhatsAppText('5511999999999', 'PRIVATE MESSAGE');

        expect(fetch).not.toHaveBeenCalled();
        expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE MESSAGE');
        expect(JSON.stringify(log.mock.calls)).toContain('9999');
        log.mockRestore();
    });
});
