import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveButtons, InteractiveList } from '../whatsapp/types';

const mocks = vi.hoisted(() => ({
    buscar: vi.fn(),
    cancelar: vi.fn(),
    atualizar: vi.fn(),
    enviarInterativa: vi.fn(),
    enviarTexto: vi.fn(),
    addToHistory: vi.fn(),
    esquecer: vi.fn(),
    avisarBarbeiro: vi.fn(),
}));

vi.mock('./gemini.service', () => ({
    addToHistory: mocks.addToHistory,
    buscarAgendamentosAtivosFuturosPorTelefone: mocks.buscar,
    esquecerConfirmacaoRecente: mocks.esquecer,
    formatarDataComDiaDaSemana: (date: Date) => `<${date.toISOString()}>`,
    sendWhatsAppText: mocks.enviarTexto,
}));
vi.mock('./agendamento.service', () => ({
    atualizar: mocks.atualizar,
    cancelar: mocks.cancelar,
}));
vi.mock('./aviso-cancelamento-barbeiro.service', () => ({
    avisarBarbeiroCancelamento: mocks.avisarBarbeiro,
}));
vi.mock('../whatsapp/whatsapp-outbound.service', () => ({
    sendWhatsAppInteractive: mocks.enviarInterativa,
}));

import { AppError } from '../lib/app-error';
import {
    InMemoryInteractiveFlowStateStore,
    getInteractiveFlowStateStore,
    setInteractiveFlowStateStore,
} from './interactive-flow-state.store';
import {
    confirmarTroca,
    enviarMeusHorarios,
    pedirCancelamentoPeloLembrete,
    perguntarTroca,
    processarAcaoMeusHorarios,
    validarTroca,
} from './interactive-my-appointments.service';

const phone = '5511999999999';

function agendamento(overrides: Record<string, unknown> = {}) {
    return {
        id: 'ag1',
        clienteId: 'cli1',
        servicoId: 'svc1',
        status: 'AGENDADO',
        concluido: false,
        // 15:30 em Brasília, sábado.
        dataHoraInicio: new Date('2026-12-12T18:30:00.000Z'),
        servico: { nome: 'Corte social' },
        servicoAdicional: null,
        ...overrides,
    };
}

function ultimaInterativa<T = InteractiveButtons>(): T {
    return mocks.enviarInterativa.mock.lastCall![1] as T;
}

const confirmar = {
    type: 'cancel-confirm',
    appointmentId: 'ag1',
    dateTime: '202612121530',
} as const;

beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv('WHATSAPP_INTERACTIVE_RESCHEDULE_ENABLED', '');
    setInteractiveFlowStateStore(new InMemoryInteractiveFlowStateStore());
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.buscar.mockResolvedValue([agendamento()]);
});

describe('enviarMeusHorarios', () => {
    it('sem agendamentos: avisa e oferece agendar', async () => {
        mocks.buscar.mockResolvedValue([]);

        await enviarMeusHorarios(phone);

        expect(ultimaInterativa()).toEqual({
            type: 'buttons',
            body: 'Você não tem horários agendados.',
            buttons: [{ id: 'menu:agendar', title: 'Agendar' }],
        });
    });

    it('um agendamento: mostra os dados e só o botão de desmarcar', async () => {
        await enviarMeusHorarios(phone);

        expect(ultimaInterativa()).toEqual({
            type: 'buttons',
            body: 'Seu próximo horário: Corte social, <2026-12-12T18:30:00.000Z>.',
            buttons: [{ id: 'can:ag1', title: 'Desmarcar' }],
        });
        expect(mocks.addToHistory).toHaveBeenCalledWith(
            phone,
            'model',
            expect.stringContaining('Corte social'),
        );
    });

    it('vários: lista dentro dos limites do WhatsApp, no máximo 10', async () => {
        mocks.buscar.mockResolvedValue(
            Array.from({ length: 12 }, (_, index) =>
                agendamento({
                    id: `ag${index}`,
                    servico: { nome: 'S'.repeat(90) },
                }),
            ),
        );

        await enviarMeusHorarios(phone);

        const lista = ultimaInterativa<InteractiveList>();
        expect(lista.type).toBe('list');
        expect(lista.rows).toHaveLength(10);
        expect(lista.rows[0]).toMatchObject({
            id: 'ag:ag0',
            title: 'Sáb 12/12 às 15:30',
        });
        for (const row of lista.rows) {
            expect(Array.from(row.title).length).toBeLessThanOrEqual(24);
            expect(Array.from(row.description!).length).toBeLessThanOrEqual(72);
        }
    });

    it('ignora agendamentos concluídos', async () => {
        mocks.buscar.mockResolvedValue([
            agendamento({ concluido: true }),
            agendamento({ id: 'ag2', status: 'CONCLUIDO' }),
        ]);

        await enviarMeusHorarios(phone);

        expect(ultimaInterativa().body).toBe(
            'Você não tem horários agendados.',
        );
    });

    it('falha na consulta: avisa em vez de dizer que não há horários', async () => {
        mocks.buscar.mockRejectedValue(new Error('db'));

        await enviarMeusHorarios(phone);

        expect(mocks.enviarInterativa).not.toHaveBeenCalled();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Não consegui consultar'),
        );
    });
});

describe('processarAcaoMeusHorarios', () => {
    it('escolha na lista mostra o agendamento com desmarcar', async () => {
        await processarAcaoMeusHorarios(phone, {
            type: 'appointment',
            appointmentId: 'ag1',
        });

        expect(ultimaInterativa().body).toContain('Horário escolhido:');
        expect(ultimaInterativa().buttons[0]!.id).toBe('can:ag1');
    });

    it('desmarcar pede confirmação e não cancela', async () => {
        mocks.buscar.mockResolvedValue([
            agendamento({ servicoAdicional: { nome: 'Sobrancelha' } }),
        ]);

        await processarAcaoMeusHorarios(phone, {
            type: 'cancel-ask',
            appointmentId: 'ag1',
        });

        expect(mocks.cancelar).not.toHaveBeenCalled();
        expect(mocks.esquecer).toHaveBeenCalledWith(phone);
        expect(ultimaInterativa().body).toMatch(
            /^Desmarcar Corte social.*sobrancelha.*\?$/i,
        );
        expect(ultimaInterativa().buttons).toEqual([
            { id: 'cok:ag1:202612121530', title: 'Sim, desmarcar' },
            { id: 'cno:ag1', title: 'Manter horário' },
        ]);
    });

    it('confirmar cancela só o agendamento, sem aviso nem lote', async () => {
        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.cancelar).toHaveBeenCalledOnce();
        expect(mocks.cancelar).toHaveBeenCalledWith('ag1');
        expect(ultimaInterativa().body).toContain('Horário desmarcado:');
    });

    it('avisa o barbeiro com o agendamento gravado, uma vez só', async () => {
        const cancelado = { ...agendamento(), status: 'CANCELADO' };
        mocks.cancelar.mockResolvedValue(cancelado);

        await processarAcaoMeusHorarios(phone, confirmar);
        mocks.buscar.mockResolvedValue([]);
        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.avisarBarbeiro).toHaveBeenCalledExactlyOnceWith(cancelado);
    });

    it('clique repetido não cancela de novo', async () => {
        await processarAcaoMeusHorarios(phone, confirmar);
        mocks.buscar.mockResolvedValue([]);
        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.cancelar).toHaveBeenCalledOnce();
        expect(ultimaInterativa().body).toContain('não está mais ativo');
    });

    it('horário alterado depois do botão: não cancela e mostra o atual', async () => {
        mocks.buscar.mockResolvedValue([
            agendamento({ dataHoraInicio: new Date('2026-12-15T13:00:00Z') }),
        ]);

        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.cancelar).not.toHaveBeenCalled();
        expect(ultimaInterativa().body).toContain('2026-12-15T13:00');
    });

    it('agendamento que não é do telefone: não cancela', async () => {
        mocks.buscar.mockResolvedValue([agendamento({ id: 'outro' })]);

        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.buscar).toHaveBeenCalledWith(phone);
        expect(mocks.cancelar).not.toHaveBeenCalled();
    });

    it('manter responde e não cancela', async () => {
        await processarAcaoMeusHorarios(phone, {
            type: 'cancel-keep',
            appointmentId: 'ag1',
        });

        expect(mocks.cancelar).not.toHaveBeenCalled();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('está mantido'),
        );
    });

    it('falha ao cancelar: não afirma que desmarcou', async () => {
        mocks.cancelar.mockRejectedValue(new Error('db'));

        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.avisarBarbeiro).not.toHaveBeenCalled();
        expect(mocks.enviarInterativa).not.toHaveBeenCalled();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Não consegui desmarcar'),
        );
    });

    it('cancelou mas o envio com botão falhou: confirma em texto', async () => {
        mocks.enviarInterativa.mockRejectedValue(new Error('ycloud'));

        await processarAcaoMeusHorarios(phone, confirmar);

        expect(mocks.enviarTexto).toHaveBeenCalledOnce();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Horário desmarcado:'),
        );
    });

    it('não registra o telefone completo em log', async () => {
        await processarAcaoMeusHorarios(phone, confirmar);

        expect(
            JSON.stringify(vi.mocked(console.info).mock.calls),
        ).not.toContain(phone);
    });
});

describe('troca de horário', () => {
    const acao = {
        type: 'reschedule-confirm',
        appointmentId: 'ag1',
        from: '202612121530',
        to: '202612151000',
    } as const;

    it('mostra Reagendar só com a flag ativa', async () => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ALLOWLIST', '');
        vi.stubEnv('WHATSAPP_INTERACTIVE_RESCHEDULE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_RESCHEDULE_ALLOWLIST', '');

        await enviarMeusHorarios(phone);

        expect(ultimaInterativa().buttons).toEqual([
            { id: 'rea:ag1', title: 'Reagendar' },
            { id: 'can:ag1', title: 'Desmarcar' },
        ]);
    });

    it('agendamento de outro telefone: recusa, limpa o estado e mostra o atual', async () => {
        getInteractiveFlowStateStore().set(phone, {
            serviceId: 'r~outro',
            etapa: 'dia',
        });

        await expect(validarTroca(phone, 'outro')).resolves.toBe(false);

        expect(ultimaInterativa().body).toContain('não está mais ativo');
        expect(getInteractiveFlowStateStore().get(phone)).toBeNull();
    });

    it('pergunta antes de trocar e mantém o estado para um "sim" digitado', async () => {
        await perguntarTroca(phone, 'ag1', '2026-12-15', '10:00');

        expect(mocks.atualizar).not.toHaveBeenCalled();
        expect(mocks.esquecer).toHaveBeenCalledWith(phone);
        expect(ultimaInterativa()).toEqual({
            type: 'buttons',
            body: 'Trocar Corte social de <2026-12-12T18:30:00.000Z> para <2026-12-15T13:00:00.000Z>?',
            buttons: [
                {
                    id: 'rok:ag1:202612121530:202612151000',
                    title: 'Confirmar troca',
                },
                { id: 'dia:r~ag1:20261215', title: 'Outro horário' },
                { id: 'cno:ag1', title: 'Manter horário' },
            ],
        });
        expect(getInteractiveFlowStateStore().get(phone)).toMatchObject({
            serviceId: 'r~ag1',
            data: '2026-12-15',
            etapa: 'confirmacao_troca',
        });
    });

    it('confirma: grava o novo horário com o mesmo serviço', async () => {
        await expect(confirmarTroca(phone, acao)).resolves.toBe('respondido');

        expect(mocks.atualizar).toHaveBeenCalledOnce();
        expect(mocks.atualizar).toHaveBeenCalledWith('ag1', {
            clienteId: 'cli1',
            servicoId: 'svc1',
            dataHoraInicio: '2026-12-15T10:00:00-03:00',
            status: 'AGENDADO',
            origem: 'GEMINI',
        });
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            'Horário alterado: Corte social, <2026-12-15T13:00:00.000Z>.',
        );
    });

    it('clique repetido ou horário já movido: não grava', async () => {
        mocks.buscar.mockResolvedValue([
            agendamento({ dataHoraInicio: new Date('2026-12-15T13:00:00Z') }),
        ]);

        await expect(confirmarTroca(phone, acao)).resolves.toBe('respondido');

        expect(mocks.atualizar).not.toHaveBeenCalled();
        expect(ultimaInterativa().body).toContain('2026-12-15T13:00');
    });

    it.each([409, 422])('recusa do servidor %i: devolve recusado', async (status) => {
        mocks.atualizar.mockRejectedValue(new AppError('ocupado', status));

        await expect(confirmarTroca(phone, acao)).resolves.toBe('recusado');

        expect(mocks.enviarTexto).not.toHaveBeenCalled();
    });

    it('falha técnica: não afirma que trocou', async () => {
        mocks.atualizar.mockRejectedValue(new AppError('db', 500));

        await expect(confirmarTroca(phone, acao)).resolves.toBe('respondido');

        expect(mocks.enviarTexto).toHaveBeenCalledOnce();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Não consegui trocar'),
        );
    });

    it('gravou mas o envio falhou: não diz que a troca falhou', async () => {
        mocks.enviarTexto.mockRejectedValue(new Error('ycloud'));

        await expect(confirmarTroca(phone, acao)).rejects.toThrow('ycloud');

        expect(mocks.enviarTexto).toHaveBeenCalledOnce();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            expect.stringContaining('Horário alterado:'),
        );
    });
});

describe('pedirCancelamentoPeloLembrete', () => {
    beforeEach(() => {
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '');
        vi.stubEnv('WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ALLOWLIST', '');
    });

    it('pergunta antes de desmarcar e abandona a escolha em andamento', async () => {
        getInteractiveFlowStateStore().set(phone, {
            serviceId: 'svc1',
            etapa: 'dia',
        });

        await pedirCancelamentoPeloLembrete(phone, 'ag1');

        expect(mocks.cancelar).not.toHaveBeenCalled();
        expect(ultimaInterativa().buttons.map((botao) => botao.id)).toEqual([
            'cok:ag1:202612121530',
            'cno:ag1',
        ]);
        expect(getInteractiveFlowStateStore().get(phone)).toBeNull();
    });

    it('agendamento de outro telefone ou inativo: avisa e não oferece desmarcar', async () => {
        mocks.buscar.mockResolvedValue([]);

        await pedirCancelamentoPeloLembrete(phone, 'ag1');

        expect(ultimaInterativa().body).toContain('não está mais ativo');
        expect(ultimaInterativa().buttons).toEqual([
            { id: 'menu:agendar', title: 'Agendar' },
        ]);
    });

    it.each([
        'WHATSAPP_INTERACTIVE_ENABLED',
        'WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED',
    ])('sem %s, orienta a digitar', async (flag) => {
        vi.stubEnv(flag, 'false');

        await pedirCancelamentoPeloLembrete(phone, 'ag1');

        expect(mocks.enviarInterativa).not.toHaveBeenCalled();
        expect(mocks.enviarTexto).toHaveBeenCalledWith(
            phone,
            'Para desmarcar, me escreva: quero desmarcar meu horário.',
        );
    });
});
