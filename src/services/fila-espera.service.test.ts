import {
    EstadoEscalonamento,
    PeriodoFilaEspera,
    StatusOfertaFilaEspera,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    horarios: vi.fn(),
    agendamentos: vi.fn(),
    template: vi.fn(),
    ignorado: vi.fn(),
    estado: vi.fn(),
    ativa: vi.fn(),
}));

vi.mock('./gemini.service', () => ({
    addToHistory: vi.fn(),
    buscarAgendamentosAtivosFuturosPorTelefone: mocks.agendamentos,
    calcularHorariosDiaInterativo: mocks.horarios,
    formatarDataComDiaDaSemana: (date: Date) => date.toISOString(),
    periodoDoHorario: (horario: string) => {
        const hora = Number(horario.slice(0, 2));
        return hora < 12 ? 'm' : hora < 18 ? 't' : 'n';
    },
}));
vi.mock('../repositories/agendamento.repository', () => ({}));
vi.mock('../repositories/escalation-state.repository', () => ({
    getEscalationStateRepository: () => ({ obter: mocks.estado }),
}));
vi.mock('./numero-ignorado-whatsapp.service', () => ({
    numeroEstaIgnorado: mocks.ignorado,
}));
vi.mock('../whatsapp/config', () => ({ isFilaEsperaAtivaPara: mocks.ativa }));
vi.mock('../whatsapp/ycloud-outbound.adapter', () => ({
    sendYCloudTemplate: mocks.template,
}));

import {
    setFilaEsperaRepository,
    type FilaEsperaRepository,
} from '../repositories/fila-espera.repository';
import { escolherHorario, processarFilaEspera } from './fila-espera.service';

// Segunda, 10h em Brasília.
const AGORA = new Date('2027-01-04T13:00:00.000Z');
const br = (texto: string) => new Date(`${texto}:00-03:00`);
const VAGA = {
    id: 'vaga-1',
    inicio: br('2027-01-05T15:00'),
    fim: br('2027-01-05T15:30'),
};

function entrada(id: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        telefone: `551199999000${id.slice(-1)}`,
        nomeCliente: 'Cliente',
        servicoId: 'corte',
        servicoAdicionalId: null,
        data: new Date('2027-01-05T00:00:00.000Z'),
        periodo: PeriodoFilaEspera.QUALQUER,
        criadoEm: new Date('2027-01-01T12:00:00.000Z'),
        servico: { nome: 'Corte', duracaoMinutos: 30 },
        servicoAdicional: null,
        ...extra,
    };
}

function criarRepository() {
    return {
        expirarOfertas: vi.fn().mockResolvedValue(0),
        liberarConfirmacoesParadas: vi.fn().mockResolvedValue(0),
        expirarEntradasAntesDe: vi.fn().mockResolvedValue(0),
        listarVagasAbertas: vi.fn().mockResolvedValue([VAGA]),
        encerrarVaga: vi.fn().mockResolvedValue(undefined),
        listarOfertasDaVaga: vi.fn().mockResolvedValue([]),
        listarAtivas: vi.fn().mockResolvedValue([entrada('e1'), entrada('e2')]),
        entradaTemOfertaEmAberto: vi.fn().mockResolvedValue(false),
        encerrarEntrada: vi.fn().mockResolvedValue(true),
        criarOferta: vi.fn().mockResolvedValue({ id: 'oferta-1' }),
        transicionarOferta: vi.fn().mockResolvedValue(true),
        registrarEnvio: vi.fn().mockResolvedValue(undefined),
        listarPrazosEmAberto: vi.fn().mockResolvedValue([]),
    };
}

describe('fila de espera: motor', () => {
    let repository: ReturnType<typeof criarRepository>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        repository = criarRepository();
        setFilaEsperaRepository(repository as unknown as FilaEsperaRepository);
        mocks.ativa.mockReturnValue(true);
        mocks.ignorado.mockResolvedValue(false);
        mocks.estado.mockResolvedValue(null);
        mocks.agendamentos.mockResolvedValue([]);
        mocks.template.mockResolvedValue({ id: 'msg-1' });
        mocks.horarios.mockResolvedValue({
            status: 'ok',
            servico: { duracaoMinutos: 30 },
            horarios: ['09:00', '15:00'],
        });
    });

    afterEach(() => vi.restoreAllMocks());

    it('oferece só ao primeiro da fila, com 30 min de prazo para outro dia', async () => {
        await processarFilaEspera(AGORA);

        expect(repository.criarOferta).toHaveBeenCalledTimes(1);
        expect(repository.criarOferta).toHaveBeenCalledWith({
            vagaId: 'vaga-1',
            entradaId: 'e1',
            inicio: VAGA.inicio,
            fim: VAGA.fim,
            expiraEm: new Date(AGORA.getTime() + 30 * 60_000),
            agora: AGORA,
        });
        const [telefone, nome, parametros, botoes] =
            mocks.template.mock.calls[0]!;
        expect(telefone).toBe('5511999990001');
        expect(nome).toBe('oferta_fila_espera');
        expect(parametros.map((p: { text: string }) => p.text)).toEqual([
            'Corte',
            VAGA.inicio.toISOString(),
            '10:30',
        ]);
        expect(
            botoes.map(
                (b: { parameters: Array<{ payload: string }> }) =>
                    b.parameters[0]!.payload,
            ),
        ).toEqual([
            'fila:quero:oferta-1',
            'fila:nao:oferta-1',
            'fila:sair:oferta-1',
        ]);
        expect(repository.encerrarVaga).not.toHaveBeenCalled();
    });

    it('usa 10 min de prazo no mesmo dia', async () => {
        const vaga = {
            id: 'v',
            inicio: br('2027-01-04T15:00'),
            fim: br('2027-01-04T15:30'),
        };
        repository.listarVagasAbertas.mockResolvedValue([vaga]);
        await processarFilaEspera(AGORA);
        expect(repository.criarOferta.mock.calls[0]![0].expiraEm).toEqual(
            new Date(AGORA.getTime() + 10 * 60_000),
        );
    });

    it('não oferece horário que ficaria sem antecedência no fim do prazo', async () => {
        const vaga = {
            id: 'v',
            inicio: br('2027-01-04T11:00'),
            fim: br('2027-01-04T11:30'),
        };
        repository.listarVagasAbertas.mockResolvedValue([vaga]);
        mocks.horarios.mockResolvedValue({
            status: 'ok',
            servico: { duracaoMinutos: 30 },
            horarios: ['11:00'],
        });
        await processarFilaEspera(AGORA);
        expect(repository.criarOferta).not.toHaveBeenCalled();
        expect(repository.encerrarVaga).toHaveBeenCalledWith('v');
    });

    it('passa ao próximo quando a vaga já foi oferecida ao primeiro', async () => {
        repository.listarOfertasDaVaga.mockResolvedValue([
            { entradaId: 'e1', emAberto: false },
        ]);
        await processarFilaEspera(AGORA);
        expect(repository.criarOferta.mock.calls[0]![0].entradaId).toBe('e2');
    });

    it('espera a oferta em aberto antes de seguir', async () => {
        repository.listarOfertasDaVaga.mockResolvedValue([
            { entradaId: 'e1', emAberto: true },
        ]);
        const expiraEm = new Date(AGORA.getTime() + 60_000);
        repository.listarPrazosEmAberto.mockResolvedValue([
            { status: StatusOfertaFilaEspera.ABERTA, expiraEm },
        ]);
        expect(await processarFilaEspera(AGORA)).toEqual(expiraEm);
        expect(repository.criarOferta).not.toHaveBeenCalled();
        expect(repository.encerrarVaga).not.toHaveBeenCalled();
    });

    it('à noite guarda a vaga até as 8h', async () => {
        const noite = br('2027-01-04T21:00');
        expect(await processarFilaEspera(noite)).toEqual(
            br('2027-01-05T08:00'),
        );
        expect(repository.criarOferta).not.toHaveBeenCalled();
        expect(await processarFilaEspera(br('2027-01-05T06:00'))).toEqual(
            br('2027-01-05T08:00'),
        );
    });

    it('segue para o próximo se o envio falhar', async () => {
        mocks.template.mockRejectedValueOnce(new Error('fora'));
        repository.criarOferta
            .mockResolvedValueOnce({ id: 'oferta-1' })
            .mockResolvedValueOnce({ id: 'oferta-2' });
        await processarFilaEspera(AGORA);
        expect(repository.transicionarOferta).toHaveBeenCalledWith(
            'oferta-1',
            [StatusOfertaFilaEspera.ABERTA],
            StatusOfertaFilaEspera.FALHOU,
        );
        expect(repository.criarOferta.mock.calls[1]![0].entradaId).toBe('e2');
    });

    it('não libera a vaga se só o registro do envio falhar', async () => {
        repository.registrarEnvio.mockRejectedValue(new Error('banco'));
        await processarFilaEspera(AGORA);
        expect(repository.transicionarOferta).not.toHaveBeenCalled();
        expect(repository.criarOferta).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['número ignorado', () => mocks.ignorado.mockResolvedValueOnce(true)],
        ['fora da allowlist', () => mocks.ativa.mockReturnValueOnce(false)],
        [
            'atendimento humano',
            () =>
                mocks.estado.mockResolvedValueOnce({
                    estado: EstadoEscalonamento.HUMANO_ATIVO,
                }),
        ],
    ])('pula sem penalizar: %s', async (_nome, preparar) => {
        preparar();
        await processarFilaEspera(AGORA);
        expect(repository.criarOferta.mock.calls[0]![0].entradaId).toBe('e2');
        expect(repository.encerrarEntrada).not.toHaveBeenCalled();
    });

    it('dá baixa em quem já marcou no dia depois de entrar na fila', async () => {
        mocks.agendamentos.mockResolvedValueOnce([
            {
                dataHoraInicio: br('2027-01-05T09:00'),
                createdAt: new Date('2027-01-02T12:00:00.000Z'),
            },
        ]);
        await processarFilaEspera(AGORA);
        expect(repository.encerrarEntrada).toHaveBeenCalledWith(
            'e1',
            'ATENDIDA',
        );
        expect(repository.criarOferta.mock.calls[0]![0].entradaId).toBe('e2');
    });

    it('mantém a vaga aberta se o único candidato responde a outra oferta', async () => {
        repository.entradaTemOfertaEmAberto.mockResolvedValue(true);
        await processarFilaEspera(AGORA);
        expect(repository.encerrarVaga).not.toHaveBeenCalled();
    });

    it('sem candidato, encerra a vaga e dorme', async () => {
        repository.listarAtivas.mockResolvedValue([]);
        repository.listarVagasAbertas
            .mockResolvedValueOnce([VAGA])
            .mockResolvedValue([]);
        expect(await processarFilaEspera(AGORA)).toBeNull();
        expect(repository.encerrarVaga).toHaveBeenCalledWith('vaga-1');
    });

    it('falha de leitura não encerra a vaga e agenda nova tentativa', async () => {
        mocks.horarios.mockResolvedValue({ status: 'snapshot_indisponivel' });
        expect(await processarFilaEspera(AGORA)).toEqual(
            new Date(AGORA.getTime() + 5 * 60_000),
        );
        expect(repository.encerrarVaga).not.toHaveBeenCalled();
    });
});

describe('escolherHorario', () => {
    const base = {
        data: '2027-01-05',
        duracaoMinutos: 60,
        periodo: PeriodoFilaEspera.QUALQUER as PeriodoFilaEspera,
        vaga: VAGA,
        inicioMinimo: AGORA,
    };

    it('aceita serviço maior que a vaga se o vizinho estiver livre', () => {
        expect(
            escolherHorario({ ...base, horarios: ['14:30', '17:00'] })?.inicio,
        ).toEqual(br('2027-01-05T14:30'));
    });

    it('prefere o início exato da vaga', () => {
        expect(
            escolherHorario({ ...base, horarios: ['14:30', '15:00'] })?.inicio,
        ).toEqual(VAGA.inicio);
    });

    it('recusa horário que não toca a vaga ou é de outro período', () => {
        expect(
            escolherHorario({ ...base, horarios: ['14:00', '15:30'] }),
        ).toBeNull();
        expect(
            escolherHorario({
                ...base,
                horarios: ['15:00'],
                periodo: PeriodoFilaEspera.MANHA,
            }),
        ).toBeNull();
    });
});
