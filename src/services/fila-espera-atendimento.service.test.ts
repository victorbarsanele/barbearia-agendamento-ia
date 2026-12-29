import {
    StatusEntradaFilaEspera,
    StatusOfertaFilaEspera,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveButtons, InteractiveList } from '../whatsapp/types';

const mocks = vi.hoisted(() => ({
    agendamentos: vi.fn(),
    cliente: vi.fn(),
    dias: vi.fn(),
    criar: vi.fn(),
    texto: vi.fn(),
    interativa: vi.fn(),
    atividade: vi.fn(),
    avisarBarbeiro: vi.fn(),
    atualizar: vi.fn(),
    cancelar: vi.fn(),
    notificar: vi.fn(),
    ativa: vi.fn(),
    rascunho: vi.fn(),
}));

vi.mock('./gemini.service', () => ({
    addToHistory: vi.fn(),
    buscarAgendamentosAtivosFuturosPorTelefone: mocks.agendamentos,
    buscarClientePorTelefoneVariantes: mocks.cliente,
    calcularDiasDisponiveisInterativos: mocks.dias,
    criarAgendamentoInterno: mocks.criar,
    formatarDataComDiaDaSemana: (data: Date) => `<${data.toISOString()}>`,
    notificarBarbeiroAgendamentoUltimaHora: mocks.avisarBarbeiro,
    sendWhatsAppText: mocks.texto,
    ultimaAtividadeDaConversa: mocks.atividade,
}));
vi.mock('./agendamento.service', () => ({
    atualizar: mocks.atualizar,
    cancelar: mocks.cancelar,
}));
vi.mock('./fila-espera.service', () => ({
    PERIODO_DA_FILA: {
        m: 'MANHA',
        t: 'TARDE',
        n: 'NOITE',
        a: 'QUALQUER',
    },
}));
vi.mock('../lib/fila-espera-events', () => ({
    notificarFilaEspera: mocks.notificar,
}));
vi.mock('../repositories/pending-agendamento.repository', () => ({
    getPendingAgendamentoRepository: () => ({ obterValido: mocks.rascunho }),
}));
vi.mock('../whatsapp/config', () => ({ isFilaEsperaAtivaPara: mocks.ativa }));
vi.mock('../whatsapp/whatsapp-outbound.service', () => ({
    sendWhatsAppInteractive: mocks.interativa,
}));

import { AppError } from '../lib/app-error';
import {
    setFilaEsperaRepository,
    type FilaEsperaRepository,
} from '../repositories/fila-espera.repository';
import {
    entrarNaFila,
    oferecerFila,
    processarAcaoFila,
    processarCliqueOferta,
    processarNomeDaFila,
    tentarAceitePorTexto,
} from './fila-espera-atendimento.service';
import {
    InMemoryInteractiveFlowStateStore,
    getInteractiveFlowStateStore,
    setInteractiveFlowStateStore,
} from './interactive-flow-state.store';

const phone = '5511999999999';
const DATA = '2027-01-05';
const repo = {
    entrar: vi.fn(),
    encerrarEntrada: vi.fn(),
    obterOferta: vi.fn(),
    obterOfertaAguardando: vi.fn(),
    transicionarOferta: vi.fn(),
    concluirAceite: vi.fn(),
};

function oferta(extra: Record<string, unknown> = {}) {
    return {
        id: 'of1',
        entradaId: 'en1',
        inicio: new Date(Date.now() + 24 * 3_600_000),
        fim: new Date(Date.now() + 24.5 * 3_600_000),
        status: StatusOfertaFilaEspera.ABERTA,
        expiraEm: new Date(Date.now() + 20 * 60_000),
        criadoEm: new Date(Date.now() - 60_000),
        entrada: {
            id: 'en1',
            telefone: phone,
            nomeCliente: 'Ana Souza',
            servicoId: 'corte',
            servicoAdicionalId: null,
            status: StatusEntradaFilaEspera.ATIVA,
            servico: { nome: 'Corte' },
            servicoAdicional: null,
        },
        ...extra,
    };
}

function agendamento(extra: Record<string, unknown> = {}) {
    return {
        id: 'ag1',
        clienteId: 'cli1',
        servicoId: 'corte',
        servicoAdicionalId: null,
        status: 'AGENDADO',
        concluido: false,
        dataHoraInicio: new Date(Date.now() + 72 * 3_600_000),
        dataHoraFim: new Date(Date.now() + 72.5 * 3_600_000),
        cliente: { nome: 'Ana Souza' },
        servico: { nome: 'Corte' },
        servicoAdicional: null,
        ...extra,
    };
}

const quero = { type: 'fila-espera', action: 'quero', ofertaId: 'of1' } as const;
const ultimaInterativa = <T = InteractiveButtons>() =>
    mocks.interativa.mock.lastCall![1] as T;
const ultimoTexto = () => mocks.texto.mock.lastCall![1] as string;

beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setFilaEsperaRepository(repo as unknown as FilaEsperaRepository);
    setInteractiveFlowStateStore(new InMemoryInteractiveFlowStateStore());
    mocks.ativa.mockReturnValue(true);
    mocks.agendamentos.mockResolvedValue([]);
    mocks.cliente.mockResolvedValue({ nome: 'Ana Souza' });
    mocks.rascunho.mockResolvedValue(null);
    mocks.criar.mockResolvedValue({
        sucesso: true,
        agendamento: { cliente: 'Ana Souza' },
    });
    mocks.dias.mockResolvedValue({
        servico: { id: 'corte', nome: 'Corte' },
        dias: [],
        diasLotados: [{ data: DATA, periodos: ['m', 't'] }],
    });
    repo.obterOferta.mockResolvedValue(oferta());
    repo.transicionarOferta.mockResolvedValue(true);
    repo.encerrarEntrada.mockResolvedValue(true);
    repo.entrar.mockResolvedValue({
        resultado: 'criada',
        entrada: {
            id: 'en1',
            servico: { nome: 'Corte' },
            servicoAdicional: null,
        },
    });
});

describe('entrada na fila', () => {
    it('só oferece a fila em dia lotado e com a flag ativa', async () => {
        expect(await oferecerFila(phone, 'corte', '2027-01-06')).toBe(false);
        mocks.ativa.mockReturnValue(false);
        expect(await oferecerFila(phone, 'corte', DATA)).toBe(false);
        expect(mocks.interativa).not.toHaveBeenCalled();

        mocks.ativa.mockReturnValue(true);
        expect(await oferecerFila(phone, 'corte', DATA)).toBe(true);
        expect(ultimaInterativa().buttons.map((botao) => botao.id)).toEqual([
            'fila:dia:corte:20270105',
            'dmais:corte:20270105',
        ]);
    });

    it('pergunta só os períodos possíveis do dia, mais qualquer horário', async () => {
        await entrarNaFila(phone, 'corte', DATA);

        expect(
            ultimaInterativa<InteractiveList>().rows.map((linha) => linha.id),
        ).toEqual([
            'fila:per:corte:20270105:m',
            'fila:per:corte:20270105:t',
            'fila:per:corte:20270105:a',
        ]);
        expect(repo.entrar).not.toHaveBeenCalled();
    });

    it('grava a entrada do cliente cadastrado e oferece sair', async () => {
        await entrarNaFila(phone, 'corte', DATA, 't');

        expect(repo.entrar).toHaveBeenCalledWith(
            expect.objectContaining({
                telefone: phone,
                nomeCliente: 'Ana Souza',
                servicoId: 'corte',
                data: DATA,
                periodo: 'TARDE',
            }),
            3,
        );
        expect(ultimaInterativa().buttons[0]!.id).toBe('fila:sair:en1');
        expect(ultimaInterativa().body).toContain('não é um agendamento');
    });

    it('cliente novo informa o nome antes de entrar', async () => {
        mocks.cliente.mockResolvedValue(null);
        await entrarNaFila(phone, 'corte', DATA, 'm');
        expect(repo.entrar).not.toHaveBeenCalled();

        expect(await processarNomeDaFila(phone, 'Bruno')).toBe(true);
        expect(repo.entrar).not.toHaveBeenCalled();
        expect(await processarNomeDaFila(phone, 'Bruno Lima')).toBe(true);
        expect(repo.entrar).toHaveBeenCalledWith(
            expect.objectContaining({
                nomeCliente: 'Bruno Lima',
                periodo: 'MANHA',
            }),
            3,
        );
    });

    it.each(['quero cortar hoje', 'tem vaga 15h?'])(
        'texto que não é nome volta ao atendimento: %s',
        async (texto) => {
            mocks.cliente.mockResolvedValue(null);
            await entrarNaFila(phone, 'corte', DATA, 'm');

            expect(await processarNomeDaFila(phone, texto)).toBe(false);
            expect(getInteractiveFlowStateStore().get(phone)).toBeFalsy();
        },
    );

    it('avisa o limite de filas e o dia que deixou de estar lotado', async () => {
        repo.entrar.mockResolvedValue({ resultado: 'limite' });
        await entrarNaFila(phone, 'corte', DATA, 'a');
        expect(ultimoTexto()).toContain('3 filas');

        expect(await entrarNaFila(phone, 'corte', '2027-01-06', 'a')).toBe(
            'nao_lotado',
        );
    });

    it('na troca, usa o serviço do agendamento', async () => {
        mocks.agendamentos.mockResolvedValue([
            agendamento({ servicoId: 'barba' }),
        ]);
        await entrarNaFila(phone, 'r~ag1', DATA, 'a');
        expect(repo.entrar).toHaveBeenCalledWith(
            expect.objectContaining({ servicoId: 'barba' }),
            3,
        );
    });
});

describe('resposta à oferta', () => {
    it('aceite sem outro horário agenda e conclui a oferta', async () => {
        await processarCliqueOferta(phone, quero);

        expect(repo.transicionarOferta).toHaveBeenCalledWith(
            'of1',
            ['ABERTA'],
            'CONFIRMANDO',
            { venceDepoisDe: expect.any(Date) },
        );
        expect(mocks.criar).toHaveBeenCalledOnce();
        expect(repo.concluirAceite).toHaveBeenCalledWith('of1', 'en1');
        expect(ultimoTexto()).toContain('Horário confirmado');
    });

    it('clique duplo não agenda duas vezes', async () => {
        repo.transicionarOferta.mockResolvedValue(false);
        repo.obterOferta
            .mockResolvedValueOnce(oferta())
            .mockResolvedValueOnce(oferta({ status: 'ACEITA' }));

        await processarCliqueOferta(phone, quero);

        expect(mocks.criar).not.toHaveBeenCalled();
        expect(ultimoTexto()).toContain('já é sua');
    });

    it('oferta vencida explica a situação e não agenda', async () => {
        repo.obterOferta.mockResolvedValue(
            oferta({ expiraEm: new Date(Date.now() - 1000) }),
        );
        await processarCliqueOferta(phone, quero);

        expect(mocks.criar).not.toHaveBeenCalled();
        expect(ultimaInterativa().body).toContain('continua na fila');
    });

    it('oferta de outro telefone não faz nada', async () => {
        await processarCliqueOferta('5511888888888', quero);
        await processarCliqueOferta('5511888888888', {
            ...quero,
            action: 'sair',
        });

        expect(repo.transicionarOferta).not.toHaveBeenCalled();
        expect(repo.encerrarEntrada).not.toHaveBeenCalled();
    });

    it('vaga ocupada pelo painel: avisa e segue a fila', async () => {
        mocks.criar.mockResolvedValue({ sucesso: false, tipo: 'conflito' });
        await processarCliqueOferta(phone, quero);

        expect(repo.transicionarOferta).toHaveBeenLastCalledWith(
            'of1',
            ['CONFIRMANDO'],
            'FALHOU',
        );
        expect(repo.concluirAceite).not.toHaveBeenCalled();
        expect(ultimoTexto()).toContain('acabou de ser preenchida');
    });

    it('recusa mantém na fila; sair encerra a entrada', async () => {
        await processarCliqueOferta(phone, { ...quero, action: 'nao' });
        expect(repo.transicionarOferta).toHaveBeenCalledWith(
            'of1',
            ['ABERTA', 'ESCOLHENDO_TROCA'],
            'RECUSADA',
            expect.anything(),
        );
        expect(repo.encerrarEntrada).not.toHaveBeenCalled();

        await processarCliqueOferta(phone, { ...quero, action: 'sair' });
        expect(repo.encerrarEntrada).toHaveBeenCalledWith('en1', 'SAIU', phone);
    });
});

describe('cliente que já tem horário', () => {
    const trocar = {
        type: 'waitlist-swap',
        offerId: 'of1',
        appointmentId: 'ag1',
    } as const;

    beforeEach(() => mocks.agendamentos.mockResolvedValue([agendamento()]));

    function escolhendo() {
        repo.obterOferta.mockResolvedValue(
            oferta({ status: StatusOfertaFilaEspera.ESCOLHENDO_TROCA }),
        );
    }

    it('pergunta se troca ou mantém, sem agendar ainda', async () => {
        await processarCliqueOferta(phone, quero);

        expect(mocks.criar).not.toHaveBeenCalled();
        expect(ultimaInterativa().buttons.map((botao) => botao.id)).toEqual([
            'fila:troca:of1:ag1',
            'fila:manter:of1',
        ]);
    });

    it('mesmo serviço: altera o agendamento e libera o horário antigo', async () => {
        escolhendo();
        await processarAcaoFila(phone, trocar);

        expect(mocks.atualizar).toHaveBeenCalledWith(
            'ag1',
            expect.objectContaining({ servicoId: 'corte', origem: 'GEMINI' }),
        );
        expect(mocks.criar).not.toHaveBeenCalled();
        expect(mocks.cancelar).not.toHaveBeenCalled();
        expect(mocks.notificar).toHaveBeenCalledWith(
            expect.objectContaining({ tipo: 'vaga-aberta' }),
        );
    });

    it('serviço diferente: cria antes de cancelar', async () => {
        escolhendo();
        mocks.agendamentos.mockResolvedValue([
            agendamento({ servicoId: 'barba' }),
        ]);
        await processarAcaoFila(phone, trocar);

        expect(mocks.criar.mock.invocationCallOrder[0]).toBeLessThan(
            mocks.cancelar.mock.invocationCallOrder[0]!,
        );
    });

    it('se o cancelamento do antigo falhar, avisa que ficou com os dois', async () => {
        escolhendo();
        mocks.agendamentos.mockResolvedValue([
            agendamento({ servicoId: 'barba' }),
        ]);
        mocks.cancelar.mockRejectedValue(new Error('falhou'));
        await processarAcaoFila(phone, trocar);

        expect(repo.concluirAceite).toHaveBeenCalled();
        expect(ultimoTexto()).toContain('os dois estão valendo');
        expect(mocks.notificar).not.toHaveBeenCalledWith(
            expect.objectContaining({ tipo: 'vaga-aberta' }),
        );
    });

    it('vaga ocupada durante a troca mantém o horário antigo', async () => {
        escolhendo();
        mocks.atualizar.mockRejectedValue(new AppError('Conflito', 409));
        await processarAcaoFila(phone, trocar);

        expect(repo.concluirAceite).not.toHaveBeenCalled();
        expect(ultimoTexto()).toContain('acabou de ser preenchida');
    });

    it('manter os dois só agenda a vaga', async () => {
        escolhendo();
        await processarAcaoFila(phone, {
            type: 'waitlist-keep',
            offerId: 'of1',
        });

        expect(mocks.criar).toHaveBeenCalledOnce();
        expect(mocks.atualizar).not.toHaveBeenCalled();
        expect(mocks.cancelar).not.toHaveBeenCalled();
    });
});

describe('aceite por texto', () => {
    beforeEach(() => repo.obterOfertaAguardando.mockResolvedValue(oferta()));

    it.each(['sim', 'Quero!', 'quero a vaga'])('aceita "%s"', async (texto) => {
        expect(await tentarAceitePorTexto(phone, texto)).toBe(true);
        expect(mocks.criar).toHaveBeenCalledOnce();
    });

    it('não vale com rascunho pendente, conversa posterior ou outro texto', async () => {
        expect(await tentarAceitePorTexto(phone, 'quero cortar')).toBe(false);

        mocks.rascunho.mockResolvedValue({});
        expect(await tentarAceitePorTexto(phone, 'sim')).toBe(false);

        mocks.rascunho.mockResolvedValue(null);
        mocks.atividade.mockReturnValue(Date.now());
        expect(await tentarAceitePorTexto(phone, 'sim')).toBe(false);
        expect(mocks.criar).not.toHaveBeenCalled();
    });
});
