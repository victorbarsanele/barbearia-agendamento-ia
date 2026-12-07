import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getWhatsAppProvider: vi.fn(),
    interactiveAtivoPara: vi.fn(),
    getWhatsAppAllowlist: vi.fn(),
    sendEvolutionText: vi.fn(),
    sendYCloudText: vi.fn(),
    sendYCloudInteractive: vi.fn(),
    invalidarResumoEnviado: vi.fn(),
    limparResumoEnviado: vi.fn(),
}));

vi.mock('./config', () => ({
    getWhatsAppProvider: mocks.getWhatsAppProvider,
    interactiveAtivoPara: mocks.interactiveAtivoPara,
}));
vi.mock('./allowlist', () => ({
    getWhatsAppAllowlist: mocks.getWhatsAppAllowlist,
}));
vi.mock('./evolution-outbound.adapter', () => ({
    sendWhatsAppText: mocks.sendEvolutionText,
}));
vi.mock('./ycloud-outbound.adapter', () => ({
    sendYCloudText: mocks.sendYCloudText,
    sendYCloudInteractive: mocks.sendYCloudInteractive,
}));
vi.mock('../repositories/pending-agendamento.repository', () => ({
    getPendingAgendamentoRepository: () => ({
        invalidarResumoEnviado: mocks.invalidarResumoEnviado,
    }),
}));

import {
    registrarLimpadorResumoEnviado,
    sendWhatsAppInteractive,
    sendWhatsAppText,
} from './whatsapp-outbound.service';

const firstId = 'c123456789012345678901234';
const secondId = 'c223456789012345678901234';
const recipient = '5511999999999';

beforeEach(() => {
    vi.resetAllMocks();
    mocks.getWhatsAppProvider.mockReturnValue('ycloud');
    mocks.interactiveAtivoPara.mockReturnValue({
        ativo: true,
        motivo: 'todos',
    });
    mocks.getWhatsAppAllowlist.mockReturnValue({
        active: false,
        phones: new Set(),
    });
    mocks.sendEvolutionText.mockResolvedValue(undefined);
    mocks.sendYCloudText.mockResolvedValue(undefined);
    mocks.sendYCloudInteractive.mockResolvedValue(undefined);
    mocks.invalidarResumoEnviado.mockResolvedValue(true);
    registrarLimpadorResumoEnviado(mocks.limparResumoEnviado);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('sendWhatsAppText', () => {
    it.each([
        ['ycloud', 'sendYCloudText'],
        ['evolution', 'sendEvolutionText'],
    ])('envia texto sanitizado para %s', async (provider, adapter) => {
        mocks.getWhatsAppProvider.mockReturnValue(provider);
        const text = `Corte (${firstId}) e Barba (${secondId})`;

        await sendWhatsAppText(recipient, text);

        if (adapter === 'sendYCloudText') {
            expect(mocks.sendYCloudText).toHaveBeenCalledWith(
                recipient,
                'Corte e Barba',
            );
            expect(mocks.sendEvolutionText).not.toHaveBeenCalled();
        } else {
            expect(mocks.sendEvolutionText).toHaveBeenCalledWith(
                recipient,
                'Corte e Barba',
            );
            expect(mocks.sendYCloudText).not.toHaveBeenCalled();
        }
    });

    it('usa frase neutra quando sanitização deixa texto vazio', async () => {
        await sendWhatsAppText(recipient, `  ${firstId}  `);

        expect(mocks.sendYCloudText).toHaveBeenCalledWith(
            recipient,
            'Desculpe, não consegui responder agora. Pode repetir, por favor?',
        );
    });

    it('loga somente quantidade removida, sem texto, destinatário ou IDs', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const text = `Conteúdo privado (${firstId}) e (${secondId})`;

        await sendWhatsAppText(recipient, text);

        expect(info).toHaveBeenCalledTimes(1);
        expect(info).toHaveBeenCalledWith('[WHATSAPP] IDs internos removidos', {
            quantidade: 2,
        });
        const serializedLog = JSON.stringify(info.mock.calls);
        expect(serializedLog).not.toContain(text);
        expect(serializedLog).not.toContain(recipient);
        expect(serializedLog).not.toContain(firstId);
        expect(serializedLog).not.toContain(secondId);
    });

    it('não remove links do Google nem a mensagem neutra', async () => {
        const links = [
            'https://g.page/r/CRZXqxfM7wI-EAE/review',
            'https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4',
            'https://maps.app.goo.gl/AbCdEfGhIjKlMnOp9',
        ];
        for (const link of links) {
            const texto = `Avalie: ${link}`;
            await sendWhatsAppText(recipient, texto);
            expect(mocks.sendYCloudText).toHaveBeenLastCalledWith(
                recipient,
                texto,
            );
        }
        await sendWhatsAppText(recipient, 'Recebi seu comprovante, obrigado!');
        expect(mocks.sendYCloudText).toHaveBeenLastCalledWith(
            recipient,
            'Recebi seu comprovante, obrigado!',
        );
    });

    it('invalida o resumo somente depois do envio e limpa o store', async () => {
        const order: string[] = [];
        mocks.sendYCloudText.mockImplementation(async () => {
            order.push('send');
        });
        mocks.limparResumoEnviado.mockImplementation(() => {
            order.push('clear-store');
        });
        mocks.invalidarResumoEnviado.mockImplementation(async () => {
            order.push('invalidate-persisted');
            return true;
        });

        await sendWhatsAppText(recipient, 'Resposta normal');

        expect(order).toEqual(['send', 'clear-store', 'invalidate-persisted']);
        expect(mocks.limparResumoEnviado).toHaveBeenCalledWith(recipient);
        expect(mocks.invalidarResumoEnviado).toHaveBeenCalledWith(
            recipient,
            expect.any(Date),
        );
    });

    it.each(['resumo', 'lembrete'])(
        'preserva o marcador para envio de %s',
        async () => {
            await sendWhatsAppText(recipient, 'Resumo ou lembrete', {
                preservePendingAgendamento: true,
            });

            expect(mocks.sendYCloudText).toHaveBeenCalledOnce();
            expect(mocks.limparResumoEnviado).not.toHaveBeenCalled();
            expect(mocks.invalidarResumoEnviado).not.toHaveBeenCalled();
        },
    );

    it('não invalida quando o adapter de texto falha', async () => {
        mocks.sendYCloudText.mockRejectedValueOnce(new Error('send failed'));

        await expect(
            sendWhatsAppText(recipient, 'Resposta normal'),
        ).rejects.toThrow('send failed');

        expect(mocks.limparResumoEnviado).not.toHaveBeenCalled();
        expect(mocks.invalidarResumoEnviado).not.toHaveBeenCalled();
    });

    it('invalida após o envio interativo bem-sucedido', async () => {
        const order: string[] = [];
        mocks.sendYCloudInteractive.mockImplementation(async () => {
            order.push('send');
        });
        mocks.limparResumoEnviado.mockImplementation(() => {
            order.push('clear-store');
        });
        mocks.invalidarResumoEnviado.mockImplementation(async () => {
            order.push('invalidate-persisted');
            return true;
        });

        await sendWhatsAppInteractive(recipient, {
            type: 'buttons',
            body: 'Escolha uma opção',
            buttons: [{ id: 'option-1', title: 'Continuar' }],
        });

        expect(order).toEqual(['send', 'clear-store', 'invalidate-persisted']);
        expect(mocks.sendYCloudInteractive).toHaveBeenCalledOnce();
    });
});
