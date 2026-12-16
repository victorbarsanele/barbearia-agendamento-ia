import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ESCALATION_MOTIVOS,
    descreverMotivoEscalonamento,
    type EscalationMotivo,
} from './escalation-reason';
import { enviarNotificacaoWhatsApp } from './whatsapp-notification.service';

const API_KEY = 'ycloud-api-key-test';

beforeEach(() => {
    vi.stubEnv('YCLOUD_API_KEY', API_KEY);
    vi.stubEnv('YCLOUD_FROM_NUMBER', '+5511888888888');
    vi.stubEnv('SIMULACAO_WEBHOOK', '');
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: vi.fn().mockResolvedValue({
                id: 'ycloud-template-message-1',
                status: 'accepted',
            }),
        }),
    );
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('enviarNotificacaoWhatsApp', () => {
    it('renders the legacy rescheduling text exactly in Evolution mode', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        vi.stubEnv('EVOLUTION_API_KEY', 'evolution-test-key');
        vi.stubEnv('EVOLUTION_API_URL', 'https://evolution.example.test');
        vi.stubEnv('BARBER_PHONE', '5511222333444');

        const text = await enviarNotificacaoWhatsApp(
            'reagendamento',
            '5511999999999',
            {
                nomeCliente: 'Ana',
                novaData: '10/10/2026',
                novoHorario: '15:00',
                novoHorarioCompleto: 'sexta-feira, 10/10 às 15:00',
                servico: 'Corte',
                contatoBarbeiro: '5511222333444',
            },
        );

        expect(text).toBe(
            [
                'Olá Ana! Seu agendamento foi remarcado pelo barbeiro.',
                'Nova data: 10/10/2026',
                'Novo horário: 15:00 (horário de Brasília)',
                'Serviço: Corte',
                'Dúvidas? Entre em contato com o barbeiro: 5511222333444',
            ].join('\n'),
        );
        expect(fetch).toHaveBeenCalledWith(
            'https://evolution.example.test/message/sendText/barbearia',
            expect.objectContaining({
                body: JSON.stringify({
                    number: '5511999999999',
                    text,
                }),
            }),
        );
    });

    it('sends YCloud notification template with sanitized ordered parameters', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await enviarNotificacaoWhatsApp('reagendamento', '5511999999999', {
            nomeCliente: '  Ana\t Silva\n',
            novaData: '10/10/2026',
            novoHorario: '15:00',
            novoHorarioCompleto: 'sexta-feira, 10/10 às 15:00',
            servico: 'Corte',
            contatoBarbeiro: '5511222333444',
        });

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toMatchObject({
            type: 'template',
            template: {
                name: 'aviso_reagendamento',
                language: { code: 'pt_BR' },
                components: [
                    {
                        type: 'body',
                        parameters: [
                            { type: 'text', text: 'Ana Silva' },
                            {
                                type: 'text',
                                text: 'sexta-feira, 10/10 às 15:00',
                            },
                            { type: 'text', text: 'Corte' },
                            { type: 'text', text: '5511222333444' },
                        ],
                    },
                ],
            },
        });
    });

    it('accepts legacy template notification response without an ID', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.mocked(fetch).mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: vi.fn().mockResolvedValue({ status: 'accepted' }),
        } as unknown as Response);

        await expect(
            enviarNotificacaoWhatsApp('cancelamento', '5511999999999', {
                nomeCliente: 'Ana',
                data: '10/10/2026',
                horario: '15:00',
                dataHoraCompleta: '10/10 às 15:00',
                servico: 'Corte',
                contatoBarbeiro: '5511222333444',
            }),
        ).resolves.toBeNull();
    });

    it('uses cancellation template with name, date/time, service and barber contact', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await enviarNotificacaoWhatsApp('cancelamento', '5511999999999', {
            nomeCliente: 'Ana',
            data: '10/10/2026',
            horario: '15:00',
            dataHoraCompleta: '10/10 às 15:00',
            servico: 'Corte',
            contatoBarbeiro: '5511222333444',
        });

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        const body = JSON.parse(String(init?.body));
        expect(body.template.name).toBe('aviso_cancelamento');
        expect(body.template.components[0].parameters).toEqual([
            { type: 'text', text: 'Ana' },
            { type: 'text', text: '10/10 às 15:00' },
            { type: 'text', text: 'Corte' },
            { type: 'text', text: '5511222333444' },
        ]);
    });

    it('sends last-minute booking template with ordered sanitized parameters', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await enviarNotificacaoWhatsApp(
            'agendamento_ultima_hora',
            '5511222333444',
            {
                nomeCliente: '  Ana\t\n    Silva  ',
                servicos: 'Corte    +   Barba',
                horario: '09:14',
                minutos: '14',
            },
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body))).toMatchObject({
            type: 'template',
            template: {
                name: 'aviso_agendamento_ultima_hora',
                language: { code: 'pt_BR' },
                components: [
                    {
                        type: 'body',
                        parameters: [
                            { type: 'text', text: 'Ana Silva' },
                            { type: 'text', text: 'Corte + Barba' },
                            { type: 'text', text: '09:14' },
                            { type: 'text', text: '14' },
                        ],
                    },
                ],
            },
        });
    });

    it('does not send last-minute template when a required parameter is empty', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await expect(
            enviarNotificacaoWhatsApp(
                'agendamento_ultima_hora',
                '5511222333444',
                {
                    nomeCliente: ' \n\t ',
                    servicos: 'Corte',
                    horario: '09:14',
                    minutos: '14',
                },
            ),
        ).rejects.toThrow('Parâmetro obrigatório de notificação vazio.');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('builds equivalent legacy text for last-minute booking notifications', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        vi.stubEnv('EVOLUTION_API_KEY', 'evolution-test-key');
        vi.stubEnv('EVOLUTION_API_URL', 'https://evolution.example.test');

        const text = await enviarNotificacaoWhatsApp(
            'agendamento_ultima_hora',
            '5511222333444',
            {
                nomeCliente: 'Ana Silva',
                servicos: 'Corte + Barba',
                horario: '09:14',
                minutos: '14',
            },
        );

        expect(text).toBe(
            'Novo agendamento de última hora: Ana Silva (Corte + Barba) às 09:14, daqui a 14 minutos. Confira na agenda do painel!',
        );
    });

    it('sends last-minute cancellation template with ordered parameters', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await enviarNotificacaoWhatsApp(
            'cancelamento_ultima_hora',
            '5511222333444',
            {
                nomeCliente: '  Ana\n  Silva ',
                servicos: 'Corte + Barba',
                horario: '15:30',
                minutos: '95',
            },
        );

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(JSON.parse(String(init?.body)).template).toEqual({
            name: 'aviso_cancelamento_ultima_hora',
            language: { code: 'pt_BR' },
            components: [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', text: 'Ana Silva' },
                        { type: 'text', text: 'Corte + Barba' },
                        { type: 'text', text: '15:30' },
                        { type: 'text', text: '95' },
                    ],
                },
            ],
        });
    });

    it('does not send last-minute cancellation template with an empty parameter', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');

        await expect(
            enviarNotificacaoWhatsApp(
                'cancelamento_ultima_hora',
                '5511222333444',
                {
                    nomeCliente: 'Ana',
                    servicos: ' ',
                    horario: '15:30',
                    minutos: '95',
                },
            ),
        ).rejects.toThrow('Parâmetro obrigatório de notificação vazio.');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('builds legacy text for last-minute cancellation notifications', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        vi.stubEnv('EVOLUTION_API_KEY', 'evolution-test-key');
        vi.stubEnv('EVOLUTION_API_URL', 'https://evolution.example.test');

        const text = await enviarNotificacaoWhatsApp(
            'cancelamento_ultima_hora',
            '5511222333444',
            {
                nomeCliente: 'Ana Silva',
                servicos: 'Corte + Barba',
                horario: '15:30',
                minutos: '95',
            },
        );

        expect(text).toBe(
            'Cancelamento de última hora: Ana Silva desmarcou Corte + Barba das 15:30, que começaria em 95 minutos. O horário está livre na agenda do painel.',
        );
    });

    it('does not call YCloud for template notification in simulation mode', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('SIMULACAO_WEBHOOK', 'true');
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});

        await enviarNotificacaoWhatsApp('atendimento_humano', '5511222333444', {
            nomeCliente: 'Nome privado',
            telefoneCliente: '5511999999999',
            motivo: 'PRIVATE MESSAGE',
        });

        expect(fetch).not.toHaveBeenCalled();
        expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE MESSAGE');
        expect(JSON.stringify(log.mock.calls)).not.toContain('5511999999999');
        expect(JSON.stringify(log.mock.calls)).not.toContain('Nome privado');
        log.mockRestore();
    });

    it('substitutes empty values and limits sanitized template parameters to 200 chars', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        await enviarNotificacaoWhatsApp('atendimento_humano', '5511222333444', {
            nomeCliente: '',
            telefoneCliente: '',
            motivo: `  ${'x'.repeat(220)}  `,
        });

        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        const body = JSON.parse(String(init?.body));
        expect(body.template.name).toBe('aviso_atendimento_humano_v2');
        expect(body.template.components[0].parameters).toEqual([
            { type: 'text', text: 'não informado' },
            { type: 'text', text: 'não informado' },
            { type: 'text', text: 'x'.repeat(200) },
        ]);
    });

    it('normalizes and truncates the client name without splitting surrogate pairs', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        const longName = `${'a'.repeat(59)}😀b`;

        await enviarNotificacaoWhatsApp('atendimento_humano', '5511222333444', {
            nomeCliente: '  Ana\t   Silva\n  ',
            telefoneCliente: '5511999999999',
            motivo: 'pedido de atendimento humano',
        });

        const [, normalizedInit] = vi.mocked(fetch).mock.calls[0]!;
        const normalizedBody = JSON.parse(String(normalizedInit?.body));
        expect(normalizedBody.template.components[0].parameters[0]).toEqual({
            type: 'text',
            text: 'Ana Silva',
        });

        await enviarNotificacaoWhatsApp('atendimento_humano', '5511222333444', {
            nomeCliente: `  ${longName}  `,
            telefoneCliente: '5511999999999',
            motivo: 'pedido de atendimento humano',
        });

        const [, truncatedInit] = vi.mocked(fetch).mock.calls[1]!;
        const truncatedBody = JSON.parse(String(truncatedInit?.body));
        expect(truncatedBody.template.name).toBe('aviso_atendimento_humano_v2');
        expect(truncatedBody.template.components[0].parameters[0]).toEqual({
            type: 'text',
            text: `${'a'.repeat(59)}😀`,
        });
        expect(
            Array.from(truncatedBody.template.components[0].parameters[0].text),
        ).toHaveLength(60);
    });

    it('sends a readable description without a duplicated reason prefix for every escalation reason', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        const descriptions: Record<EscalationMotivo, string> = {
            palavra_chave: 'pedido de atendimento humano',
            confusao_explicita: 'cliente demonstrou confusão',
            sem_progresso: 'conversa sem progresso',
            limite_de_cota: 'sistema atingiu limite de uso da API',
            agendamento_recorrente: 'cliente quer pacote de cortes recorrentes',
            interesse_pacote: 'cliente interessado em pacote de serviços',
        };

        for (const motivo of ESCALATION_MOTIVOS) {
            const description = descreverMotivoEscalonamento(motivo);
            expect(description).toBe(descriptions[motivo]);
            expect(description.toLowerCase()).not.toContain('motivo:');
            expect(description).not.toContain(motivo);

            await enviarNotificacaoWhatsApp(
                'atendimento_humano',
                '5511222333444',
                {
                    nomeCliente: 'Ana Silva',
                    telefoneCliente: '5511999999999',
                    motivo: description,
                },
            );

            const [, init] = vi.mocked(fetch).mock.calls.at(-1)!;
            const body = JSON.parse(String(init?.body));
            const parameters = body.template.components[0].parameters as Array<{
                text: string;
            }>;
            expect(parameters.map(({ text }) => text)).toEqual([
                'Ana Silva',
                '5511999999999',
                description,
            ]);
            expect(parameters.some(({ text }) => /motivo:/i.test(text))).toBe(
                false,
            );
        }
    });

    it('does not block a notification caller when YCloud fails', async () => {
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.mocked(fetch).mockResolvedValueOnce({
            ok: false,
            status: 503,
            json: vi.fn().mockResolvedValue({ message: 'unavailable' }),
        } as unknown as Response);

        await expect(
            enviarNotificacaoWhatsApp('cancelamento', '5511999999999', {
                nomeCliente: 'Ana',
                data: '10/10/2026',
                horario: '15:00',
                dataHoraCompleta: '10/10 às 15:00',
                servico: 'Corte',
                contatoBarbeiro: 'barbeiro',
            }),
        ).rejects.toThrow('HTTP 503');
    });
});
