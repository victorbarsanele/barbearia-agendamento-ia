import {
    PacoteCliente,
    OrigemConclusaoAgendamento,
    OrigemAgendamento,
    Prisma,
    StatusAgendamento,
    StatusPacoteCliente,
} from '@prisma/client';
import { AppError } from '../lib/app-error';
import prisma from '../lib/prisma';
import type { SnapshotAutoConclusao } from '../lib/auto-conclusao-events';
import { maximoSimultaneoNoIntervalo } from '../utils/limite-encaixe';
import {
    criarErroDeSobreposicao,
    type OcupacaoAgenda,
} from '../utils/sobreposicao-agenda';
import {
    chaveDataEmBrasilia,
    intervaloDoDiaEmBrasilia,
} from '../utils/dia-semana';
import { renumerarUsosAgendados } from '../utils/renumerar-pacote';
import { avaliarElegibilidadeAvaliacao } from '../services/comprovante-midia';
import { measureConfirmationPhase } from '../utils/confirmation-timing';
import * as clienteRepository from './cliente.repository';
import * as pacoteRepository from './pacote.repository';

type AgendamentoBase = Prisma.AgendamentoGetPayload<{
    include: {
        cliente: true;
        servico: true;
        servicoAdicional: true;
    };
}>;

export type AgendamentoComRelacoes = Omit<
    AgendamentoBase,
    | 'numeroNoPacote'
    | 'concluidoEm'
    | 'concluidoPor'
    | 'avaliacaoSolicitadaEm'
    | 'servicoAdicionalId'
    | 'servicoAdicional'
> & {
    servicoAdicionalId?: string | null;
    servicoAdicional?: AgendamentoBase['servicoAdicional'];
    numeroNoPacote?: number | null;
    avaliacaoSolicitadaEm?: Date | null;
    concluidoEm?: Date | null;
    concluidoPor?: OrigemConclusaoAgendamento | null;
};

/** Lembrete de um horário anterior à remarcação não vale para o atual. */
function lembreteDoHorarioAtual<T extends { dataHoraAgendada: Date | null }>(
    lembrete: T | undefined,
    dataHoraInicio: Date,
): Omit<T, 'dataHoraAgendada'> | null {
    if (!lembrete) return null;
    const { dataHoraAgendada, ...dados } = lembrete;
    return !dataHoraAgendada ||
        dataHoraAgendada.getTime() === dataHoraInicio.getTime()
        ? dados
        : null;
}

interface SalvarAgendamentoData {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    origem: OrigemAgendamento;
    precoUnitario?: Prisma.Decimal | null;
    pacoteClienteId?: string | null;
    numeroNoPacote?: number | null;
    loteId?: string | null;
    dataHoraInicio: Date;
    dataHoraFim: Date;
    status?: StatusAgendamento;
    encaixe?: boolean;
}

type AtualizarAgendamentoData = Omit<SalvarAgendamentoData, 'origem'>;

interface BuscarConflitoParams {
    dataHoraInicio: Date;
    dataHoraFim: Date;
    ignorarAgendamentoId?: string;
}

type Transacao = Prisma.TransactionClient;

const NAMESPACE_LOCK_AGENDA = 1_342_154_837;
const MILISSEGUNDOS_POR_DIA = 86_400_000;

interface IntervaloAgenda {
    inicio: Date;
    fim: Date;
}

function numeroDiaLocal(instante: Date): number {
    const [ano, mes, dia] = chaveDataEmBrasilia(instante)
        .split('-')
        .map(Number);
    return Math.floor(Date.UTC(ano, mes - 1, dia) / MILISSEGUNDOS_POR_DIA);
}

export async function bloquearDiasAgendaNaTransacao(
    tx: Transacao,
    instantes: Date[],
): Promise<void> {
    const dias = [...new Set(instantes.map(numeroDiaLocal))].sort(
        (a, b) => a - b,
    );
    if (dias.length === 0) return;
    // Uma única ida ao banco; unnest preserva a ordem crescente dos locks.
    await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(${NAMESPACE_LOCK_AGENDA}::int, dia) FROM unnest(${dias}::int[]) AS dia`,
    );
}

/** Agendamentos não cancelados que cruzam algum dos intervalos. */
export async function listarOcupacaoNosIntervalos(
    intervalos: readonly { dataHoraInicio: Date; dataHoraFim: Date }[],
    tx?: Transacao,
): Promise<OcupacaoAgenda[]> {
    if (intervalos.length === 0) return [];
    return (tx ?? prisma).agendamento.findMany({
        where: {
            status: { not: StatusAgendamento.CANCELADO },
            OR: intervalos.map(({ dataHoraInicio, dataHoraFim }) => ({
                dataHoraInicio: { lt: dataHoraFim },
                dataHoraFim: { gt: dataHoraInicio },
            })),
        },
        select: {
            clienteId: true,
            dataHoraInicio: true,
            dataHoraFim: true,
        },
    });
}

export async function validarSobreposicaoNaTransacao(
    tx: Transacao,
    params: BuscarConflitoParams & {
        permitirEncaixe?: boolean;
        clienteId?: string;
    },
): Promise<boolean> {
    const conflitos = await tx.agendamento.findMany({
        where: {
            status: { not: StatusAgendamento.CANCELADO },
            dataHoraInicio: { lt: params.dataHoraFim },
            dataHoraFim: { gt: params.dataHoraInicio },
            ...(params.ignorarAgendamentoId
                ? { id: { not: params.ignorarAgendamentoId } }
                : {}),
        },
        select: {
            clienteId: true,
            dataHoraInicio: true,
            dataHoraFim: true,
        },
    });
    const intervalos: IntervaloAgenda[] = conflitos.map(
        ({ dataHoraInicio, dataHoraFim }) => ({
            inicio: dataHoraInicio,
            fim: dataHoraFim,
        }),
    );
    if (intervalos.length === 0) return false;

    if (!params.permitirEncaixe) {
        throw criarErroDeSobreposicao(
            conflitos.some(({ clienteId }) => clienteId === params.clienteId),
        );
    }

    if (
        maximoSimultaneoNoIntervalo(
            params.dataHoraInicio,
            params.dataHoraFim,
            intervalos,
        ) > 1
    ) {
        throw new AppError('Limite de encaixes simultâneos atingido.', 409, {
            code: 'LIMITE_ENCAIXE',
        });
    }
    return true;
}

export async function prepararEncaixeNaTransacao(
    tx: Transacao,
    data: SalvarAgendamentoData,
    permitirEncaixe = false,
    ignorarAgendamentoId?: string,
): Promise<boolean> {
    await measureConfirmationPhase('lock_dia', () =>
        bloquearDiasAgendaNaTransacao(tx, [data.dataHoraInicio]),
    );
    return measureConfirmationPhase('sobreposicao', () =>
        validarSobreposicaoNaTransacao(tx, {
            dataHoraInicio: data.dataHoraInicio,
            dataHoraFim: data.dataHoraFim,
            ignorarAgendamentoId,
            clienteId: data.clienteId,
            permitirEncaixe,
        }),
    );
}

export async function prepararEncaixeDaAtualizacaoNaTransacao(
    tx: Transacao,
    id: string,
    data: AtualizarAgendamentoData,
    opcoes: { recalcular: boolean; permitirEncaixe: boolean },
): Promise<boolean> {
    const anterior = await tx.agendamento.findUnique({
        where: { id },
        select: { dataHoraInicio: true, encaixe: true },
    });
    if (!anterior) throw new AppError('Agendamento não encontrado.', 404);

    await bloquearDiasAgendaNaTransacao(tx, [
        anterior.dataHoraInicio,
        data.dataHoraInicio,
    ]);

    const atual = await tx.agendamento.findUnique({
        where: { id },
        select: { dataHoraInicio: true, encaixe: true },
    });
    if (!atual) throw new AppError('Agendamento não encontrado.', 404);
    if (atual.dataHoraInicio.getTime() !== anterior.dataHoraInicio.getTime()) {
        throw new AppError(
            'Agendamento foi alterado durante a edição. Atualize e tente novamente.',
            409,
        );
    }

    const sobrepoe = await validarSobreposicaoNaTransacao(tx, {
        dataHoraInicio: data.dataHoraInicio,
        dataHoraFim: data.dataHoraFim,
        ignorarAgendamentoId: id,
        clienteId: data.clienteId,
        permitirEncaixe: opcoes.recalcular
            ? opcoes.permitirEncaixe
            : atual.encaixe,
    });
    return sobrepoe && (opcoes.recalcular || atual.encaixe);
}

export interface AgendamentoPacoteCatalogoLock {
    clienteId: string;
    pacoteClienteId: string | null;
    status: StatusAgendamento;
    concluido: boolean;
}

const includeRelacoes = {
    cliente: true,
    servico: true,
    servicoAdicional: true,
} satisfies Prisma.AgendamentoInclude;

const selectListagemComFiltros = {
    id: true,
    servicoId: true,
    origem: true,
    pacoteClienteId: true,
    numeroNoPacote: true,
    loteId: true,
    encaixe: true,
    dataHoraInicio: true,
    dataHoraFim: true,
    status: true,
    concluido: true,
    concluidoEm: true,
    concluidoPor: true,
    cliente: { select: { id: true, nome: true, telefone: true } },
    servico: {
        select: { nome: true, duracaoMinutos: true, preco: true },
    },
    servicoAdicionalId: true,
    servicoAdicional: { select: { nome: true, preco: true } },
    pacoteCliente: {
        select: {
            servicos: {
                select: {
                    servicoId: true,
                    quantidadeTotal: true,
                    usosAnteriores: true,
                },
            },
        },
    },
    lembretes: {
        take: 1,
        orderBy: { criadoEm: 'desc' as const },
        select: {
            status: true,
            criadoEm: true,
            aceitoEm: true,
            motivoFalha: true,
            dataHoraAgendada: true,
        },
    },
} satisfies Prisma.AgendamentoSelect;

export interface FiltrosListagemAgendamentos {
    de?: Date;
    ate?: Date;
    clienteId?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function hasConstraintName(texto: string): boolean {
    const normalizado = texto.toLowerCase();
    return (
        normalizado.includes('sem_sobreposicao_horario') ||
        (normalizado.includes('exclusion constraint') &&
            normalizado.includes('agendamento'))
    );
}

export function isViolacaoDeSobreposicao(error: unknown): boolean {
    const visitados = new Set<unknown>();
    const fila: unknown[] = [error];

    while (fila.length > 0) {
        const atual = fila.shift();

        if (!isObject(atual) || visitados.has(atual)) {
            continue;
        }

        visitados.add(atual);

        const codigo =
            typeof atual.code === 'string'
                ? atual.code
                : typeof atual['sqlState'] === 'string'
                  ? (atual['sqlState'] as string)
                  : undefined;

        if (codigo === '23P01') {
            return true;
        }

        if (typeof atual.message === 'string') {
            const mensagem = atual.message.toLowerCase();
            if (mensagem.includes('23p01') || hasConstraintName(mensagem)) {
                return true;
            }
        }

        if (isObject(atual.meta)) {
            const meta = atual.meta;

            if (
                (typeof meta.code === 'string' && meta.code === '23P01') ||
                (typeof meta['sqlState'] === 'string' &&
                    meta['sqlState'] === '23P01')
            ) {
                return true;
            }

            for (const valor of Object.values(meta)) {
                if (
                    typeof valor === 'string' &&
                    (valor.toLowerCase().includes('23p01') ||
                        hasConstraintName(valor))
                ) {
                    return true;
                }

                if (isObject(valor)) {
                    fila.push(valor);
                }
            }
        }

        if (isObject(atual.cause)) {
            fila.push(atual.cause);
        }
    }

    return false;
}

export async function criar(
    data: SalvarAgendamentoData,
    permitirEncaixe = false,
): Promise<AgendamentoComRelacoes> {
    try {
        return await prisma.$transaction((tx) =>
            criarNaTransacao(tx, data, permitirEncaixe),
        );
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

async function listarNumerosLivresNoPacote(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
    quantidade: number,
    ignorarAgendamentoId?: string,
): Promise<{
    numeros: number[];
    usosRestantes: number;
}> {
    // Chamadores de linhas existentes travam Agendamento antes; slot novo ainda não tem linha.
    const saldos = await tx.$queryRaw<
        { quantidadeTotal: number; usosAnteriores: number }[]
    >(
        Prisma.sql`
            SELECT "quantidadeTotal", "usosAnteriores"
            FROM "pacotes_clientes_servicos"
            WHERE "pacoteClienteId" = ${pacoteClienteId}
              AND "servicoId" = ${servicoId}
            FOR UPDATE
        `,
    );
    const saldo = saldos[0];

    if (!saldo) {
        throw new AppError('Pacote do cliente não encontrado.', 404);
    }

    const ocupados = await tx.$queryRaw<
        { numeroNoPacote: number }[]
    >(Prisma.sql`
        SELECT "numeroNoPacote"
        FROM "agendamentos"
        WHERE "pacoteClienteId" = ${pacoteClienteId}
          AND "servicoId" = ${servicoId}
          AND status <> ${StatusAgendamento.CANCELADO}
          AND "numeroNoPacote" IS NOT NULL
          ${ignorarAgendamentoId ? Prisma.sql`AND id <> ${ignorarAgendamentoId}` : Prisma.empty}
    `);
    const ocupadosSet = new Set(
        ocupados.map(({ numeroNoPacote }) => numeroNoPacote),
    );

    const numeros: number[] = [];
    for (
        let numero = saldo.usosAnteriores + 1;
        numero <= saldo.quantidadeTotal && numeros.length < quantidade;
        numero += 1
    ) {
        if (!ocupadosSet.has(numero)) {
            numeros.push(numero);
        }
    }

    return {
        numeros,
        usosRestantes: saldo.quantidadeTotal - saldo.usosAnteriores,
    };
}

function criarErroDePacoteSemNumeroLivre(usosRestantes: number): AppError {
    return new AppError(
        `Todos os ${usosRestantes} usos restantes deste serviço no pacote já estão agendados ou concluídos.`,
        400,
    );
}

async function encontrarNumeroNoPacote(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
    ignorarAgendamentoId?: string,
): Promise<{
    numero: number | null;
    usosRestantes: number;
}> {
    const { numeros, usosRestantes } = await listarNumerosLivresNoPacote(
        tx,
        pacoteClienteId,
        servicoId,
        1,
        ignorarAgendamentoId,
    );
    return { numero: numeros[0] ?? null, usosRestantes };
}

async function reservarNumeroNoPacote(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
    ignorarAgendamentoId?: string,
): Promise<number> {
    const resultado = await encontrarNumeroNoPacote(
        tx,
        pacoteClienteId,
        servicoId,
        ignorarAgendamentoId,
    );
    if (resultado.numero !== null) {
        return resultado.numero;
    }

    throw criarErroDePacoteSemNumeroLivre(resultado.usosRestantes);
}

export async function reservarNumeroNoPacoteOportunistaNaTransacao(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
): Promise<number | null> {
    const resultado = await encontrarNumeroNoPacote(
        tx,
        pacoteClienteId,
        servicoId,
    );
    return resultado.numero;
}

export async function criarNaTransacao(
    tx: Transacao,
    data: SalvarAgendamentoData,
    permitirEncaixe = false,
): Promise<AgendamentoComRelacoes> {
    try {
        const encaixe = await prepararEncaixeNaTransacao(
            tx,
            data,
            permitirEncaixe,
        );
        return await measureConfirmationPhase('insert', () =>
            tx.agendamento.create({
                data: { ...data, encaixe },
                include: includeRelacoes,
            }),
        );
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

export async function criarComNumeroNoPacote(
    data: SalvarAgendamentoData,
    pacoteClienteId: string,
    servicoId: string,
    permitirEncaixe = false,
): Promise<AgendamentoComRelacoes> {
    return prisma.$transaction((tx) =>
        criarComNumeroNoPacoteNaTransacao(
            tx,
            data,
            pacoteClienteId,
            servicoId,
            permitirEncaixe,
        ),
    );
}

export async function criarComNumeroNoPacoteNaTransacao(
    tx: Transacao,
    data: SalvarAgendamentoData,
    pacoteClienteId: string,
    servicoId: string,
    permitirEncaixe = false,
): Promise<AgendamentoComRelacoes> {
    try {
        const encaixe = await prepararEncaixeNaTransacao(
            tx,
            data,
            permitirEncaixe,
        );
        // Slot novo reserva saldo antes do INSERT porque ainda não existe linha de Agendamento.
        const numeroNoPacote = await reservarNumeroNoPacote(
            tx,
            pacoteClienteId,
            servicoId,
        );

        return await tx.agendamento.create({
            data: { ...data, numeroNoPacote, encaixe },
            include: includeRelacoes,
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

/**
 * Insere o lote inteiro com número fixo de idas ao banco.
 * O chamador já deve ter travado os dias e validado a sobreposição dos horários.
 */
export async function criarLoteComNumerosNoPacoteNaTransacao(
    tx: Transacao,
    itens: Omit<SalvarAgendamentoData, 'numeroNoPacote' | 'encaixe'>[],
    pacoteClienteId: string,
    servicoId: string,
): Promise<SnapshotAutoConclusao[]> {
    const { numeros, usosRestantes } = await listarNumerosLivresNoPacote(
        tx,
        pacoteClienteId,
        servicoId,
        itens.length,
    );
    if (numeros.length < itens.length) {
        throw criarErroDePacoteSemNumeroLivre(usosRestantes);
    }

    try {
        const criados = await tx.agendamento.createManyAndReturn({
            data: itens.map((item, indice) => ({
                ...item,
                pacoteClienteId,
                numeroNoPacote: numeros[indice],
                encaixe: false,
            })),
            select: {
                id: true,
                pacoteClienteId: true,
                servicoId: true,
                status: true,
                concluido: true,
                dataHoraInicio: true,
                dataHoraFim: true,
            },
        });
        // O banco não garante a ordem do retorno; os inícios são únicos no lote.
        const porInicio = new Map(
            criados.map((criado) => [criado.dataHoraInicio.getTime(), criado]),
        );
        return itens.map((item) => {
            const criado = porInicio.get(item.dataHoraInicio.getTime());
            if (!criado) {
                throw new Error('Agendamento do lote não retornado pelo banco.');
            }
            return criado;
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw criarErroDeSobreposicao(false);
        }
        throw error;
    }
}

export async function contarNaoCanceladosPorPacoteEServico(
    pacoteClienteId: string,
    servicoId: string,
): Promise<number> {
    return prisma.agendamento.count({
        where: {
            pacoteClienteId,
            servicoId,
            status: { not: StatusAgendamento.CANCELADO },
        },
    });
}

export async function listarTodos(): Promise<AgendamentoComRelacoes[]> {
    try {
        const agendamentos = await prisma.agendamento.findMany({
            include: {
                ...includeRelacoes,
                pacoteCliente: {
                    select: {
                        servicos: {
                            select: {
                                servicoId: true,
                                quantidadeTotal: true,
                                usosAnteriores: true,
                            },
                        },
                    },
                },
                lembretes: {
                    take: 1,
                    orderBy: { criadoEm: 'desc' },
                    select: {
                        status: true,
                        criadoEm: true,
                        aceitoEm: true,
                        motivoFalha: true,
                        dataHoraAgendada: true,
                    },
                },
            },
            orderBy: [
                { dataHoraInicio: 'asc' },
                { encaixe: 'asc' },
                { createdAt: 'asc' },
                { id: 'asc' },
            ],
        });

        return agendamentos.map(
            ({ pacoteCliente, lembretes, ...agendamento }) => ({
                ...agendamento,
                ultimoLembrete: lembreteDoHorarioAtual(
                    lembretes[0],
                    agendamento.dataHoraInicio,
                ),
                totalServicoNoPacote:
                    pacoteCliente?.servicos.find(
                        (item) => item.servicoId === agendamento.servicoId,
                    )?.quantidadeTotal ?? null,
                usosAnteriores:
                    pacoteCliente?.servicos.find(
                        (item) => item.servicoId === agendamento.servicoId,
                    )?.usosAnteriores ?? null,
            }),
        );
    } catch (error) {
        throw error;
    }
}

export type ResultadoReservaAvaliacao =
    | { resultado: 'RESERVADO'; ids: string[] }
    | { resultado: 'SEM_ELEGIVEL' | 'JA_SOLICITADO' | 'CONCORRENCIA' };

class ReservaAvaliacaoDivergenteError extends Error {}

// Sem reverter em falha de envio: garante no máximo um pedido por cliente/dia.
export async function reservarAvaliacaoDoDia(
    clienteId: string,
    agora: Date,
): Promise<ResultadoReservaAvaliacao> {
    const { inicio, fimExclusivo } = intervaloDoDiaEmBrasilia(agora);

    try {
        return await prisma.$transaction(async (tx) => {
            const candidatos = await tx.agendamento.findMany({
                where: {
                    clienteId,
                    status: { not: StatusAgendamento.CANCELADO },
                    dataHoraInicio: { gte: inicio, lt: fimExclusivo },
                },
                select: {
                    id: true,
                    dataHoraInicio: true,
                    status: true,
                    avaliacaoSolicitadaEm: true,
                },
            });
            const elegibilidade = avaliarElegibilidadeAvaliacao(
                candidatos,
                agora,
            );
            if (elegibilidade.resultado !== 'ELEGIVEL') {
                return { resultado: elegibilidade.resultado };
            }

            const reservados = await tx.agendamento.updateMany({
                where: {
                    id: { in: elegibilidade.ids },
                    avaliacaoSolicitadaEm: null,
                },
                data: { avaliacaoSolicitadaEm: agora },
            });
            if (reservados.count !== elegibilidade.ids.length) {
                throw new ReservaAvaliacaoDivergenteError();
            }

            return { resultado: 'RESERVADO', ids: elegibilidade.ids };
        });
    } catch (error) {
        if (error instanceof ReservaAvaliacaoDivergenteError) {
            return { resultado: 'CONCORRENCIA' };
        }
        throw error;
    }
}

export async function listarAgendamentosAtivosNaJanela(
    inicio: Date,
    fim: Date,
): Promise<
    Array<
        Pick<
            AgendamentoComRelacoes,
            'id' | 'status' | 'dataHoraInicio' | 'dataHoraFim'
        >
    >
> {
    return prisma.agendamento.findMany({
        where: {
            status: { not: StatusAgendamento.CANCELADO },
            dataHoraInicio: { lt: fim },
            dataHoraFim: { gt: inicio },
        },
        select: {
            id: true,
            status: true,
            dataHoraInicio: true,
            dataHoraFim: true,
        },
        orderBy: { dataHoraInicio: 'asc' },
    });
}

export async function listarComFiltros(filtros: FiltrosListagemAgendamentos) {
    const dataHoraInicio: Prisma.DateTimeFilter = {};
    if (filtros.de) dataHoraInicio.gte = filtros.de;
    if (filtros.ate) dataHoraInicio.lt = filtros.ate;

    const where: Prisma.AgendamentoWhereInput = {};
    if (filtros.de || filtros.ate) where.dataHoraInicio = dataHoraInicio;
    if (filtros.clienteId) where.clienteId = filtros.clienteId;

    const agendamentos = await prisma.agendamento.findMany({
        where,
        select: selectListagemComFiltros,
        orderBy: { dataHoraInicio: 'asc' },
    });

    return agendamentos.map(({ pacoteCliente, lembretes, ...agendamento }) => ({
        ...agendamento,
        ultimoLembrete: lembreteDoHorarioAtual(
            lembretes[0],
            agendamento.dataHoraInicio,
        ),
        totalServicoNoPacote:
            pacoteCliente?.servicos.find(
                (item) => item.servicoId === agendamento.servicoId,
            )?.quantidadeTotal ?? null,
        usosAnteriores:
            pacoteCliente?.servicos.find(
                (item) => item.servicoId === agendamento.servicoId,
            )?.usosAnteriores ?? null,
    }));
}

async function atualizarStatusConformeSaldos(
    tx: Transacao,
    pacoteClienteId: string,
): Promise<PacoteCliente> {
    const saldosRestantes = await tx.pacoteClienteServico.count({
        where: { pacoteClienteId, quantidadeRestante: { gt: 0 } },
    });

    return tx.pacoteCliente.update({
        where: { id: pacoteClienteId },
        data: {
            status:
                saldosRestantes === 0
                    ? StatusPacoteCliente.FINALIZADO
                    : StatusPacoteCliente.ATIVO,
        },
    });
}

/**
 * Trava os agendamentos numeráveis do par pacote+serviço. Deve rodar antes do
 * lock do saldo, mantendo a ordem Agendamento -> saldo.
 */
async function bloquearAgendamentosDoPacote(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "agendamentos"
        WHERE "pacoteClienteId" = ${pacoteClienteId}
          AND "servicoId" = ${servicoId}
          AND status <> ${StatusAgendamento.CANCELADO}
        ORDER BY "id"
        FOR UPDATE
    `);
}

async function listarUsosNumerados(
    tx: Transacao,
    pacoteClienteId: string,
    servicoId: string,
) {
    const agendamentos = await tx.agendamento.findMany({
        where: {
            pacoteClienteId,
            servicoId,
            status: { not: StatusAgendamento.CANCELADO },
            numeroNoPacote: { not: null },
        },
        select: {
            id: true,
            numeroNoPacote: true,
            dataHoraInicio: true,
            concluido: true,
        },
        orderBy: [{ numeroNoPacote: 'asc' }, { id: 'asc' }],
    });
    return agendamentos.flatMap(({ numeroNoPacote, ...agendamento }) =>
        numeroNoPacote === null ? [] : [{ ...agendamento, numeroNoPacote }],
    );
}

export async function atualizarUsosAnteriores(
    pacoteClienteId: string,
    servicoId: string,
    novosUsosAnteriores: number,
): Promise<PacoteCliente> {
    return prisma.$transaction(async (tx) => {
        await bloquearAgendamentosDoPacote(tx, pacoteClienteId, servicoId);
        const saldos = await tx.$queryRaw<
            {
                id: string;
                quantidadeTotal: number;
                usosAnteriores: number;
                quantidadeRestante: number;
            }[]
        >(Prisma.sql`
            SELECT pcs."id", pcs."quantidadeTotal", pcs."usosAnteriores", pcs."quantidadeRestante"
            FROM "pacotes_clientes_servicos" AS pcs
            WHERE pcs."pacoteClienteId" = ${pacoteClienteId}
              AND pcs."servicoId" = ${servicoId}
            FOR UPDATE
        `);
        const saldo = saldos[0];

        if (!saldo) {
            throw new AppError(
                'Serviço não encontrado no pacote do cliente.',
                404,
            );
        }

        const pacoteCliente = await tx.pacoteCliente.findUnique({
            where: { id: pacoteClienteId },
            select: { status: true },
        });
        if (!pacoteCliente) {
            throw new AppError('Pacote do cliente não encontrado.', 404);
        }
        if (pacoteCliente.status !== StatusPacoteCliente.ATIVO) {
            throw new AppError('Pacote do cliente não está ativo.', 409);
        }
        if (novosUsosAnteriores < 0) {
            throw new AppError(
                'usosAnteriores deve ser maior ou igual a zero.',
                400,
            );
        }
        if (novosUsosAnteriores >= saldo.quantidadeTotal) {
            throw new AppError(
                'usosAnteriores deve ser menor que a quantidade total do serviço.',
                400,
            );
        }

        const usos = await listarUsosNumerados(tx, pacoteClienteId, servicoId);
        const renumerados = renumerarUsosAgendados(
            usos,
            saldo.usosAnteriores,
            novosUsosAnteriores,
            saldo.quantidadeTotal,
        );
        if (!renumerados) {
            throw new AppError(
                'Os agendamentos não cabem no pacote com essa quantidade de usos anteriores. Cancele um agendamento antes.',
                409,
            );
        }

        const novaQuantidadeRestante =
            saldo.quantidadeRestante +
            saldo.usosAnteriores -
            novosUsosAnteriores;
        if (
            novaQuantidadeRestante < 0 ||
            novaQuantidadeRestante > saldo.quantidadeTotal - novosUsosAnteriores
        ) {
            throw new AppError(
                'A alteração de usosAnteriores produziria saldo inválido.',
                409,
            );
        }

        const numeroAtual = new Map(
            usos.map((uso) => [uso.id, uso.numeroNoPacote]),
        );
        for (const { id, numeroNoPacote } of renumerados) {
            if (numeroAtual.get(id) !== numeroNoPacote) {
                await tx.agendamento.update({
                    where: { id },
                    data: { numeroNoPacote },
                });
            }
        }

        await tx.pacoteClienteServico.update({
            where: { id: saldo.id },
            data: {
                usosAnteriores: novosUsosAnteriores,
                quantidadeRestante: novaQuantidadeRestante,
            },
        });

        return atualizarStatusConformeSaldos(tx, pacoteClienteId);
    });
}

async function carregarNumerosDoPacote(
    tx: Transacao,
    agendamentoId: string,
) {
    const agendamento = await tx.agendamento.findUnique({
        where: { id: agendamentoId },
        select: { pacoteClienteId: true, servicoId: true },
    });
    if (!agendamento) {
        throw new AppError('Agendamento não encontrado.', 404);
    }
    const { pacoteClienteId, servicoId } = agendamento;
    if (!pacoteClienteId) {
        throw new AppError('Agendamento não está vinculado a pacote.', 409);
    }

    const saldo = await tx.pacoteClienteServico.findUnique({
        where: {
            pacoteClienteId_servicoId: { pacoteClienteId, servicoId },
        },
        select: {
            quantidadeTotal: true,
            usosAnteriores: true,
            quantidadeRestante: true,
            pacoteCliente: { select: { status: true } },
        },
    });
    if (!saldo) {
        throw new AppError('Serviço não encontrado no pacote do cliente.', 404);
    }

    return {
        agendamentoId,
        pacoteClienteId,
        servicoId,
        statusPacote: saldo.pacoteCliente.status,
        total: saldo.quantidadeTotal,
        usosAnteriores: saldo.usosAnteriores,
        quantidadeRestante: saldo.quantidadeRestante,
        usos: await listarUsosNumerados(tx, pacoteClienteId, servicoId),
    };
}

export type NumerosDoPacote = Awaited<
    ReturnType<typeof carregarNumerosDoPacote>
>;

export async function listarNumerosDoPacote(
    agendamentoId: string,
): Promise<NumerosDoPacote> {
    return prisma.$transaction((tx) =>
        carregarNumerosDoPacote(tx, agendamentoId),
    );
}

/**
 * Muda o número de um uso dentro do pacote, sem alterar saldo. Se o número de
 * destino estiver ocupado, os dois agendamentos trocam entre si.
 */
export async function trocarNumeroNoPacote(
    agendamentoId: string,
    numero: number,
): Promise<NumerosDoPacote> {
    return prisma.$transaction(async (tx) => {
        const preLeitura = await tx.agendamento.findUnique({
            where: { id: agendamentoId },
            select: { pacoteClienteId: true, servicoId: true },
        });
        if (!preLeitura) {
            throw new AppError('Agendamento não encontrado.', 404);
        }
        if (!preLeitura.pacoteClienteId) {
            throw new AppError('Agendamento não está vinculado a pacote.', 409);
        }

        await bloquearAgendamentosDoPacote(
            tx,
            preLeitura.pacoteClienteId,
            preLeitura.servicoId,
        );
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "pacotes_clientes_servicos"
            WHERE "pacoteClienteId" = ${preLeitura.pacoteClienteId}
              AND "servicoId" = ${preLeitura.servicoId}
            FOR UPDATE
        `);

        const atual = await carregarNumerosDoPacote(tx, agendamentoId);
        if (atual.statusPacote === StatusPacoteCliente.CANCELADO) {
            throw new AppError('Pacote do cliente está cancelado.', 409);
        }
        const alvo = atual.usos.find((uso) => uso.id === agendamentoId);
        if (!alvo) {
            throw new AppError(
                'Agendamento sem número no pacote. Atualize a agenda e tente novamente.',
                409,
            );
        }
        if (numero <= atual.usosAnteriores || numero > atual.total) {
            throw new AppError(
                `O número deve estar entre ${atual.usosAnteriores + 1} e ${atual.total}.`,
                400,
            );
        }
        if (numero === alvo.numeroNoPacote) {
            return atual;
        }

        const ocupante = atual.usos.find(
            (uso) => uso.numeroNoPacote === numero,
        );
        if (ocupante) {
            await tx.agendamento.update({
                where: { id: ocupante.id },
                data: { numeroNoPacote: alvo.numeroNoPacote },
            });
        }
        await tx.agendamento.update({
            where: { id: agendamentoId },
            data: { numeroNoPacote: numero },
        });

        return carregarNumerosDoPacote(tx, agendamentoId);
    });
}

export async function buscarPorId(
    id: string,
): Promise<AgendamentoComRelacoes | null> {
    try {
        return await prisma.agendamento.findUnique({
            where: { id },
            include: includeRelacoes,
        });
    } catch (error) {
        throw error;
    }
}

export async function buscarConflito(
    params: BuscarConflitoParams,
): Promise<AgendamentoComRelacoes | null> {
    try {
        return await prisma.agendamento.findFirst({
            where: {
                status: { not: StatusAgendamento.CANCELADO },
                dataHoraInicio: { lt: params.dataHoraFim },
                dataHoraFim: { gt: params.dataHoraInicio },
                ...(params.ignorarAgendamentoId
                    ? { id: { not: params.ignorarAgendamentoId } }
                    : {}),
            },
            include: includeRelacoes,
        });
    } catch (error) {
        throw error;
    }
}

export async function atualizar(
    id: string,
    data: AtualizarAgendamentoData,
): Promise<AgendamentoComRelacoes> {
    try {
        return await prisma.agendamento.update({
            where: { id },
            data,
            include: includeRelacoes,
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

export async function atualizarNaTransacao(
    tx: Transacao,
    id: string,
    data: AtualizarAgendamentoData,
): Promise<AgendamentoComRelacoes> {
    try {
        return await tx.agendamento.update({
            where: { id },
            data,
            include: includeRelacoes,
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }
        throw error;
    }
}

/**
 * Ordem dos locks: advisory da agenda, Cliente, Agendamento, catálogo (FOR SHARE), saldo.
 * Cliente primeiro alinha estorno e conclusão automática com renovação.
 * Operações administrativas usam FOR UPDATE, mas não pedem esses locks depois.
 * Renovação pode travar saldo antes do catálogo, mantendo cliente primeiro.
 */
export async function atualizarComPacoteDoCatalogoNaTransacao(
    tx: Transacao,
    id: string,
    data: AtualizarAgendamentoData,
    resolverPacoteClienteId: (
        tx: Transacao,
        agendamento: AgendamentoPacoteCatalogoLock,
    ) => Promise<string>,
): Promise<AgendamentoComRelacoes> {
    try {
        const preLeitura = await tx.agendamento.findUnique({
            where: { id },
            select: { clienteId: true },
        });
        if (!preLeitura) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        const clienteExiste =
            await clienteRepository.bloquearParaCriacaoDePacote(
                tx,
                preLeitura.clienteId,
            );
        if (!clienteExiste) {
            throw new AppError('Cliente não encontrado.', 404);
        }

        const linhas = await tx.$queryRaw<AgendamentoPacoteCatalogoLock[]>(
            Prisma.sql`
                SELECT "clienteId", "pacoteClienteId", "status", "concluido"
                FROM "agendamentos"
                WHERE "id" = ${id}
                FOR UPDATE
            `,
        );
        const atual = linhas[0];

        if (!atual) {
            throw new AppError('Agendamento não encontrado.', 404);
        }
        if (atual.clienteId !== preLeitura.clienteId) {
            throw new AppError(
                'Cliente do agendamento mudou durante a edição. Tente novamente.',
                409,
            );
        }

        const pacoteClienteId = await resolverPacoteClienteId(tx, atual);
        const numeroNoPacote = await reservarNumeroNoPacote(
            tx,
            pacoteClienteId,
            data.servicoId,
            id,
        );

        return await tx.agendamento.update({
            where: { id },
            data: { ...data, pacoteClienteId, numeroNoPacote },
            include: includeRelacoes,
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

export async function atualizarComNumeroNoPacote(
    id: string,
    data: AtualizarAgendamentoData,
    pacoteClienteId: string | null,
    servicoId: string,
    numeroNoPacoteAtual: number | null,
    statusAtual: StatusAgendamento,
): Promise<AgendamentoComRelacoes> {
    return prisma.$transaction((tx) =>
        atualizarComNumeroNoPacoteNaTransacao(
            tx,
            id,
            data,
            pacoteClienteId,
            servicoId,
            numeroNoPacoteAtual,
            statusAtual,
        ),
    );
}

export async function atualizarComNumeroNoPacoteNaTransacao(
    tx: Transacao,
    id: string,
    data: AtualizarAgendamentoData,
    pacoteClienteId: string | null,
    servicoId: string,
    numeroNoPacoteAtual: number | null,
    statusAtual: StatusAgendamento,
): Promise<AgendamentoComRelacoes> {
    try {
        // O chamador adquire o lock advisory da agenda antes deste lock de linha.
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "agendamentos" WHERE "id" = ${id} FOR UPDATE
        `);

        let numeroNoPacote: number | null = null;

        if (pacoteClienteId && data.status !== StatusAgendamento.CANCELADO) {
            const podeManterNumero =
                servicoId === data.servicoId &&
                statusAtual !== StatusAgendamento.CANCELADO &&
                numeroNoPacoteAtual !== null;

            numeroNoPacote = podeManterNumero
                ? numeroNoPacoteAtual
                : await reservarNumeroNoPacote(
                      tx,
                      pacoteClienteId,
                      data.servicoId,
                      id,
                  );
        }

        return await tx.agendamento.update({
            where: { id },
            data: { ...data, numeroNoPacote },
            include: includeRelacoes,
        });
    } catch (error) {
        if (isViolacaoDeSobreposicao(error)) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }

        throw error;
    }
}

export async function cancelar(id: string): Promise<AgendamentoComRelacoes> {
    try {
        return await prisma.agendamento.update({
            where: { id },
            data: {
                status: StatusAgendamento.CANCELADO,
                numeroNoPacote: null,
            },
            include: includeRelacoes,
        });
    } catch (error) {
        throw error;
    }
}

export async function listarSiblingsEditaveisDoLote(
    loteId: string,
    ignorarAgendamentoId: string,
    dataHoraFimAte?: Date,
): Promise<AgendamentoComRelacoes[]> {
    try {
        return await prisma.agendamento.findMany({
            where: {
                loteId,
                id: { not: ignorarAgendamentoId },
                status: {
                    notIn: [
                        StatusAgendamento.CONCLUIDO,
                        StatusAgendamento.CANCELADO,
                    ],
                },
                concluido: false,
                ...(dataHoraFimAte
                    ? { dataHoraFim: { lte: dataHoraFimAte } }
                    : {}),
            },
            include: includeRelacoes,
        });
    } catch (error) {
        throw error;
    }
}

export async function atualizarPacoteClienteId(
    id: string,
    pacoteClienteId: string | null,
): Promise<AgendamentoComRelacoes> {
    return prisma.$transaction(async (tx) => {
        // Travar Agendamento antes de reservar saldo ou mudar vínculo do pacote.
        const linhas = await tx.$queryRaw<
            {
                id: string;
                pacoteClienteId: string | null;
                servicoId: string;
                status: StatusAgendamento;
                numeroNoPacote: number | null;
            }[]
        >(Prisma.sql`
            SELECT "id", "pacoteClienteId", "servicoId", "status", "numeroNoPacote"
            FROM "agendamentos"
            WHERE "id" = ${id}
            FOR UPDATE
        `);
        const atual = linhas[0];

        if (!atual) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        const numeroNoPacote = pacoteClienteId
            ? atual.pacoteClienteId === pacoteClienteId &&
              atual.status !== StatusAgendamento.CANCELADO &&
              atual.numeroNoPacote !== null
                ? atual.numeroNoPacote
                : await reservarNumeroNoPacote(
                      tx,
                      pacoteClienteId,
                      atual.servicoId,
                      id,
                  )
            : null;

        return tx.agendamento.update({
            where: { id },
            data: { pacoteClienteId, numeroNoPacote },
            include: includeRelacoes,
        });
    });
}

export async function contarAtivosPorClienteId(id: string): Promise<number> {
    try {
        return await prisma.agendamento.count({
            where: {
                clienteId: id,
                status: { not: StatusAgendamento.CANCELADO },
            },
        });
    } catch (error) {
        throw error;
    }
}

export async function contarAtivosPorServicoId(id: string): Promise<number> {
    try {
        return await prisma.agendamento.count({
            where: {
                OR: [{ servicoId: id }, { servicoAdicionalId: id }],
                status: { not: StatusAgendamento.CANCELADO },
            },
        });
    } catch (error) {
        throw error;
    }
}

export async function excluirCanceladosPorClienteId(id: string): Promise<void> {
    try {
        await prisma.agendamento.deleteMany({
            where: {
                clienteId: id,
                status: StatusAgendamento.CANCELADO,
            },
        });
    } catch (error) {
        throw error;
    }
}

export async function excluirCanceladosPorServicoId(id: string): Promise<void> {
    try {
        await prisma.agendamento.deleteMany({
            where: {
                servicoId: id,
                status: StatusAgendamento.CANCELADO,
            },
        });
    } catch (error) {
        throw error;
    }
}

export async function contarPendentesPorPacoteClienteId(
    pacoteClienteId: string,
    apartirDe: Date,
): Promise<number> {
    try {
        return await prisma.agendamento.count({
            where: {
                pacoteClienteId,
                concluido: false,
                status: { not: StatusAgendamento.CANCELADO },
                dataHoraInicio: { gte: apartirDe },
            },
        });
    } catch (error) {
        throw error;
    }
}

export async function concluirComPacote(
    agendamentoId: string,
    pacoteClienteId: string,
    servicoId: string,
    concluidoPor: OrigemConclusaoAgendamento,
    concluidoEm: Date,
    elegibilidadeAutomatica?: { aPartirDe: Date; corte: Date },
    opcoes: {
        tx?: Transacao;
        suprimirRenovacaoAutomatica?: boolean;
    } = {},
): Promise<{
    estado: 'CONCLUIDO' | 'IGNORADO' | 'SALDO_ESGOTADO';
    agendamento: AgendamentoComRelacoes;
    pacoteCliente: PacoteCliente;
    renovacao: { criada: boolean; pacoteClienteId?: string; motivo?: string };
}> {
    class ConclusaoSemSaldo extends Error {}
    class PacoteInativo extends Error {}

    const renovacaoAutomaticaHabilitada =
        process.env.RENOVACAO_AUTOMATICA_ENABLED === 'true' &&
        !opcoes.suprimirRenovacaoAutomatica;

    function registrarRenovacaoIgnorada(motivo: string) {
        console.info(
            JSON.stringify({
                evento: 'renovacao_automatica_pacote_ignorada',
                motivo,
            }),
        );
        return { criada: false, motivo };
    }

    async function criarRenovacaoNaTransacao(
        tx: Transacao,
        cicloAnterior: { clienteId: string; pacoteId: string } | null,
    ): Promise<{
        criada: boolean;
        pacoteClienteId?: string;
        motivo?: string;
    }> {
        if (!renovacaoAutomaticaHabilitada) {
            return registrarRenovacaoIgnorada('FLAG_DESLIGADA');
        }
        if (!cicloAnterior) {
            return registrarRenovacaoIgnorada('CICLO_ANTERIOR_INDISPONIVEL');
        }

        const outroAtivo = await tx.pacoteCliente.findFirst({
            where: {
                clienteId: cicloAnterior.clienteId,
                status: StatusPacoteCliente.ATIVO,
                id: { not: pacoteClienteId },
            },
            select: { id: true },
        });
        if (outroAtivo) {
            return registrarRenovacaoIgnorada('OUTRO_PACOTE_ATIVO');
        }

        const servicos = await tx.pacoteClienteServico.findMany({
            where: { pacoteClienteId },
            orderBy: { servicoId: 'asc' },
            select: { servicoId: true, quantidadeTotal: true },
        });
        if (servicos.length === 0) {
            return registrarRenovacaoIgnorada('CICLO_SEM_SERVICOS');
        }

        const renovacaoExistente = await tx.pacoteCliente.findUnique({
            where: { renovadoDeId: pacoteClienteId },
            select: { id: true },
        });
        if (renovacaoExistente) {
            return registrarRenovacaoIgnorada('JA_RENOVADO');
        }

        const pacote = await pacoteRepository.bloquearParaCriacaoNaTransacao(
            tx,
            cicloAnterior.pacoteId,
        );
        if (!pacote) {
            throw new AppError('Pacote não encontrado durante renovação.', 500);
        }
        if (pacote.arquivadoEm !== null) {
            console.info(
                JSON.stringify({
                    evento: 'renovacao_ignorada_pacote_arquivado',
                    pacoteId: cicloAnterior.pacoteId,
                    pacoteClienteId,
                    quantidadeServicos: servicos.length,
                }),
            );
            return { criada: false, motivo: 'PACOTE_ARQUIVADO' };
        }

        // skipDuplicates uses ON CONFLICT, keeping PostgreSQL transaction usable.
        const criado = await tx.pacoteCliente.createMany({
            data: [
                {
                    clienteId: cicloAnterior.clienteId,
                    pacoteId: cicloAnterior.pacoteId,
                    renovadoDeId: pacoteClienteId,
                    dataInicio: concluidoEm,
                    status: StatusPacoteCliente.ATIVO,
                },
            ],
            skipDuplicates: true,
        });
        if (criado.count === 0) {
            return registrarRenovacaoIgnorada('JA_RENOVADO');
        }

        const novoCiclo = await tx.pacoteCliente.findUnique({
            where: { renovadoDeId: pacoteClienteId },
            select: { id: true },
        });
        if (!novoCiclo) {
            throw new AppError('Ciclo renovado não encontrado.', 500);
        }

        await tx.pacoteClienteServico.createMany({
            data: servicos.map((servico) => ({
                pacoteClienteId: novoCiclo.id,
                servicoId: servico.servicoId,
                quantidadeTotal: servico.quantidadeTotal,
                usosAnteriores: 0,
                quantidadeRestante: servico.quantidadeTotal,
            })),
        });

        return { criada: true, pacoteClienteId: novoCiclo.id };
    }

    try {
        const executarConclusao = async (tx: Transacao) => {
            let cicloAnterior: { clienteId: string; pacoteId: string } | null =
                null;
            if (renovacaoAutomaticaHabilitada) {
                cicloAnterior = await tx.pacoteCliente.findUnique({
                    where: { id: pacoteClienteId },
                    select: { clienteId: true, pacoteId: true },
                });
                if (cicloAnterior) {
                    await tx.$queryRaw(Prisma.sql`
                        SELECT "id" FROM "clientes"
                        WHERE "id" = ${cicloAnterior.clienteId}
                        FOR UPDATE
                    `);
                }
            }

            const claim = await tx.agendamento.updateMany({
                where: {
                    id: agendamentoId,
                    pacoteClienteId,
                    concluido: false,
                    status: { not: StatusAgendamento.CANCELADO },
                    ...(elegibilidadeAutomatica
                        ? {
                              dataHoraInicio: {
                                  gte: elegibilidadeAutomatica.aPartirDe,
                              },
                              dataHoraFim: {
                                  lt: elegibilidadeAutomatica.corte,
                              },
                          }
                        : {}),
                },
                data: { concluido: true, concluidoEm, concluidoPor },
            });

            if (claim.count !== 1) {
                if (concluidoPor === OrigemConclusaoAgendamento.AUTOMATICO) {
                    return {
                        estado: 'IGNORADO' as const,
                        agendamento: null as never,
                        pacoteCliente: null as never,
                        renovacao: {
                            criada: false,
                            motivo: 'CONCLUSAO_IGNORADA',
                        },
                    };
                }

                const atual = await tx.agendamento.findUnique({
                    where: { id: agendamentoId },
                    select: { status: true },
                });
                throw new AppError(
                    atual?.status === StatusAgendamento.CANCELADO
                        ? 'Agendamento cancelado não pode ser concluído.'
                        : 'Agendamento já está concluído.',
                    409,
                );
            }

            const saldos = await tx.$queryRaw<
                { id: string; quantidadeRestante: number }[]
            >(Prisma.sql`
                SELECT "id", "quantidadeRestante"
                FROM "pacotes_clientes_servicos"
                WHERE "pacoteClienteId" = ${pacoteClienteId}
                  AND "servicoId" = ${servicoId}
                FOR UPDATE
            `);
            const saldo = saldos[0];

            if (!saldo) {
                throw new AppError('Pacote do cliente não encontrado.', 404);
            }
            if (saldo.quantidadeRestante <= 0) {
                if (concluidoPor === OrigemConclusaoAgendamento.AUTOMATICO) {
                    throw new ConclusaoSemSaldo();
                }
                throw new AppError('Pacote do cliente está esgotado.', 400);
            }

            await tx.pacoteClienteServico.update({
                where: { id: saldo.id },
                data: { quantidadeRestante: { decrement: 1 } },
            });

            const saldosRestantes = await tx.pacoteClienteServico.count({
                where: { pacoteClienteId, quantidadeRestante: { gt: 0 } },
            });
            const pacoteAtualizado = await tx.pacoteCliente.updateMany({
                where: {
                    id: pacoteClienteId,
                    status: StatusPacoteCliente.ATIVO,
                },
                data: {
                    status:
                        saldosRestantes === 0
                            ? StatusPacoteCliente.FINALIZADO
                            : StatusPacoteCliente.ATIVO,
                },
            });
            if (pacoteAtualizado.count !== 1) {
                if (concluidoPor === OrigemConclusaoAgendamento.AUTOMATICO) {
                    throw new PacoteInativo();
                }
                throw new AppError(
                    'Não é possível concluir: pacote do cliente não está ativo.',
                    409,
                );
            }

            let renovacao: {
                criada: boolean;
                pacoteClienteId?: string;
                motivo?: string;
            };
            if (saldosRestantes !== 0) {
                renovacao = { criada: false, motivo: 'SALDO_RESTANTE' };
            } else if (opcoes.suprimirRenovacaoAutomatica) {
                console.info(
                    JSON.stringify({
                        evento: 'renovacao_automatica_pacote_suprimida',
                        motivo: 'REGISTRO_RETROATIVO',
                    }),
                );
                renovacao = {
                    criada: false,
                    motivo: 'REGISTRO_RETROATIVO',
                };
            } else {
                renovacao = await criarRenovacaoNaTransacao(tx, cicloAnterior);
            }

            const agendamento = await tx.agendamento.findUniqueOrThrow({
                where: { id: agendamentoId },
                include: includeRelacoes,
            });
            const pacoteCliente = await tx.pacoteCliente.findUniqueOrThrow({
                where: { id: pacoteClienteId },
            });

            return {
                estado: 'CONCLUIDO' as const,
                agendamento,
                pacoteCliente,
                renovacao,
            };
        };

        return opcoes.tx
            ? await executarConclusao(opcoes.tx)
            : await prisma.$transaction(executarConclusao);
    } catch (error) {
        if (opcoes.tx) {
            throw error;
        }
        if (error instanceof ConclusaoSemSaldo) {
            return {
                estado: 'SALDO_ESGOTADO',
                agendamento: null as never,
                pacoteCliente: null as never,
                renovacao: { criada: false, motivo: 'SALDO_ESGOTADO' },
            };
        }
        if (error instanceof PacoteInativo) {
            return {
                estado: 'IGNORADO',
                agendamento: null as never,
                pacoteCliente: null as never,
                renovacao: { criada: false, motivo: 'PACOTE_INATIVO' },
            };
        }
        throw error;
    }
}

export async function criarEConcluirRetroativoComPacote(
    data: SalvarAgendamentoData,
    pacoteClienteId: string,
    servicoId: string,
    permitirEncaixe = false,
): Promise<AgendamentoComRelacoes> {
    return prisma.$transaction(async (tx) => {
        const agendamento = await criarComNumeroNoPacoteNaTransacao(
            tx,
            data,
            pacoteClienteId,
            servicoId,
            permitirEncaixe,
        );
        const resultado = await concluirComPacote(
            agendamento.id,
            pacoteClienteId,
            servicoId,
            OrigemConclusaoAgendamento.MANUAL,
            new Date(),
            undefined,
            { tx, suprimirRenovacaoAutomatica: true },
        );

        if (resultado.estado !== 'CONCLUIDO') {
            throw new AppError(
                'Não foi possível concluir o agendamento retroativo.',
                409,
            );
        }

        return resultado.agendamento;
    });
}

export async function listarParaConclusaoAutomatica(
    aPartirDe: Date,
    corte: Date,
    limite: number,
): Promise<{ id: string; pacoteClienteId: string; servicoId: string }[]> {
    const candidatos = await prisma.agendamento.findMany({
        where: {
            pacoteClienteId: { not: null },
            pacoteCliente: { is: { status: StatusPacoteCliente.ATIVO } },
            concluido: false,
            status: { not: StatusAgendamento.CANCELADO },
            dataHoraInicio: { gte: aPartirDe },
            dataHoraFim: { lt: corte },
        },
        select: { id: true, pacoteClienteId: true, servicoId: true },
        orderBy: [{ dataHoraFim: 'asc' }, { id: 'asc' }],
        take: limite,
    });
    return candidatos.flatMap((candidato) =>
        candidato.pacoteClienteId
            ? [{ ...candidato, pacoteClienteId: candidato.pacoteClienteId }]
            : [],
    );
}

export async function listarPendentesParaAgendamentoAutoConclusao(
    aPartirDe: Date,
): Promise<SnapshotAutoConclusao[]> {
    const agendamentos = await prisma.agendamento.findMany({
        where: {
            pacoteClienteId: { not: null },
            concluido: false,
            status: { not: StatusAgendamento.CANCELADO },
            dataHoraInicio: { gte: aPartirDe },
        },
        select: {
            id: true,
            pacoteClienteId: true,
            servicoId: true,
            status: true,
            concluido: true,
            dataHoraInicio: true,
            dataHoraFim: true,
            pacoteCliente: { select: { status: true } },
        },
    });
    return agendamentos.map(({ pacoteCliente, ...agendamento }) => ({
        ...agendamento,
        statusPacoteCliente: pacoteCliente?.status ?? null,
    }));
}

export async function estornarConclusaoAutomatica(
    agendamentoId: string,
    agora: Date,
    janelaEstornoHoras: number,
): Promise<AgendamentoComRelacoes> {
    return prisma.$transaction(async (tx) => {
        const preLeitura = await tx.agendamento.findUnique({
            where: { id: agendamentoId },
            select: { clienteId: true },
        });
        if (!preLeitura) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        const clientes = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT "id" FROM "clientes" WHERE "id" = ${preLeitura.clienteId} FOR UPDATE
        `);
        if (clientes.length === 0) {
            throw new AppError(
                'Não é possível estornar: cliente do agendamento não foi encontrado.',
                404,
            );
        }

        const linhas = await tx.$queryRaw<
            {
                clienteId: string;
                pacoteClienteId: string | null;
                servicoId: string;
                status: StatusAgendamento;
                concluido: boolean;
                concluidoEm: Date | null;
                concluidoPor: OrigemConclusaoAgendamento | null;
            }[]
        >(Prisma.sql`
            SELECT a."clienteId", a."pacoteClienteId", a."servicoId",
                   a."status", a."concluido", a."concluidoEm", a."concluidoPor"
            FROM "agendamentos" AS a
            WHERE a."id" = ${agendamentoId}
            FOR UPDATE
        `);
        const atual = linhas[0];
        if (!atual) {
            throw new AppError('Agendamento não encontrado.', 404);
        }
        if (atual.clienteId !== preLeitura.clienteId) {
            throw new AppError(
                'Não é possível estornar: cliente do agendamento mudou durante a operação. Tente novamente.',
                409,
            );
        }
        if (
            !atual.concluido ||
            atual.concluidoPor !== OrigemConclusaoAgendamento.AUTOMATICO ||
            atual.status === StatusAgendamento.CANCELADO ||
            !atual.concluidoEm ||
            agora.getTime() - atual.concluidoEm.getTime() < 0 ||
            agora.getTime() - atual.concluidoEm.getTime() >
                janelaEstornoHoras * 60 * 60 * 1000 ||
            !atual.pacoteClienteId
        ) {
            throw new AppError(
                'Agendamento concluído não pode ser cancelado.',
                409,
            );
        }

        const renovacao = await tx.pacoteCliente.findUnique({
            where: { renovadoDeId: atual.pacoteClienteId },
            select: { id: true, status: true },
        });
        let renovacaoAprovadaParaCancelar: string | null = null;
        if (renovacao?.status === StatusPacoteCliente.FINALIZADO) {
            throw new AppError(
                'Não é possível estornar: a renovação já foi finalizada.',
                409,
            );
        }

        if (renovacao?.status === StatusPacoteCliente.ATIVO) {
            const saldosRenovacao = await tx.$queryRaw<
                { quantidadeTotal: number; quantidadeRestante: number }[]
            >(Prisma.sql`
                SELECT "quantidadeTotal", "quantidadeRestante"
                FROM "pacotes_clientes_servicos"
                WHERE "pacoteClienteId" = ${renovacao.id}
                ORDER BY "servicoId"
                FOR UPDATE
            `);
            const agendamentosRenovacao = await tx.agendamento.count({
                where: {
                    pacoteClienteId: renovacao.id,
                    status: { not: StatusAgendamento.CANCELADO },
                },
            });
            const renovacaoAtual = await tx.pacoteCliente.findUnique({
                where: { id: renovacao.id },
                select: { status: true },
            });

            if (renovacaoAtual?.status === StatusPacoteCliente.FINALIZADO) {
                throw new AppError(
                    'Não é possível estornar: a renovação já foi finalizada.',
                    409,
                );
            }
            if (renovacaoAtual?.status === StatusPacoteCliente.ATIVO) {
                const renovacaoTemUso = saldosRenovacao.some(
                    (saldoRenovacao) =>
                        saldoRenovacao.quantidadeRestante !==
                        saldoRenovacao.quantidadeTotal,
                );
                if (renovacaoTemUso || agendamentosRenovacao > 0) {
                    throw new AppError(
                        'Não é possível estornar: a renovação já possui uso ou agendamento vinculado não cancelado. Desfaça a renovação antes de estornar.',
                        409,
                    );
                }
                renovacaoAprovadaParaCancelar = renovacao.id;
            }
        }

        const outroPacoteAtivo = await tx.pacoteCliente.findFirst({
            where: {
                clienteId: atual.clienteId,
                status: StatusPacoteCliente.ATIVO,
                id: renovacaoAprovadaParaCancelar
                    ? {
                          notIn: [
                              atual.pacoteClienteId,
                              renovacaoAprovadaParaCancelar,
                          ],
                      }
                    : { not: atual.pacoteClienteId },
            },
            select: { id: true },
        });
        if (outroPacoteAtivo) {
            throw new AppError(
                'Não é possível estornar: cliente já possui outro pacote ativo.',
                409,
            );
        }

        const saldo = await tx.$queryRaw<
            {
                id: string;
                quantidadeTotal: number;
                usosAnteriores: number;
                quantidadeRestante: number;
            }[]
        >(Prisma.sql`
            SELECT "id", "quantidadeTotal", "usosAnteriores", "quantidadeRestante"
            FROM "pacotes_clientes_servicos"
            WHERE "pacoteClienteId" = ${atual.pacoteClienteId}
              AND "servicoId" = ${atual.servicoId}
            FOR UPDATE
        `);
        const servicoPacote = saldo[0];
        if (
            !servicoPacote ||
            servicoPacote.quantidadeRestante >=
                servicoPacote.quantidadeTotal - servicoPacote.usosAnteriores
        ) {
            throw new AppError('Saldo do pacote não permite estorno.', 409);
        }

        if (renovacaoAprovadaParaCancelar) {
            const renovacaoCancelada = await tx.pacoteCliente.updateMany({
                where: {
                    id: renovacaoAprovadaParaCancelar,
                    renovadoDeId: atual.pacoteClienteId,
                    status: StatusPacoteCliente.ATIVO,
                },
                data: {
                    status: StatusPacoteCliente.CANCELADO,
                    renovadoDeId: null,
                },
            });
            if (renovacaoCancelada.count !== 1) {
                throw new AppError(
                    'Não é possível estornar: a renovação foi alterada durante a operação. Tente novamente.',
                    409,
                );
            }
        }

        const cancelado = await tx.agendamento.updateMany({
            where: {
                id: agendamentoId,
                concluido: true,
                concluidoPor: OrigemConclusaoAgendamento.AUTOMATICO,
                status: { not: StatusAgendamento.CANCELADO },
            },
            data: {
                status: StatusAgendamento.CANCELADO,
                concluido: false,
                concluidoEm: null,
                concluidoPor: null,
                numeroNoPacote: null,
            },
        });
        if (cancelado.count !== 1) {
            throw new AppError(
                'Agendamento concluído não pode ser cancelado.',
                409,
            );
        }

        await tx.pacoteClienteServico.update({
            where: { id: servicoPacote.id },
            data: { quantidadeRestante: { increment: 1 } },
        });
        await tx.pacoteCliente.updateMany({
            where: {
                id: atual.pacoteClienteId,
                status: StatusPacoteCliente.FINALIZADO,
            },
            // Etapa 2 deve distinguir estorno de um ciclo já renovado.
            data: { status: StatusPacoteCliente.ATIVO },
        });

        return tx.agendamento.findUniqueOrThrow({
            where: { id: agendamentoId },
            include: includeRelacoes,
        });
    });
}
