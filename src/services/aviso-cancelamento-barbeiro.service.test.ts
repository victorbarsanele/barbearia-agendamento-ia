import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enviar: vi.fn() }));
vi.mock('./whatsapp-notification.service', () => ({
    enviarNotificacaoWhatsApp: mocks.enviar,
}));

import { avisarBarbeiroCancelamento } from './aviso-cancelamento-barbeiro.service';

const barbeiro = '5511987654321';
const agora = new Date('2026-12-16T15:00:00.000Z');

function cancelado(antecedenciaMs: number) {
    return {
        id: 'ag1',
        dataHoraInicio: new Date(agora.getTime() + antecedenciaMs),
        cliente: { nome: 'João Silva' },
        servico: { nome: 'Corte' },
        servicoAdicional: { nome: 'Sobrancelha' },
    };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(agora);
    mocks.enviar.mockReset().mockResolvedValue(null);
    vi.stubEnv('AVISO_CANCELAMENTO_BARBEIRO_ENABLED', 'true');
    vi.stubEnv('AVISO_CANCELAMENTO_BARBEIRO_MINUTOS', undefined);
    vi.stubEnv('BARBER_PHONE', barbeiro);
    vi.stubEnv('WHATSAPP_ALLOWLIST', '');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('avisarBarbeiroCancelamento', () => {
    it('com a flag desligada não envia', () => {
        vi.stubEnv('AVISO_CANCELAMENTO_BARBEIRO_ENABLED', undefined);

        avisarBarbeiroCancelamento(cancelado(60 * 60_000));

        expect(mocks.enviar).not.toHaveBeenCalled();
    });

    it('envia com exatamente 3h, com adicional e horário de Brasília', () => {
        avisarBarbeiroCancelamento(cancelado(180 * 60_000));

        expect(mocks.enviar).toHaveBeenCalledExactlyOnceWith(
            'cancelamento_ultima_hora',
            barbeiro,
            {
                nomeCliente: 'João Silva',
                servicos: 'Corte + Sobrancelha',
                horario: '15:00',
                minutos: '180',
            },
        );
    });

    it('não envia um segundo acima de 3h', () => {
        avisarBarbeiroCancelamento(cancelado(180 * 60_000 + 1_000));

        expect(mocks.enviar).not.toHaveBeenCalled();
    });

    it('faltando segundos, informa no mínimo 1 minuto', () => {
        avisarBarbeiroCancelamento(cancelado(20_000));

        expect(mocks.enviar.mock.lastCall![2]).toMatchObject({ minutos: '1' });
    });

    it('respeita o limite configurado', () => {
        vi.stubEnv('AVISO_CANCELAMENTO_BARBEIRO_MINUTOS', '60');

        avisarBarbeiroCancelamento(cancelado(61 * 60_000));

        expect(mocks.enviar).not.toHaveBeenCalled();
    });

    it.each([
        ['', '', 'sem_telefone'],
        ['inválido', '', 'telefone_invalido'],
        [barbeiro, '5511911112222', 'fora_da_allowlist'],
    ])(
        'BARBER_PHONE "%s" e allowlist "%s": pula por %s',
        (telefone, allowlist, motivo) => {
            vi.stubEnv('BARBER_PHONE', telefone);
            vi.stubEnv('WHATSAPP_ALLOWLIST', allowlist);

            avisarBarbeiroCancelamento(cancelado(60 * 60_000));

            expect(mocks.enviar).not.toHaveBeenCalled();
            expect(console.info).toHaveBeenCalledWith(
                '[WHATSAPP] aviso_cancelamento_barbeiro_pulado',
                { agendamentoId: 'ag1', motivo, antecedenciaMin: 60 },
            );
        },
    );

    it('falha de envio é só registrada, sem dados pessoais', async () => {
        mocks.enviar.mockRejectedValue(new Error(`João ${barbeiro}`));

        avisarBarbeiroCancelamento(cancelado(60 * 60_000));
        await vi.runAllTimersAsync();

        expect(console.error).toHaveBeenCalledOnce();
        const log = JSON.stringify(vi.mocked(console.error).mock.calls);
        expect(log).toContain('ag1');
        expect(log).not.toContain('João');
        expect(log).not.toContain(barbeiro);
    });

    it('configuração inválida não lança', () => {
        vi.stubEnv('AVISO_CANCELAMENTO_BARBEIRO_MINUTOS', 'abc');

        expect(() =>
            avisarBarbeiroCancelamento(cancelado(60 * 60_000)),
        ).not.toThrow();
        expect(mocks.enviar).not.toHaveBeenCalled();
        expect(console.error).toHaveBeenCalledOnce();
    });

    it('log de sucesso não traz nome nem telefone completo', async () => {
        avisarBarbeiroCancelamento(cancelado(60 * 60_000));
        await vi.runAllTimersAsync();

        const log = JSON.stringify(vi.mocked(console.info).mock.calls);
        expect(log).toContain('aviso_cancelamento_barbeiro_enviado');
        expect(log).not.toContain('João');
        expect(log).not.toContain(barbeiro);
    });
});
